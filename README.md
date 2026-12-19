# 📚 Study Assistant

A clean, beginner-friendly **Study Assistant** web app built with plain **HTML, CSS, and JavaScript** on the frontend and a small **Python Flask** backend.

Paste your study notes (or upload a `.pdf`, `.csv`, `.txt`, or `.md` file) and turn them into summaries, interactive flip flashcards, multiple-choice quizzes, and doubt explanations—while keeping all AI API keys safely hidden on the server.

---

## ✨ Features

- **📝 Summary (with Custom Depth & Examples):**
  - Choose **Quick bullets (5–7 points)**, **3-line summary per topic**, or **Detailed guide per topic**.
  - Optional **Include Example section** checkbox adds a concrete example card under each topic.
- **💡 Select-to-Explain:** Highlight any word or phrase inside a generated summary to pop up **💡 Explain**, which opens the AI chatbot and explains that term with an example.
- **🗂️ Flashcards:** Generates 8 interactive 3D flip flashcards (`Question` ↔ `Answer`) with **Previous / Next** buttons and a live counter.
- **✅ Quiz:** Generates 5 multiple-choice questions one at a time with green/red answer feedback, explanations, and a final score screen with **Try again**.
- **📄 Question Paper Image Solver:** Upload a `.png`, `.jpg`, or `.webp` photo/screenshot of a question paper (with optional instructions and notes context) to get step-by-step solutions.
- **💬 Corner AI Doubt Helper:** Floating bottom-right chatbot popup where students can ask follow-up study doubts about their notes.
- **⏱️ Pomodoro Timer:** 25-minute Focus / 5-minute Break timer (with custom Focus 1–120 min and Break 1–60 min adjustments), Start, Pause, Reset, and a built-in chime sound.
- **🔊 Read-Aloud Speaker:** Built-in browser speech button (`🔊 Speak` / `⏹ Stop`) on summaries, flashcards, quizzes, chatbot replies, and question paper answers.
- **💾 Saved Data & Privacy:** Saves your last notes, summary, chosen AI model, and recent 5 quiz scores in `localStorage` with a **Clear saved data** button, plus a light/dark mode toggle and mobile-friendly layout.
- **🛡️ Free Quota Protections:**
  - Server-side rate limiting (`10` AI requests/hour and `30` file uploads/hour per IP via `Flask-Limiter`).
  - Bounded in-memory response cache (`AI_CACHE`) so identical repeat requests don't spend AI quota.
  - Input size limits (`25,000` characters of notes, `25 MB` document uploads, `10 MB` question paper images).
  - Automatic fallback across **Google Gemini → Groq → NVIDIA NIM** (or pick any model manually in the dropdown).

---

## 📁 Project Structure

```text
study-assisstant/
├── app.py            # Python Flask server, AI fallback chain, file extraction, security headers
├── index.html        # Webpage structure, tabs, chatbot popup, and Study Assistant icon
├── style.css         # Responsive light/dark theme, 3D card flip, mobile styles
├── script.js         # Frontend logic, fetch calls, timer, speech, and localStorage
├── requirements.txt  # Python dependencies
├── .env.example      # Safe template for API keys and model names (no real keys!)
├── .gitignore        # Excludes .env and .venv from Git
└── README.md         # Setup, deployment, and testing guide
```

---

## 🚀 Setup & Run Locally (Beginner Steps)

### 1. Create and activate a virtual environment (`.venv`)

**On Windows (PowerShell):**
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```
*(If PowerShell says running scripts is disabled, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once and run the activate command again.)*

**On macOS / Linux:**
```bash
python3 -m venv .venv
source .venv/bin/activate
```

### 2. Install Python packages
```bash
pip install -r requirements.txt
```

### 3. Create your `.env` file
Copy `.env.example` to a new file named `.env`:

**On Windows (PowerShell):**
```powershell
Copy-Item .env.example .env
```

**On macOS / Linux:**
```bash
cp .env.example .env
```

Open `.env` and add at least one free API key (you can add all three for automatic fallback!).

### 4. Where to get each free API key
> **Important:** Free model names and limits change over time—check each provider's dashboard to confirm which models are currently free on your account.

1. **Google Gemini** *(also handles Question Paper images)*
   - Get a free key: [Google AI Studio](https://aistudio.google.com/apikey)
   - Put it in `GEMINI_API_KEY=...`
   - Default in `.env.example`: `GEMINI_MODEL_NAME=gemini-3.5-flash-lite`
2. **Groq** *(very fast text generation)*
   - Get a free key: [Groq Console → API Keys](https://console.groq.com/keys)
   - Put it in `GROQ_API_KEY=...`
   - Default in `.env.example`: `GROQ_MODEL_NAME=openai/gpt-oss-20b`
3. **NVIDIA NIM** *(optional 3rd fallback)*
   - Get a free key: [NVIDIA NIM (`build.nvidia.com`)](https://build.nvidia.com/)
   - Put it in `NVIDIA_API_KEY=...`
   - Default in `.env.example`: `NVIDIA_MODEL_NAME=qwen/qwen4-35b-a3b`

*(Tip: You can list multiple backup models separated by commas in `.env`, e.g. `GROQ_MODEL_NAME=openai/gpt-oss-20b,qwen/qwen3.8-27b`.)*

### 5. Run the app
```bash
python app.py
```
Then open **[http://localhost:5000](http://localhost:5000)** in your browser!

---

## 🌐 Deploy for Free (e.g. on Render)

1. **Push your code to GitHub:**
   - Make sure `.gitignore` is in your repo and **never** commit `.env` (check with `git status`—`.env` must NOT appear!).
2. **Create a new Web Service on [Render](https://render.com/):**
   - Connect your GitHub repository.
   - **Runtime:** `Python 3`
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:**
     ```bash
     gunicorn -w 1 --threads 4 --timeout 90 app:app
     ```
     *(Using `-w 1` keeps our in-memory rate limiter and cache shared accurately across all visitors on Render's free tier.)*
3. **Add Environment Variables safely in Render:**
   - Go to **Dashboard → Your Service → Environment → Add Environment Variable**.
   - Add `GEMINI_API_KEY`, `GEMINI_MODEL_NAME`, `GROQ_API_KEY`, `GROQ_MODEL_NAME` (and optionally `NVIDIA_API_KEY`, `NVIDIA_MODEL_NAME`), plus `TRUST_PROXY=true`.
   - Click **Deploy**—Render automatically serves your site over **HTTPS**!

---

## ✅ Complete Feature Testing Checklist

- [ ] **Page & Theme:** Open `http://localhost:5000`; confirm the Study Assistant book icon appears on the browser tab and **🌙 Dark mode / ☀️ Light mode** switches cleanly.
- [ ] **Notes & Limit:** Type/paste notes and watch the live `0 / 25,000 characters` counter update; verify pasting > 25,000 characters shows the friendly red warning; test **🧹 Clear notes**.
- [ ] **File Upload:** Upload a `.txt`, `.csv`, or `.pdf` file with **📄 Upload file** and confirm the extracted text loads into the notes box.
- [ ] **Model Dropdown:** Confirm **Auto** plus your configured Gemini, Groq, and NVIDIA models appear (and stay selected after refreshing).
- [ ] **Summary Styles & Examples:** Test **Quick bullets**, **3-line summary per topic**, and **Detailed guide per topic** with **Include Example section** checked.
- [ ] **Select-to-Explain:** Highlight any word inside a generated summary, click **💡 Explain**, and verify the Doubt Helper chatbot opens and explains it with an example.
- [ ] **Read Aloud:** Click **🔊 Speak** on a summary, flashcard, quiz, or chatbot reply and confirm audio plays and **⏹ Stop** stops it.
- [ ] **Flashcards:** Click **🗂️ Make flashcards**, flip cards on click, and step through all 8 cards with **← Previous** and **Next →**.
- [ ] **Quiz:** Click **✅ Start quiz**, answer all 5 questions (checking green/red highlights and explanations), verify the final score screen, and test **🔄 Try again**.
- [ ] **Question Paper Solver:** Open **📄 Question Paper**, upload a `.png`/`.jpg` photo of questions, and click **🧠 Answer Questions**.
- [ ] **Doubt Chatbot:** Click **💬 Ask AI** in the bottom-right corner, ask a question, and confirm it replies.
- [ ] **Pomodoro Timer:** Open **⏱️ Timer**, click **🔔 Test sound**, test **▶ Start**, **⏸ Pause**, **↺ Reset**, and try setting custom Focus/Break minutes with **Apply times**.
- [ ] **Saved Data & Clear:** Refresh the page and confirm notes, summary, and recent quiz scores persist; then click **🗑️ Clear saved data** and confirm they clear.
- [ ] **Cache & Rate Limit:** Click **✨ Summarize** twice with identical notes/model and confirm the second response shows `• Cached (saved AI quota)`.
- [ ] **Mobile Layout:** Open browser DevTools (`F12` → `Ctrl + Shift + M`) on a phone size and confirm tabs, dropdowns, chatbot, and buttons fit without sideways overflow.
- [ ] **API Key Safety:** Open DevTools **Network** and **Sources** tabs and confirm zero API keys appear anywhere in browser requests or HTML/JS files.
