"""
Study Assistant - Flask Backend (Google Gemini + Groq + NVIDIA NIM)
All AI requests go through this Python server so your API keys in ".env"
never reach the browser.
"""

from collections import OrderedDict
import base64
import csv
import hashlib
import io
import json
import os
from pathlib import Path
from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_from_directory
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address
from pypdf import PdfReader
import requests
import truststore
from werkzeug.middleware.proxy_fix import ProxyFix

# Use the operating system's trusted certificates (fixes SSL errors on Windows)
truststore.inject_into_ssl()

# Find the project folder and load ".env" from it if present
BASE_DIR = Path(__file__).resolve().parent
ENV_FILE = BASE_DIR / ".env"
load_dotenv(dotenv_path=ENV_FILE, override=True)

MAX_NOTES_CHARS = 25000
MAX_CACHE_ENTRIES = 100
MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB max uploaded file size
MAX_PAPER_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB max question paper image
ALLOWED_UPLOAD_EXTENSIONS = {".txt", ".md", ".csv", ".pdf"}

# Create the Flask web application (disable default static_folder so ".env"
# and Python source files can never be downloaded directly).
app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_BYTES

# When deployed behind a proxy (like Render), trust 1 proxy hop for real client IPs
if os.getenv("RENDER") or os.getenv("TRUST_PROXY") == "true":
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1)

# Limit each IP address to 10 AI requests per hour across all AI endpoints
limiter = Limiter(
    key_func=get_remote_address,
    app=app,
    storage_uri="memory://",
)
ai_rate_limit = limiter.shared_limit("10 per hour", scope="ai_requests")

# Simple in-memory cache so identical repeat requests don't spend AI quota
AI_CACHE = OrderedDict()


def compute_inline_script_csp_source():
    """Hash the tiny theme-init inline <script> in index.html for a strict CSP header."""
    try:
        html = (BASE_DIR / "index.html").read_text(encoding="utf-8")
        marker_start = html.find("<script>")
        marker_end = html.find("</script>", marker_start)
        if marker_start != -1 and marker_end != -1:
            script_body = html[marker_start + len("<script>") : marker_end].encode("utf-8")
            digest = base64.b64encode(hashlib.sha256(script_body).digest()).decode("ascii")
            return f"'sha256-{digest}'"
    except OSError:
        pass
    return ""


INLINE_SCRIPT_HASH = compute_inline_script_csp_source()


@app.after_request
def add_security_headers(response):
    """Attach standard browser security headers to every HTTP response."""
    script_src = f"'self' {INLINE_SCRIPT_HASH}".strip()
    response.headers.setdefault(
        "Content-Security-Policy",
        (
            f"default-src 'self'; "
            f"script-src {script_src}; "
            f"style-src 'self'; "
            f"img-src 'self' data: blob:; "
            f"connect-src 'self'; "
            f"object-src 'none'; "
            f"base-uri 'self'; "
            f"frame-ancestors 'none'"
        ),
    )
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    return response


# --------------------------------------------------------------------------
# 1. AI Provider Configuration (read from .env, never hard-code model names)
# --------------------------------------------------------------------------
PROVIDER_SPECS = [
    {
        "provider": "gemini",
        "display_name": "Google Gemini",
        "api_key_env": "GEMINI_API_KEY",
        "model_env": "GEMINI_MODEL_NAME",
        "url": "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    },
    {
        "provider": "groq",
        "display_name": "Groq",
        "api_key_env": "GROQ_API_KEY",
        "model_env": "GROQ_MODEL_NAME",
        "url": "https://api.groq.com/openai/v1/chat/completions",
    },
    {
        "provider": "nvidia",
        "display_name": "NVIDIA NIM",
        "api_key_env": "NVIDIA_API_KEY",
        "model_env": "NVIDIA_MODEL_NAME",
        "url": "https://integrate.api.nvidia.com/v1/chat/completions",
    },
]


def get_configured_candidates():
    """
    Build a list of available (provider, model) options from .env.
    Reloads .env if present so edits to .env work right away without a restart.
    Providers without an API key or model name are skipped automatically.
    Supports comma-separated model names in .env if you want multiple models.
    """
    if ENV_FILE.exists():
        load_dotenv(dotenv_path=ENV_FILE, override=True)

    candidates = []

    for spec in PROVIDER_SPECS:
        api_key = os.getenv(spec["api_key_env"], "").strip()
        raw_models = os.getenv(spec["model_env"], "").strip()

        # Skip any provider that does not have both a key and at least one model name
        if not api_key or not raw_models:
            continue

        model_names = [m.strip() for m in raw_models.split(",") if m.strip()]
        for model_name in model_names:
            candidates.append(
                {
                    "id": f"{spec['provider']}:{model_name}",
                    "provider": spec["provider"],
                    "display_name": spec["display_name"],
                    "model": model_name,
                    "api_key": api_key,
                    "url": spec["url"],
                }
            )

    return candidates


def order_candidates(candidates, selected_model):
    """
    Put the user's chosen model first (if selected), while keeping the rest
    as automatic fallbacks in case the chosen provider is busy or hits a limit.
    """
    if not selected_model or selected_model == "auto":
        return list(candidates)

    preferred = []
    fallbacks = []

    for item in candidates:
        # Match either exact "provider:model" ID or just provider name (e.g. "groq")
        if item["id"] == selected_model or item["provider"] == selected_model:
            preferred.append(item)
        else:
            fallbacks.append(item)

    return preferred + fallbacks


def call_ai_chat(messages, selected_model="auto", temperature=0.3, validator=None, timeout=60):
    """
    Send an OpenAI-compatible chat completions request through our fallback chain.
    If one provider fails, hits a rate limit, or returns invalid output (when a
    validator function is given), automatically try the next provider.
    """
    candidates = get_configured_candidates()
    if not candidates:
        return None, (
            "No AI providers are configured yet. Add at least one API key and "
            "model name in your .env file and restart the server."
        )

    ordered = order_candidates(candidates, selected_model)
    first_choice_id = ordered[0]["id"]
    errors = []

    for index, candidate in enumerate(ordered):
        headers = {
            "Authorization": f"Bearer {candidate['api_key']}",
            "Content-Type": "application/json",
        }

        payload = {
            "model": candidate["model"],
            "messages": messages,
            "temperature": temperature,
        }

        try:
            response = requests.post(
                candidate["url"],
                headers=headers,
                json=payload,
                timeout=timeout,
            )

            # Retry with next provider on rate limits (429) or any error status
            if response.status_code != 200:
                reason = f"{candidate['display_name']} returned HTTP {response.status_code}"
                if response.status_code == 400 and any(
                    isinstance(m.get("content"), list) for m in messages
                ):
                    reason = f"{candidate['display_name']} ({candidate['model']}) does not support images"
                elif response.status_code == 413:
                    reason = f"{candidate['display_name']} ({candidate['model']}) input was too large"
                elif response.status_code == 429:
                    reason = f"{candidate['display_name']} hit a temporary rate limit (429)"
                errors.append(reason)
                continue

            data = response.json()
            choices = data.get("choices") or []
            if not choices:
                errors.append(f"{candidate['display_name']} returned no choices")
                continue

            content = (choices[0].get("message") or {}).get("content", "").strip()
            if not content:
                errors.append(f"{candidate['display_name']} returned empty text")
                continue

            # If a validator (for JSON flashcards/quiz) is provided, check the output
            parsed_data = content
            if validator is not None:
                parsed_data, validation_err = validator(content)
                if validation_err:
                    errors.append(f"{candidate['display_name']} returned invalid JSON ({validation_err})")
                    continue

            fallback_used = (
                index > 0
                and selected_model not in ("", "auto")
                and candidate["id"] != first_choice_id
            )
            if errors:
                print("AI fallback triggered:", "; ".join(errors))

            return {
                "content": parsed_data,
                "provider": candidate["display_name"],
                "model": candidate["model"],
                "fallback_used": fallback_used,
                "fallback_reason": errors[0] if (fallback_used and errors) else "",
            }, None

        except requests.Timeout:
            errors.append(f"{candidate['display_name']} timed out after {timeout}s")
            continue
        except requests.RequestException:
            errors.append(f"{candidate['display_name']} could not be reached")
            continue

    # All configured providers failed (keep error message friendly, never leak keys)
    print("AI provider chain failed:", "; ".join(errors))
    return None, (
        "All AI services are temporarily busy or returned an unexpected format. "
        "Please wait a moment and try again."
    )


def close_missing_brackets(text):
    """If an AI response dropped 1-2 closing '}' or ']' at the end, close them safely."""
    stack = []
    in_string = False
    escape = False
    for ch in text:
        if escape:
            escape = False
            continue
        if ch == "\\" and in_string:
            escape = True
            continue
        if ch == '"':
            in_string = not in_string
            continue
        if in_string:
            continue
        if ch == "{":
            stack.append("}")
        elif ch == "[":
            stack.append("]")
        elif ch in ("}", "]") and stack and stack[-1] == ch:
            stack.pop()
    if stack and len(stack) <= 3:
        return text + "".join(reversed(stack))
    return text


def extract_json_payload(raw_text):
    """
    Strip optional ```json ... ``` code fences and isolate the JSON array or object
    in case the AI added extra text around the JSON.
    """
    text = raw_text.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        # Drop opening ```json (or ```) and closing ``` lines
        if len(lines) >= 2 and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        text = "\n".join(lines).strip()

    # Try parsing directly (and with missing trailing bracket repair if needed)
    for candidate in (text, close_missing_brackets(text)):
        try:
            return json.loads(candidate)
        except json.JSONDecodeError:
            pass

    # Fallback: find the outermost JSON array [...] or object {...}
    start_arr = text.find("[")
    end_arr = text.rfind("]")
    if start_arr != -1 and end_arr > start_arr:
        try:
            return json.loads(text[start_arr : end_arr + 1])
        except json.JSONDecodeError:
            pass

    start_obj = text.find("{")
    end_obj = text.rfind("}")
    if start_obj != -1 and end_obj > start_obj:
        for candidate in (
            text[start_obj : end_obj + 1],
            close_missing_brackets(text[start_obj:]),
        ):
            try:
                return json.loads(candidate)
            except json.JSONDecodeError:
                pass

    raise json.JSONDecodeError("No valid JSON found", text, 0)


def validate_flashcards(raw_text):
    """
    Ensure the AI returned a valid JSON list of flashcard objects with
    non-empty 'question' and 'answer' strings (up to 8 cards).
    """
    try:
        parsed = extract_json_payload(raw_text)
    except json.JSONDecodeError:
        return None, "could not parse JSON"

    # Gracefully unwrap {"cards": [...]} or {"flashcards": [...]} if a model wrapped the list
    if isinstance(parsed, dict):
        parsed = parsed.get("flashcards") or parsed.get("cards") or parsed.get("items")

    if not isinstance(parsed, list):
        return None, "expected a JSON list"

    valid_cards = []
    for item in parsed:
        if not isinstance(item, dict):
            continue
        question = item.get("question")
        answer = item.get("answer")
        if isinstance(question, str) and isinstance(answer, str):
            q_clean = question.strip()
            a_clean = answer.strip()
            if q_clean and a_clean:
                valid_cards.append({"question": q_clean, "answer": a_clean})

    if not valid_cards:
        return None, "no valid question/answer cards found"

    return valid_cards[:8], None


def validate_quiz(raw_text):
    """
    Ensure the AI returned a valid JSON list of up to 5 quiz questions,
    each with: question, 4 options, correct_index (0-3), and explanation.
    """
    try:
        parsed = extract_json_payload(raw_text)
    except json.JSONDecodeError:
        return None, "could not parse JSON"

    if isinstance(parsed, dict):
        parsed = parsed.get("questions") or parsed.get("quiz") or parsed.get("items")

    if not isinstance(parsed, list):
        return None, "expected a JSON list"

    valid_questions = []
    for item in parsed:
        if not isinstance(item, dict):
            continue

        question = item.get("question")
        options = item.get("options")
        correct_index = item.get("correct_index")
        explanation = item.get("explanation")

        if not isinstance(question, str) or not question.strip():
            continue
        if not isinstance(options, list) or len(options) != 4:
            continue

        clean_options = [str(opt).strip() for opt in options]
        if any(not opt for opt in clean_options):
            continue

        # In Python, bool is a subclass of int, so exclude booleans explicitly
        if isinstance(correct_index, bool) or not isinstance(correct_index, int):
            continue
        if not (0 <= correct_index <= 3):
            continue

        clean_explanation = (
            explanation.strip()
            if isinstance(explanation, str) and explanation.strip()
            else "Review this concept in your notes."
        )

        valid_questions.append(
            {
                "question": question.strip(),
                "options": clean_options,
                "correct_index": correct_index,
                "explanation": clean_explanation,
            }
        )

    if not valid_questions:
        return None, "no valid multiple-choice questions found"

    return valid_questions[:5], None


ALLOWED_SUMMARY_LENGTHS = {"short", "topic_3", "detailed"}


def validate_short_summary(raw_text):
    """
    Validate short summary output as clean bullet points.
    Never passes raw unparsed JSON strings as bullets.
    """
    if raw_text.lstrip().startswith(("{", "[")):
        try:
            parsed = extract_json_payload(raw_text)
            if isinstance(parsed, dict) and isinstance(parsed.get("bullets"), list):
                bullets = [str(b).strip() for b in parsed["bullets"] if str(b).strip()]
                if bullets:
                    return {"bullets": bullets}, None
        except json.JSONDecodeError:
            pass
        return None, "could not parse JSON"

    bullets = parse_bullet_lines(raw_text)
    if not bullets:
        return None, "empty summary"
    return {"bullets": bullets}, None


def validate_topic_summary(raw_text, include_examples=False):
    """
    Validate JSON topic summary output: a list of objects with 'topic',
    'summary', and optional 'example'.
    """
    try:
        parsed = extract_json_payload(raw_text)
    except json.JSONDecodeError:
        return None, "could not parse JSON"

    if isinstance(parsed, dict):
        parsed = parsed.get("topics") or parsed.get("sections") or parsed.get("summary")

    if not isinstance(parsed, list):
        return None, "expected a JSON list of topics"

    valid_topics = []
    for item in parsed:
        if not isinstance(item, dict):
            continue
        topic = item.get("topic")
        summary = item.get("summary")
        example = item.get("example")

        if not isinstance(topic, str) or not topic.strip():
            continue
        if not isinstance(summary, str) or not summary.strip():
            continue

        entry = {
            "topic": topic.strip(),
            "summary": summary.strip(),
        }
        if include_examples:
            entry["example"] = (
                example.strip()
                if isinstance(example, str) and example.strip()
                else "Try applying this idea to a short practice question from your notes."
            )

        valid_topics.append(entry)

    if not valid_topics:
        return None, "no valid topic summaries found"

    return valid_topics[:10], None


def extract_text_from_upload(filename, raw_bytes):
    """
    Safely extract plain text from .txt, .md, .csv, or .pdf bytes in memory
    (never writes uploaded files to disk).
    """
    ext = Path(filename).suffix.lower()

    if ext in {".txt", ".md"}:
        try:
            return raw_bytes.decode("utf-8"), None
        except UnicodeDecodeError:
            return raw_bytes.decode("latin-1", errors="replace"), None

    if ext == ".csv":
        try:
            text_data = raw_bytes.decode("utf-8")
        except UnicodeDecodeError:
            text_data = raw_bytes.decode("latin-1", errors="replace")

        reader = csv.reader(io.StringIO(text_data))
        lines = []
        for row in reader:
            cleaned = [cell.strip() for cell in row]
            if any(cleaned):
                lines.append(" | ".join(cleaned))
        return "\n".join(lines), None

    if ext == ".pdf":
        try:
            pdf = PdfReader(io.BytesIO(raw_bytes))
            if pdf.is_encrypted:
                return None, "This PDF is password-protected. Please unlock it or paste the text."

            chunks = []
            total_chars = 0
            for page in pdf.pages:
                page_text = (page.extract_text() or "").strip()
                if page_text:
                    chunks.append(page_text)
                    total_chars += len(page_text)
                # Stop reading extra pages once we already have plenty of text
                if total_chars >= MAX_NOTES_CHARS + 2000:
                    break

            return "\n\n".join(chunks), None
        except Exception:
            return None, "Could not read this PDF file. Please check it is a valid text PDF."

    return None, "Unsupported file type. Please upload a .txt, .md, .csv, or .pdf file."


def validate_notes(data):
    """Check that the user sent valid JSON with non-empty notes under 25,000 chars."""
    if request.content_length and request.content_length > 128 * 1024:
        return None, f"Request is too large. Please keep your notes under {MAX_NOTES_CHARS:,} characters."

    if not isinstance(data, dict):
        return None, "Invalid request format."

    notes = data.get("notes")
    if not isinstance(notes, str) or not notes.strip():
        return None, "Please paste some study notes first."

    cleaned = notes.strip()
    if len(cleaned) > MAX_NOTES_CHARS:
        return None, f"Your notes exceed the {MAX_NOTES_CHARS:,}-character limit. Please shorten them first."

    return cleaned, None


def parse_bullet_lines(text):
    """Turn raw AI markdown/bullet text into a clean list of bullet strings."""
    bullets = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        # Strip leading bullet characters like "- ", "* ", "• ", or "1. "
        if line.startswith(("- ", "* ", "• ")):
            line = line[2:].strip()
        elif len(line) > 2 and line[0].isdigit() and line[1] in (".", ")"):
            line = line[2:].strip()
        if line:
            bullets.append(line)
    return bullets


# --------------------------------------------------------------------------
# 2. Safe Frontend File Routes
# --------------------------------------------------------------------------
@app.get("/")
def serve_index():
    """Send the main webpage (index.html)."""
    return send_from_directory(BASE_DIR, "index.html")


@app.get("/style.css")
def serve_css():
    """Send the stylesheet (style.css)."""
    return send_from_directory(BASE_DIR, "style.css")


@app.get("/script.js")
def serve_js():
    """Send the JavaScript file (script.js)."""
    return send_from_directory(BASE_DIR, "script.js")


@app.get("/favicon.ico")
def serve_favicon():
    """Prevent 404 logs when browsers automatically check /favicon.ico."""
    return ("", 204)


# --------------------------------------------------------------------------
# 3. API Routes
# --------------------------------------------------------------------------
@app.get("/api/models")
def list_models():
    """
    Send the safe list of configured AI models (provider + model name only,
    NEVER API keys) so the user can choose Gemini, Groq, or Auto in the UI.
    """
    candidates = get_configured_candidates()
    models = [
        {
            "id": "auto",
            "label": "Auto (Fallback between configured providers)",
        }
    ]

    for item in candidates:
        models.append(
            {
                "id": item["id"],
                "provider": item["provider"],
                "model": item["model"],
                "label": f"{item['display_name']} — {item['model']}",
            }
        )

    return jsonify({"models": models})


def make_cache_key(endpoint_name, selected_model, notes, extra_key=""):
    """Create a short, unique hash key for (endpoint, chosen model, options, notes)."""
    raw = f"{endpoint_name}|{selected_model}|{extra_key}|{notes}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def get_cached_response(cache_key):
    """Return a cached response dict (marked cached=True) if we saw this exact request before."""
    cached = AI_CACHE.get(cache_key)
    if cached is None:
        return None
    AI_CACHE.move_to_end(cache_key)
    return {**cached, "cached": True}


def save_cached_response(cache_key, response_payload):
    """Store a successful AI response in the bounded in-memory cache."""
    AI_CACHE[cache_key] = {**response_payload, "cached": False}
    AI_CACHE.move_to_end(cache_key)
    if len(AI_CACHE) > MAX_CACHE_ENTRIES:
        AI_CACHE.popitem(last=False)


def handle_ai_endpoint(
    endpoint_name,
    build_messages,
    build_payload,
    validator=None,
    temperature=0.3,
    extra_key="",
):
    """
    Shared handler for all AI endpoints: validates input size, checks cache first,
    calls the AI fallback chain on cache miss, and caches successful responses.
    """
    data = request.get_json(silent=True)
    notes, error_msg = validate_notes(data)
    if error_msg:
        return jsonify({"error": error_msg}), 400

    selected_model = str(data.get("model") or "auto").strip()
    cache_key = make_cache_key(endpoint_name, selected_model, notes, extra_key=extra_key)

    cached = get_cached_response(cache_key)
    if cached is not None:
        return jsonify(cached)

    messages = build_messages(notes)
    ai_result, ai_error = call_ai_chat(
        messages,
        selected_model=selected_model,
        temperature=temperature,
        validator=validator,
    )
    if ai_error:
        return jsonify({"error": ai_error}), 503

    response_payload = build_payload(ai_result)
    response_payload["provider"] = ai_result["provider"]
    response_payload["model"] = ai_result["model"]
    response_payload["fallback_used"] = ai_result["fallback_used"]
    response_payload["fallback_reason"] = ai_result.get("fallback_reason", "")
    response_payload["cached"] = False

    save_cached_response(cache_key, response_payload)
    return jsonify(response_payload)


@app.errorhandler(429)
def handle_rate_limit(_err):
    """Return friendly JSON when an IP hits the hourly rate limit."""
    return (
        jsonify(
            {
                "error": (
                    "Rate limit reached (10 AI requests per hour or 30 file uploads per hour). "
                    "Please wait a bit before trying again."
                )
            }
        ),
        429,
    )


@app.errorhandler(413)
def handle_payload_too_large(_err):
    """Return friendly JSON if someone sends an oversized file or HTTP request."""
    return (
        jsonify(
            {
                "error": f"Upload or request is too large (max 25 MB for files, {MAX_NOTES_CHARS:,} characters of notes)."
            }
        ),
        413,
    )


@app.post("/api/upload")
@limiter.limit("30 per hour")
def upload_notes_file():
    """Accept a .txt, .md, .csv, or .pdf file and extract text for the notes box."""
    uploaded = request.files.get("file")
    if not uploaded or not uploaded.filename:
        return jsonify({"error": "Please choose a file to upload."}), 400

    safe_name = Path(uploaded.filename).name
    ext = Path(safe_name).suffix.lower()
    if ext not in ALLOWED_UPLOAD_EXTENSIONS:
        return (
            jsonify(
                {
                    "error": "Unsupported file type. Please upload a .txt, .md, .csv, or .pdf file."
                }
            ),
            400,
        )

    raw_bytes = uploaded.read()
    if not raw_bytes:
        return jsonify({"error": "That file appears to be empty."}), 400

    extracted, err_msg = extract_text_from_upload(safe_name, raw_bytes)
    if err_msg:
        return jsonify({"error": err_msg}), 400

    cleaned = (extracted or "").strip()
    if not cleaned:
        return (
            jsonify(
                {
                    "error": "No readable text was found in this file. If it is a scanned image PDF, copy and paste the text instead."
                }
            ),
            400,
        )

    trimmed = len(cleaned) > MAX_NOTES_CHARS
    return jsonify(
        {
            "filename": safe_name,
            "text": cleaned[:MAX_NOTES_CHARS],
            "original_length": len(cleaned),
            "trimmed": trimmed,
        }
    )


@app.post("/api/summarize")
@ai_rate_limit
def summarize_notes():
    """
    Receive study notes + summary options (short bullets, 3-line per topic, or
    detailed per topic, plus optional example sections).
    """
    data = request.get_json(silent=True)
    summary_length = str((data or {}).get("summary_length") or "short").strip()
    if summary_length not in ALLOWED_SUMMARY_LENGTHS:
        return jsonify({"error": "Invalid summary style selected."}), 400

    include_examples = bool((data or {}).get("include_examples", False))
    extra_key = f"{summary_length}|examples={include_examples}"

    # Short bullet mode
    if summary_length == "short" and not include_examples:
        return handle_ai_endpoint(
            endpoint_name="summarize",
            build_messages=lambda notes: [
                {
                    "role": "system",
                    "content": (
                        "You are a helpful study assistant. Summarize the student's notes "
                        "into 5 to 7 short, clear, easy-to-review bullet points. "
                        "Start each point with '- ' and keep each bullet concise. "
                        "Do not add JSON, tables, or extra intro/outro text."
                    ),
                },
                {
                    "role": "user",
                    "content": f"Summarize these study notes:\n\n{notes}",
                },
            ],
            build_payload=lambda ai_result: {
                "style": summary_length,
                "include_examples": False,
                **ai_result["content"],
            },
            validator=validate_short_summary,
            temperature=0.3,
            extra_key=extra_key,
        )

    # Topic-by-topic JSON mode (supports 3-line summaries, detailed mode, and examples)
    if summary_length == "topic_3":
        depth_instruction = (
            "Break the student's notes into its main topics. For each topic, write a clear "
            "3-line summary (about 3 concise sentences covering the core idea)."
        )
    elif summary_length == "detailed":
        depth_instruction = (
            "Break the student's notes into its main topics. For each topic, write a thorough "
            "4 to 5 sentence study-guide summary with key details."
        )
    else:
        depth_instruction = (
            "Group the student's notes into 2 to 4 short key topics. For each topic, write a "
            "brief 1 to 2 sentence summary."
        )

    example_instruction = (
        ' Also include an "example" string for each topic giving one simple, concrete example.'
        if include_examples
        else ""
    )
    schema_hint = (
        '[{"topic": "...", "summary": "...", "example": "..."}]'
        if include_examples
        else '[{"topic": "...", "summary": "..."}]'
    )

    return handle_ai_endpoint(
        endpoint_name="summarize",
        build_messages=lambda notes: [
            {
                "role": "system",
                "content": (
                    f"You are a helpful study assistant. {depth_instruction}{example_instruction} "
                    f"Do not include tables. Return ONLY valid JSON (no markdown, no extra text) "
                    f"as an array of objects: {schema_hint}"
                ),
            },
            {
                "role": "user",
                "content": f"Summarize these study notes:\n\n{notes}",
            },
        ],
        build_payload=lambda ai_result: {
            "style": summary_length,
            "include_examples": include_examples,
            "topics": ai_result["content"],
        },
        validator=lambda raw: validate_topic_summary(raw, include_examples=include_examples),
        temperature=0.35,
        extra_key=extra_key,
    )


@app.post("/api/flashcards")
@ai_rate_limit
def make_flashcards():
    """Generate 8 study flashcards from notes and validate the strict JSON output."""
    return handle_ai_endpoint(
        endpoint_name="flashcards",
        build_messages=lambda notes: [
            {
                "role": "system",
                "content": (
                    "You are a helpful study assistant. Create exactly 8 flashcards from the "
                    "student's notes. Return ONLY valid JSON (no markdown, no explanation) as an "
                    'array of 8 objects with keys "question" and "answer", like: '
                    '[{"question": "...", "answer": "..."}]. Keep questions clear and answers concise.'
                ),
            },
            {
                "role": "user",
                "content": f"Create 8 flashcards from these notes:\n\n{notes}",
            },
        ],
        build_payload=lambda ai_result: {"cards": ai_result["content"]},
        validator=validate_flashcards,
        temperature=0.4,
    )


@app.post("/api/quiz")
@ai_rate_limit
def generate_quiz():
    """Generate 5 multiple-choice questions with answers and explanations."""
    return handle_ai_endpoint(
        endpoint_name="quiz",
        build_messages=lambda notes: [
            {
                "role": "system",
                "content": (
                    "You are a helpful study assistant. Create exactly 5 multiple-choice "
                    "questions from the student's notes. Return ONLY valid JSON (no markdown, "
                    "no extra text) as an array of 5 objects with these exact keys: "
                    '"question" (string), "options" (array of 4 strings), '
                    '"correct_index" (integer 0 to 3), and "explanation" (short string).'
                ),
            },
            {
                "role": "user",
                "content": f"Create a 5-question multiple-choice quiz from these notes:\n\n{notes}",
            },
        ],
        build_payload=lambda ai_result: {"questions": ai_result["content"]},
        validator=validate_quiz,
        temperature=0.4,
    )


@app.post("/api/chat")
@ai_rate_limit
def doubt_chatbot():
    """
    Answer a student's study doubts inside the floating corner chat window.
    Uses pasted notes (if any) as helpful context while honoring the selected AI model.
    """
    if request.content_length and request.content_length > 128 * 1024:
        return jsonify({"error": "Message or notes payload is too large."}), 413

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid request format."}), 400

    question = data.get("question")
    if not isinstance(question, str) or not question.strip():
        return jsonify({"error": "Please type a question first."}), 400
    clean_question = question.strip()
    if len(clean_question) > 1000:
        return jsonify({"error": "Please keep your chat question under 1,000 characters."}), 400

    notes = data.get("notes")
    clean_notes = notes.strip() if isinstance(notes, str) else ""
    if len(clean_notes) > MAX_NOTES_CHARS:
        return jsonify({"error": f"Notes exceed {MAX_NOTES_CHARS:,} characters."}), 400

    # Keep only safe user/assistant turns from recent chat history (max 6 messages)
    safe_history = []
    raw_history = data.get("history")
    if isinstance(raw_history, list):
        for item in raw_history[-6:]:
            if not isinstance(item, dict):
                continue
            role = item.get("role")
            content = item.get("content")
            if role in ("user", "assistant") and isinstance(content, str) and content.strip():
                safe_history.append({"role": role, "content": content.strip()[:1000]})

    selected_model = str(data.get("model") or "auto").strip()
    history_sig = json.dumps(safe_history, ensure_ascii=False)
    cache_key = make_cache_key(
        "chat",
        selected_model,
        clean_notes,
        extra_key=f"{history_sig}|{clean_question}",
    )

    cached = get_cached_response(cache_key)
    if cached is not None:
        return jsonify(cached)

    system_prompt = (
        "You are a friendly, patient AI study tutor in a small doubt-clearing chat window. "
        "Explain concepts clearly in plain, beginner-friendly words. Keep replies concise "
        "(a few short sentences or bullet points) unless the student asks for more detail."
    )
    if clean_notes:
        system_prompt += (
            "\n\nHere are the student's current study notes for context (use them when "
            f"relevant, and also answer general study doubts accurately):\n{clean_notes}"
        )

    messages = [{"role": "system", "content": system_prompt}]
    messages.extend(safe_history)
    messages.append({"role": "user", "content": clean_question})

    ai_result, ai_error = call_ai_chat(messages, selected_model=selected_model, temperature=0.4)
    if ai_error:
        return jsonify({"error": ai_error}), 503

    payload = {
        "reply": ai_result["content"],
        "provider": ai_result["provider"],
        "model": ai_result["model"],
        "fallback_used": ai_result["fallback_used"],
        "fallback_reason": ai_result.get("fallback_reason", ""),
        "cached": False,
    }
    save_cached_response(cache_key, payload)
    return jsonify(payload)


def detect_image_mime(raw_bytes):
    """Verify the uploaded image's real magic bytes and return its MIME type."""
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(raw_bytes) >= 12 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        return "image/webp"
    return None


def validate_paper_answers(raw_text):
    """
    Validate JSON solutions from a question paper image:
    [{"number": "Q1", "question": "...", "answer": "..."}].
    Falls back cleanly to a single formatted solution card if plain text was returned.
    """
    try:
        parsed = extract_json_payload(raw_text)
        if isinstance(parsed, dict):
            parsed = parsed.get("answers") or parsed.get("questions") or parsed.get("solutions")
        if isinstance(parsed, list):
            items = []
            for idx, entry in enumerate(parsed, start=1):
                if not isinstance(entry, dict):
                    continue
                q_num = str(entry.get("number") or f"Q{idx}").strip()
                q_text = str(entry.get("question") or "").strip()
                ans = str(entry.get("answer") or "").strip()
                if ans:
                    items.append(
                        {
                            "number": q_num or f"Q{idx}",
                            "question": q_text or f"Question {idx}",
                            "answer": ans,
                        }
                    )
            if items:
                return items[:20], None
    except json.JSONDecodeError:
        pass

    cleaned = raw_text.strip()
    if not cleaned:
        return None, "empty answer"
    return [
        {
            "number": "Solutions",
            "question": "Answers from your question paper",
            "answer": cleaned,
        }
    ], None


@app.post("/api/solve-paper")
@ai_rate_limit
def solve_question_paper():
    """
    Accept an uploaded question paper image (.png, .jpg, .webp), optional
    instructions, and optional study notes, then ask a vision AI model to answer.
    """
    image_file = request.files.get("image")
    if not image_file or not image_file.filename:
        return jsonify({"error": "Please upload a question paper image first."}), 400

    raw_bytes = image_file.read()
    if not raw_bytes:
        return jsonify({"error": "That image file appears to be empty."}), 400
    if len(raw_bytes) > MAX_PAPER_IMAGE_BYTES:
        return jsonify({"error": "Please upload an image smaller than 10 MB."}), 400

    mime_type = detect_image_mime(raw_bytes)
    if not mime_type:
        return jsonify({"error": "Please upload a valid PNG, JPG, or WebP image."}), 400

    instructions = str(request.form.get("instructions") or "").strip()
    if len(instructions) > 500:
        return jsonify({"error": "Extra instructions must be 500 characters or fewer."}), 400

    notes = str(request.form.get("notes") or "").strip()
    if len(notes) > MAX_NOTES_CHARS:
        return jsonify({"error": f"Notes exceed {MAX_NOTES_CHARS:,} characters."}), 400

    selected_model = str(request.form.get("model") or "auto").strip()
    image_hash = hashlib.sha256(raw_bytes).hexdigest()
    cache_key = make_cache_key(
        "solve_paper",
        selected_model,
        notes,
        extra_key=f"{image_hash}|{instructions}",
    )

    cached = get_cached_response(cache_key)
    if cached is not None:
        return jsonify(cached)

    b64_image = base64.b64encode(raw_bytes).decode("ascii")
    data_url = f"data:{mime_type};base64,{b64_image}"

    prompt_parts = [
        "Read the questions shown in this question paper image carefully and answer each one clearly.",
        'Return ONLY valid JSON (no markdown) as an array of objects: '
        '[{"number": "Q1", "question": "exact or summarized question text", '
        '"answer": "clear, accurate, step-by-step answer"}].',
    ]
    if instructions:
        prompt_parts.append(f"Student's extra instructions: {instructions}")
    if notes:
        prompt_parts.append(f"Reference study notes from the student:\n{notes}")

    messages = [
        {
            "role": "system",
            "content": (
                "You are an accurate, helpful tutor helping a student solve questions "
                "from an uploaded question paper image. Show clear steps for math/science "
                "problems and concise, complete answers for theory questions."
            ),
        },
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "\n\n".join(prompt_parts)},
                {"type": "image_url", "image_url": {"url": data_url}},
            ],
        },
    ]

    ai_result, ai_error = call_ai_chat(
        messages,
        selected_model=selected_model,
        temperature=0.25,
        validator=validate_paper_answers,
        timeout=60,
    )
    if ai_error:
        return jsonify({"error": ai_error}), 503

    payload = {
        "solutions": ai_result["content"],
        "provider": ai_result["provider"],
        "model": ai_result["model"],
        "fallback_used": ai_result["fallback_used"],
        "fallback_reason": ai_result.get("fallback_reason", ""),
        "cached": False,
    }
    save_cached_response(cache_key, payload)
    return jsonify(payload)


if __name__ == "__main__":
    # Keep debug=False by default so stack traces are never exposed unintentionally
    port = int(os.getenv("PORT", "5000"))
    host = "0.0.0.0" if os.getenv("PORT") else "127.0.0.1"
    debug_mode = os.getenv("FLASK_DEBUG", "false").lower() == "true"
    app.run(host=host, port=port, debug=debug_mode)
