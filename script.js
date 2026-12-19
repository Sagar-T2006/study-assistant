/* ==========================================================================
   Study Assistant - Frontend JavaScript (Stage a: Theme, Notes Counter & Tabs)
   ========================================================================== */

// Maximum allowed characters for the shared notes box
const MAX_NOTES_CHARS = 25000;

// Grab the HTML elements we need to work with
const themeToggleBtn = document.getElementById("theme-toggle");
const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
const notesInput = document.getElementById("notes-input");
const clearNotesBtn = document.getElementById("clear-notes-btn");
const charCounter = document.getElementById("char-counter");
const notesLimitMsg = document.getElementById("notes-limit-msg");
const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));

// --------------------------------------------------------------------------
// 1. Light / Dark Mode Toggle
// --------------------------------------------------------------------------
function getSystemTheme() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function getCurrentRenderedTheme() {
  const current = colorSchemeMeta.content;
  if (current === "light" || current === "dark") {
    return current;
  }
  return getSystemTheme();
}

function toggleTheme() {
  const targetTheme = getCurrentRenderedTheme() === "dark" ? "light" : "dark";
  const systemTheme = getSystemTheme();

  try {
    if (targetTheme === systemTheme) {
      // Returning to the OS default: remove our saved override
      localStorage.removeItem("color-scheme");
      colorSchemeMeta.content = "light dark";
    } else {
      // Save explicit user override
      localStorage.setItem("color-scheme", targetTheme);
      colorSchemeMeta.content = targetTheme;
    }
  } catch (err) {
    // Still apply theme for this session even if localStorage is blocked
    colorSchemeMeta.content = targetTheme === systemTheme ? "light dark" : targetTheme;
  }
}

themeToggleBtn.addEventListener("click", toggleTheme);

// Keep theme in sync if changed in another open tab
window.addEventListener("storage", (event) => {
  if (event.key === "color-scheme") {
    colorSchemeMeta.content =
      event.newValue === "light" || event.newValue === "dark"
        ? event.newValue
        : "light dark";
  }
});

// --------------------------------------------------------------------------
// 2. Shared Notes Character Counter & Friendly Limit Message
// --------------------------------------------------------------------------
function updateCharacterCounter() {
  const count = notesInput.value.length;
  const formattedCount = count.toLocaleString();
  const formattedMax = MAX_NOTES_CHARS.toLocaleString();

  charCounter.textContent = `${formattedCount} / ${formattedMax} characters`;

  const isOverLimit = count > MAX_NOTES_CHARS;
  charCounter.classList.toggle("is-over", isOverLimit);
  notesInput.setAttribute("aria-invalid", isOverLimit ? "true" : "false");
  notesLimitMsg.hidden = !isOverLimit;
  if (clearNotesBtn) {
    clearNotesBtn.disabled = count === 0;
  }
}

notesInput.addEventListener("input", updateCharacterCounter);
// Run once on page load in case the browser kept text after a refresh
updateCharacterCounter();

// --------------------------------------------------------------------------
// 3. Accessible Tab Switching (Click + Left/Right Arrow Keys)
// --------------------------------------------------------------------------
function activateTab(selectedTab) {
  const targetPanelId = selectedTab.dataset.panel;

  for (const tab of tabs) {
    const isSelected = tab === selectedTab;
    tab.setAttribute("aria-selected", isSelected ? "true" : "false");
    tab.tabIndex = isSelected ? 0 : -1;
  }

  for (const panel of panels) {
    const isTarget = panel.id === targetPanelId;
    if (isTarget) {
      panel.removeAttribute("hidden");
      panel.tabIndex = 0;
    } else {
      panel.setAttribute("hidden", "until-found");
      panel.removeAttribute("tabindex");
    }
  }

  // Smoothly keep the selected tab visible on narrow phones
  selectedTab.scrollIntoView({ block: "nearest", inline: "nearest" });
}

for (const tab of tabs) {
  tab.addEventListener("click", () => activateTab(tab));

  tab.addEventListener("keydown", (event) => {
    const currentIndex = tabs.indexOf(tab);
    let nextIndex = null;

    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      tabs[nextIndex].focus();
      activateTab(tabs[nextIndex]);
    }
  });
}

// Sync tab selection if browser Find-in-Page opens a hidden panel
for (const panel of panels) {
  panel.addEventListener("beforematch", () => {
    const matchingTab = tabs.find((tab) => tab.dataset.panel === panel.id);
    if (matchingTab) {
      activateTab(matchingTab);
    }
  });
}

// --------------------------------------------------------------------------
// 4. Load Available AI Models (Gemini & Groq) from Flask
// --------------------------------------------------------------------------
const modelSelect = document.getElementById("model-select");
const summarizeBtn = document.getElementById("summarize-btn");
const summaryLoading = document.getElementById("summary-loading");
const summaryError = document.getElementById("summary-error");
const summaryOutput = document.getElementById("summary-output");

const MODEL_STORAGE_KEY = "study_assistant_model";

async function loadAvailableModels() {
  try {
    const response = await fetch("/api/models");
    if (!response.ok) return;

    const data = await response.json();
    if (!Array.isArray(data.models) || data.models.length === 0) return;

    // Remember whichever option was selected before (or saved in localStorage)
    let savedChoice = modelSelect.value;
    try {
      savedChoice = localStorage.getItem(MODEL_STORAGE_KEY) || savedChoice;
    } catch (err) {
      // Ignore storage errors
    }

    // Rebuild dropdown options cleanly using DOM methods
    modelSelect.innerHTML = "";
    for (const item of data.models) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.label;
      modelSelect.appendChild(option);
    }

    if (Array.from(modelSelect.options).some((opt) => opt.value === savedChoice)) {
      modelSelect.value = savedChoice;
    }
  } catch (err) {
    // Keep the default options if the server isn't reachable yet
  }
}

modelSelect.addEventListener("change", () => {
  try {
    localStorage.setItem(MODEL_STORAGE_KEY, modelSelect.value);
  } catch (err) {
    // Ignore storage errors
  }
});

loadAvailableModels();

// --------------------------------------------------------------------------
// 5. Shared Input Helper + Summary Generation (POST /api/summarize)
// --------------------------------------------------------------------------
function getValidNotesOrShowError(errorEl) {
  const notes = notesInput.value.trim();
  errorEl.hidden = true;
  errorEl.textContent = "";

  if (!notes) {
    errorEl.textContent = "Please paste some study notes first.";
    errorEl.hidden = false;
    notesInput.focus();
    return null;
  }

  if (notes.length > MAX_NOTES_CHARS) {
    errorEl.textContent = `Your notes are over ${MAX_NOTES_CHARS.toLocaleString()} characters. Please shorten them first.`;
    errorEl.hidden = false;
    notesInput.focus();
    return null;
  }

  return notes;
}

const summaryLengthSelect = document.getElementById("summary-length");
const includeExamplesCheckbox = document.getElementById("include-examples");

let activeSpeakButton = null;
let activeSpeakIdleLabel = "🔊 Speak";

function stopSpeaking() {
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
  if (activeSpeakButton) {
    activeSpeakButton.classList.remove("is-speaking");
    activeSpeakButton.textContent = activeSpeakIdleLabel;
    activeSpeakButton.setAttribute("aria-pressed", "false");
    activeSpeakButton = null;
  }
}

window.addEventListener("beforeunload", stopSpeaking);

function createSpeakButton(getTextFn, idleLabel = "🔊 Speak", mini = false) {
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
    return null;
  }

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = mini ? "speak-btn speak-btn-mini" : "speak-btn";
  btn.textContent = idleLabel;
  btn.setAttribute("aria-pressed", "false");
  btn.setAttribute("aria-label", "Read generated answer aloud");

  btn.addEventListener("click", () => {
    // If this same button is already speaking, stop it
    if (activeSpeakButton === btn && window.speechSynthesis.speaking) {
      stopSpeaking();
      return;
    }

    const text = String(getTextFn() || "").trim();
    if (!text) return;

    stopSpeaking();

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.0;

    activeSpeakButton = btn;
    activeSpeakIdleLabel = idleLabel;
    btn.classList.add("is-speaking");
    btn.textContent = "⏹ Stop";
    btn.setAttribute("aria-pressed", "true");

    const resetBtn = () => {
      if (activeSpeakButton === btn) {
        btn.classList.remove("is-speaking");
        btn.textContent = idleLabel;
        btn.setAttribute("aria-pressed", "false");
        activeSpeakButton = null;
      }
    };

    utterance.onend = resetBtn;
    utterance.onerror = resetBtn;
    window.speechSynthesis.speak(utterance);
  });

  return btn;
}

function formatSummaryForSpeech(data) {
  if (Array.isArray(data.topics) && data.topics.length > 0) {
    return data.topics
      .map((item) => {
        let part = `${item.topic}. ${item.summary}`;
        if (item.example) {
          part += ` Example: ${item.example}`;
        }
        return part;
      })
      .join(" ");
  }
  return (data.bullets || []).join(". ");
}

function renderSummary(data) {
  stopSpeaking();
  summaryOutput.classList.remove("placeholder-box");
  summaryOutput.innerHTML = "";

  // Show which AI provider & model created the summary + Speak button
  const toolbar = document.createElement("div");
  toolbar.className = "result-toolbar";
  toolbar.appendChild(buildProviderHeader(data));
  const speakBtn = createSpeakButton(() => formatSummaryForSpeech(data), "🔊 Speak summary");
  if (speakBtn) toolbar.appendChild(speakBtn);
  summaryOutput.appendChild(toolbar);

  // Render topic cards (for 3-line per topic / detailed / with examples)
  if (Array.isArray(data.topics) && data.topics.length > 0) {
    const list = document.createElement("div");
    list.className = "topic-list";

    for (const item of data.topics) {
      const card = document.createElement("article");
      card.className = "topic-card";

      const heading = document.createElement("h3");
      heading.className = "topic-title";
      heading.textContent = item.topic;

      const summaryText = document.createElement("p");
      summaryText.className = "topic-summary";
      summaryText.textContent = item.summary;

      card.append(heading, summaryText);

      if (item.example) {
        const exampleBox = document.createElement("div");
        exampleBox.className = "topic-example";

        const label = document.createElement("strong");
        label.textContent = "💡 Example: ";
        const text = document.createElement("span");
        text.textContent = item.example;

        exampleBox.append(label, text);
        card.appendChild(exampleBox);
      }

      list.appendChild(card);
    }

    summaryOutput.appendChild(list);
    return;
  }

  // Render simple bullet points safely using textContent (prevents HTML injection)
  const ul = document.createElement("ul");
  ul.className = "summary-list";
  for (const point of data.bullets || []) {
    const li = document.createElement("li");
    li.textContent = point;
    ul.appendChild(li);
  }

  summaryOutput.appendChild(ul);
}

summarizeBtn.addEventListener("click", async () => {
  const notes = getValidNotesOrShowError(summaryError);
  if (!notes) return;

  // Show loading spinner and lock the button while waiting
  summarizeBtn.disabled = true;
  summaryLoading.hidden = false;
  summaryError.hidden = true;

  try {
    const response = await fetch("/api/summarize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        notes,
        model: modelSelect.value,
        summary_length: summaryLengthSelect.value,
        include_examples: includeExamplesCheckbox.checked,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      summaryError.textContent = data.error || "Could not create summary. Please try again.";
      summaryError.hidden = false;
      return;
    }

    renderSummary(data);
    if (typeof saveLastSummary === "function") {
      saveLastSummary(data);
    }
  } catch (err) {
    summaryError.textContent = "Could not reach the Study Assistant server. Is app.py running?";
    summaryError.hidden = false;
  } finally {
    summarizeBtn.disabled = false;
    summaryLoading.hidden = true;
  }
});

// --------------------------------------------------------------------------
// 6. Flashcards Feature (POST /api/flashcards + 3D Flip Deck)
// --------------------------------------------------------------------------
const flashcardsBtn = document.getElementById("flashcards-btn");
const flashcardsLoading = document.getElementById("flashcards-loading");
const flashcardsError = document.getElementById("flashcards-error");
const flashcardsOutput = document.getElementById("flashcards-output");

let flashcardDeck = [];
let currentCardIndex = 0;
let isCardFlipped = false;

function buildProviderHeader(data) {
  const metaRow = document.createElement("div");
  metaRow.className = "summary-meta";

  const badge = document.createElement("span");
  badge.className = "provider-badge";
  badge.textContent = `⚡ ${data.provider} (${data.model})`;
  metaRow.appendChild(badge);

  if (data.fallback_used) {
    const note = document.createElement("span");
    note.className = "fallback-note";
    note.textContent = data.fallback_reason
      ? `Switched automatically (${data.fallback_reason}).`
      : "Switched automatically because your first choice was busy.";
    metaRow.appendChild(note);
  }

  if (data.cached) {
    const cachedNote = document.createElement("span");
    cachedNote.className = "fallback-note";
    cachedNote.textContent = "• Cached (saved AI quota)";
    metaRow.appendChild(cachedNote);
  }

  return metaRow;
}

function renderFlashcardView(metaData) {
  if (flashcardDeck.length === 0) return;

  stopSpeaking();
  const card = flashcardDeck[currentCardIndex];
  flashcardsOutput.classList.remove("placeholder-box");
  flashcardsOutput.innerHTML = "";

  // Top row: AI model badge + card counter
  const header = document.createElement("div");
  header.className = "flashcards-header";

  if (metaData) {
    header.appendChild(buildProviderHeader(metaData));
  }

  const counter = document.createElement("span");
  counter.className = "card-counter";
  counter.textContent = `Card ${currentCardIndex + 1} of ${flashcardDeck.length}`;
  header.appendChild(counter);

  const cardSpeakBtn = createSpeakButton(
    () => (isCardFlipped ? `Answer: ${card.answer}` : `Question: ${card.question}`),
    "🔊 Speak",
    true
  );
  if (cardSpeakBtn) header.appendChild(cardSpeakBtn);
  flashcardsOutput.appendChild(header);

  // Interactive 3D flip button (works with click, Enter, or Space)
  const cardBtn = document.createElement("button");
  cardBtn.type = "button";
  cardBtn.className = isCardFlipped ? "flashcard is-flipped" : "flashcard";
  cardBtn.setAttribute("aria-pressed", isCardFlipped ? "true" : "false");
  cardBtn.setAttribute(
    "aria-label",
    `Flashcard ${currentCardIndex + 1} of ${flashcardDeck.length}. Click to flip.`
  );

  const inner = document.createElement("div");
  inner.className = "flashcard-inner";

  // Front face (Question)
  const front = document.createElement("div");
  front.className = "flashcard-face flashcard-front";
  const frontLabel = document.createElement("span");
  frontLabel.className = "flashcard-side-label";
  frontLabel.textContent = "Question";
  const frontText = document.createElement("p");
  frontText.className = "flashcard-text";
  frontText.textContent = card.question;
  front.append(frontLabel, frontText);

  // Back face (Answer)
  const back = document.createElement("div");
  back.className = "flashcard-face flashcard-back";
  const backLabel = document.createElement("span");
  backLabel.className = "flashcard-side-label";
  backLabel.textContent = "Answer";
  const backText = document.createElement("p");
  backText.className = "flashcard-text";
  backText.textContent = card.answer;
  back.append(backLabel, backText);

  inner.append(front, back);
  cardBtn.appendChild(inner);

  cardBtn.addEventListener("click", () => {
    isCardFlipped = !isCardFlipped;
    cardBtn.classList.toggle("is-flipped", isCardFlipped);
    cardBtn.setAttribute("aria-pressed", isCardFlipped ? "true" : "false");
  });

  flashcardsOutput.appendChild(cardBtn);

  const hint = document.createElement("p");
  hint.className = "flashcard-hint";
  hint.textContent = "Click the card (or press Space / Enter) to flip between question and answer.";
  flashcardsOutput.appendChild(hint);

  // Previous / Next buttons
  const nav = document.createElement("div");
  nav.className = "flashcards-nav";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "btn btn-secondary";
  prevBtn.textContent = "← Previous";
  prevBtn.disabled = currentCardIndex === 0;
  prevBtn.addEventListener("click", () => {
    if (currentCardIndex > 0) {
      currentCardIndex -= 1;
      isCardFlipped = false;
      renderFlashcardView(metaData);
    }
  });

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "btn btn-secondary";
  nextBtn.textContent = "Next →";
  nextBtn.disabled = currentCardIndex === flashcardDeck.length - 1;
  nextBtn.addEventListener("click", () => {
    if (currentCardIndex < flashcardDeck.length - 1) {
      currentCardIndex += 1;
      isCardFlipped = false;
      renderFlashcardView(metaData);
    }
  });

  nav.append(prevBtn, nextBtn);
  flashcardsOutput.appendChild(nav);
}

flashcardsBtn.addEventListener("click", async () => {
  const notes = getValidNotesOrShowError(flashcardsError);
  if (!notes) return;

  flashcardsBtn.disabled = true;
  flashcardsLoading.hidden = false;
  flashcardsError.hidden = true;

  try {
    const response = await fetch("/api/flashcards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        notes,
        model: modelSelect.value,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      flashcardsError.textContent = data.error || "Could not create flashcards. Please try again.";
      flashcardsError.hidden = false;
      return;
    }

    flashcardDeck = data.cards || [];
    currentCardIndex = 0;
    isCardFlipped = false;
    renderFlashcardView(data);
  } catch (err) {
    flashcardsError.textContent = "Could not reach the Study Assistant server. Is app.py running?";
    flashcardsError.hidden = false;
  } finally {
    flashcardsBtn.disabled = false;
    flashcardsLoading.hidden = true;
  }
});

// --------------------------------------------------------------------------
// 7. Interactive Quiz Feature (POST /api/quiz)
// --------------------------------------------------------------------------
const quizBtn = document.getElementById("quiz-btn");
const quizLoading = document.getElementById("quiz-loading");
const quizError = document.getElementById("quiz-error");
const quizOutput = document.getElementById("quiz-output");

let quizQuestions = [];
let quizIndex = 0;
let quizScore = 0;
let quizMeta = null;

function renderQuizScoreScreen() {
  quizOutput.classList.remove("placeholder-box");
  quizOutput.innerHTML = "";

  if (quizMeta) {
    quizOutput.appendChild(buildProviderHeader(quizMeta));
  }

  const total = quizQuestions.length;
  const percent = total > 0 ? Math.round((quizScore / total) * 100) : 0;

  // Save completed quiz score to localStorage
  if (typeof saveQuizScore === "function") {
    saveQuizScore(quizScore, total, percent);
  }

  const card = document.createElement("div");
  card.className = "quiz-score-card";

  const title = document.createElement("h2");
  title.textContent = "Quiz Complete!";

  const scoreBig = document.createElement("p");
  scoreBig.className = "quiz-score-big";
  scoreBig.textContent = `${quizScore} / ${total} (${percent}%)`;

  const msg = document.createElement("p");
  msg.className = "quiz-score-msg";
  if (percent >= 80) {
    msg.textContent = "Awesome job! You really know these notes.";
  } else if (percent >= 50) {
    msg.textContent = "Nice effort! Review the flashcards or try again to boost your score.";
  } else {
    msg.textContent = "Good start! Read the summary once more and give it another try.";
  }

  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.className = "btn btn-primary";
  retryBtn.textContent = "🔄 Try again";
  retryBtn.addEventListener("click", () => {
    quizIndex = 0;
    quizScore = 0;
    renderQuizQuestion();
  });

  card.append(title, scoreBig, msg, retryBtn);
  quizOutput.appendChild(card);
}

function renderQuizQuestion() {
  if (quizQuestions.length === 0) return;

  stopSpeaking();
  if (quizIndex >= quizQuestions.length) {
    renderQuizScoreScreen();
    return;
  }

  const item = quizQuestions[quizIndex];
  quizOutput.classList.remove("placeholder-box");
  quizOutput.innerHTML = "";

  // Top header: model badge + question progress
  const header = document.createElement("div");
  header.className = "quiz-header";

  if (quizMeta) {
    header.appendChild(buildProviderHeader(quizMeta));
  }

  const progress = document.createElement("span");
  progress.className = "quiz-progress";
  progress.textContent = `Question ${quizIndex + 1} of ${quizQuestions.length} • Score: ${quizScore}`;
  header.appendChild(progress);
  quizOutput.appendChild(header);

  // Question text + Speak button
  const qToolbar = document.createElement("div");
  qToolbar.className = "result-toolbar";
  const qEl = document.createElement("p");
  qEl.className = "quiz-question";
  qEl.textContent = item.question;
  qToolbar.appendChild(qEl);
  const qSpeakBtn = createSpeakButton(
    () => `${item.question}. Options: ${item.options.join(", ")}`,
    "🔊 Speak",
    true
  );
  if (qSpeakBtn) qToolbar.appendChild(qSpeakBtn);
  quizOutput.appendChild(qToolbar);

  // Answer options container
  const optionsWrap = document.createElement("div");
  optionsWrap.className = "quiz-options";

  // Explanation & Next button placeholders (revealed once user clicks an option)
  const explanationBox = document.createElement("div");
  explanationBox.className = "quiz-explanation";
  explanationBox.hidden = true;

  const actionsRow = document.createElement("div");
  actionsRow.className = "quiz-actions";
  actionsRow.hidden = true;

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "btn btn-primary";
  nextBtn.textContent =
    quizIndex === quizQuestions.length - 1 ? "See Final Score →" : "Next Question →";
  nextBtn.addEventListener("click", () => {
    quizIndex += 1;
    renderQuizQuestion();
  });
  actionsRow.appendChild(nextBtn);

  let hasAnswered = false;
  const optionButtons = [];

  item.options.forEach((optionText, optIndex) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "quiz-option";

    const labelSpan = document.createElement("span");
    labelSpan.textContent = optionText;

    const iconSpan = document.createElement("span");
    iconSpan.setAttribute("aria-hidden", "true");

    btn.append(labelSpan, iconSpan);

    btn.addEventListener("click", () => {
      if (hasAnswered) return;
      hasAnswered = true;

      const isCorrect = optIndex === item.correct_index;
      if (isCorrect) {
        quizScore += 1;
        progress.textContent = `Question ${quizIndex + 1} of ${quizQuestions.length} • Score: ${quizScore}`;
      }

      // Color answers green/red and disable all 4 buttons
      optionButtons.forEach((otherBtn, idx) => {
        otherBtn.disabled = true;
        const marker = otherBtn.lastElementChild;
        if (idx === item.correct_index) {
          otherBtn.classList.add("is-correct");
          marker.textContent = "✓";
        } else if (idx === optIndex) {
          otherBtn.classList.add("is-wrong");
          marker.textContent = "✗";
        }
      });

      // Show short explanation + Speak explanation button
      explanationBox.innerHTML = "";
      const expTitle = document.createElement("strong");
      expTitle.textContent = isCorrect ? "Correct!" : "Not quite — here's why:";
      const expText = document.createElement("span");
      expText.textContent = item.explanation;
      explanationBox.append(expTitle, expText);
      const expSpeakBtn = createSpeakButton(() => item.explanation, "🔊 Speak explanation", true);
      if (expSpeakBtn) {
        const expFooter = document.createElement("div");
        expFooter.className = "quiz-exp-footer";
        expFooter.appendChild(expSpeakBtn);
        explanationBox.appendChild(expFooter);
      }
      explanationBox.hidden = false;

      actionsRow.hidden = false;
    });

    optionButtons.push(btn);
    optionsWrap.appendChild(btn);
  });

  quizOutput.append(optionsWrap, explanationBox, actionsRow);
}

quizBtn.addEventListener("click", async () => {
  const notes = getValidNotesOrShowError(quizError);
  if (!notes) return;

  quizBtn.disabled = true;
  quizLoading.hidden = false;
  quizError.hidden = true;

  try {
    const response = await fetch("/api/quiz", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        notes,
        model: modelSelect.value,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      quizError.textContent = data.error || "Could not create quiz. Please try again.";
      quizError.hidden = false;
      return;
    }

    quizQuestions = data.questions || [];
    quizIndex = 0;
    quizScore = 0;
    quizMeta = data;
    renderQuizQuestion();
  } catch (err) {
    quizError.textContent = "Could not reach the Study Assistant server. Is app.py running?";
    quizError.hidden = false;
  } finally {
    quizBtn.disabled = false;
    quizLoading.hidden = true;
  }
});

// --------------------------------------------------------------------------
// 8. Pomodoro Timer (Custom Focus / Break Durations + End Sound)
// --------------------------------------------------------------------------
const TIMER_PREFS_KEY = "study_assistant_timer_prefs";

const modeFocusBtn = document.getElementById("mode-focus-btn");
const modeBreakBtn = document.getElementById("mode-break-btn");
const timerModeLabel = document.getElementById("timer-mode-label");
const timerDisplay = document.getElementById("timer-display");
const timerStatus = document.getElementById("timer-status");
const timerStartBtn = document.getElementById("timer-start-btn");
const timerPauseBtn = document.getElementById("timer-pause-btn");
const timerResetBtn = document.getElementById("timer-reset-btn");
const timerSoundBtn = document.getElementById("timer-sound-btn");
const timerCustomForm = document.getElementById("timer-custom-form");
const customFocusInput = document.getElementById("custom-focus-mins");
const customBreakInput = document.getElementById("custom-break-mins");

let focusMinutes = 25;
let breakMinutes = 5;
let timerMode = "focus"; // "focus" or "break"
let remainingSeconds = focusMinutes * 60;
let timerIntervalId = null;
let audioCtx = null;

function clampMinutes(value, minVal, maxVal, fallback) {
  const num = Number.parseInt(value, 10);
  if (Number.isNaN(num)) return fallback;
  return Math.max(minVal, Math.min(maxVal, num));
}

function loadTimerPrefs() {
  try {
    const raw = localStorage.getItem(TIMER_PREFS_KEY);
    if (!raw) return;
    const prefs = JSON.parse(raw);
    if (prefs && typeof prefs === "object") {
      focusMinutes = clampMinutes(prefs.focusMinutes, 1, 120, 25);
      breakMinutes = clampMinutes(prefs.breakMinutes, 1, 60, 5);
    }
  } catch (err) {
    // Ignore storage errors
  }
  customFocusInput.value = String(focusMinutes);
  customBreakInput.value = String(breakMinutes);
  remainingSeconds = focusMinutes * 60;
}

function getTargetSeconds(mode) {
  return (mode === "focus" ? focusMinutes : breakMinutes) * 60;
}

function ensureAudioUnlocked() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!audioCtx) {
      audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume();
    }
  } catch (err) {
    // Ignore if browser audio is unavailable
  }
}

function playTimerChime() {
  ensureAudioUnlocked();
  if (!audioCtx) return;

  try {
    const now = audioCtx.currentTime;
    // Play three gentle chime notes (C5 -> E5 -> G5) using the built-in Web Audio API
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.18);

      gain.gain.setValueAtTime(0.001, now + i * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.18, now + i * 0.18 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.18 + 0.45);

      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + i * 0.18);
      osc.stop(now + i * 0.18 + 0.46);
    });
  } catch (err) {
    // Ignore audio errors
  }
}

function formatTime(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function updateTimerUI() {
  modeFocusBtn.textContent = `🎯 Focus (${focusMinutes} min)`;
  modeBreakBtn.textContent = `☕ Break (${breakMinutes} min)`;
  timerDisplay.textContent = formatTime(remainingSeconds);
  timerModeLabel.textContent = timerMode === "focus" ? "Focus Session" : "Break Session";
  modeFocusBtn.classList.toggle("is-active-mode", timerMode === "focus");
  modeBreakBtn.classList.toggle("is-active-mode", timerMode === "break");

  const isRunning = timerIntervalId !== null;
  timerStartBtn.disabled = isRunning;
  timerPauseBtn.disabled = !isRunning;
}

function stopTimerInterval() {
  if (timerIntervalId !== null) {
    clearInterval(timerIntervalId);
    timerIntervalId = null;
  }
}

function switchTimerMode(nextMode) {
  stopTimerInterval();
  timerMode = nextMode;
  remainingSeconds = getTargetSeconds(nextMode);
  timerStatus.textContent =
    nextMode === "focus"
      ? `Ready for a ${focusMinutes}-minute focus session.`
      : `Ready for a ${breakMinutes}-minute break.`;
  updateTimerUI();
}

modeFocusBtn.addEventListener("click", () => switchTimerMode("focus"));
modeBreakBtn.addEventListener("click", () => switchTimerMode("break"));

timerStartBtn.addEventListener("click", () => {
  ensureAudioUnlocked();
  if (timerIntervalId !== null) return;

  if (remainingSeconds <= 0) {
    remainingSeconds = getTargetSeconds(timerMode);
  }

  timerStatus.textContent =
    timerMode === "focus"
      ? "Focusing... stay off distractions!"
      : "Break time — stretch and rest your eyes.";

  timerIntervalId = setInterval(() => {
    remainingSeconds -= 1;
    updateTimerUI();

    if (remainingSeconds <= 0) {
      stopTimerInterval();
      playTimerChime();
      timerStatus.textContent =
        timerMode === "focus"
          ? `Focus session complete! Switch to Break (${breakMinutes} min) to recharge.`
          : "Break complete! Ready for your next Focus session.";
      updateTimerUI();
    }
  }, 1000);

  updateTimerUI();
});

timerPauseBtn.addEventListener("click", () => {
  stopTimerInterval();
  timerStatus.textContent = "Timer paused.";
  updateTimerUI();
});

timerResetBtn.addEventListener("click", () => {
  switchTimerMode(timerMode);
});

timerSoundBtn.addEventListener("click", () => {
  playTimerChime();
});

timerCustomForm.addEventListener("submit", (event) => {
  event.preventDefault();
  focusMinutes = clampMinutes(customFocusInput.value, 1, 120, 25);
  breakMinutes = clampMinutes(customBreakInput.value, 1, 60, 5);
  customFocusInput.value = String(focusMinutes);
  customBreakInput.value = String(breakMinutes);

  try {
    localStorage.setItem(
      TIMER_PREFS_KEY,
      JSON.stringify({ focusMinutes, breakMinutes })
    );
  } catch (err) {
    // Ignore storage errors
  }

  switchTimerMode(timerMode);
  timerStatus.textContent = `Updated timer: ${focusMinutes} min focus / ${breakMinutes} min break.`;
});

loadTimerPrefs();
updateTimerUI();

// --------------------------------------------------------------------------
// 9. LocalStorage Persistence (Notes, Summary, Quiz Scores) + Clear Button
// --------------------------------------------------------------------------
const STORAGE_KEYS = {
  notes: "study_assistant_notes",
  summary: "study_assistant_summary",
  quizScores: "study_assistant_quiz_scores",
};

const savedScoresBox = document.getElementById("saved-scores-box");
const savedScoresList = document.getElementById("saved-scores-list");
const clearDataBtn = document.getElementById("clear-data-btn");
const clearStatus = document.getElementById("clear-status");

function saveLastSummary(summaryData) {
  try {
    localStorage.setItem(STORAGE_KEYS.summary, JSON.stringify(summaryData));
  } catch (err) {
    // Ignore storage quota errors
  }
}

function loadQuizScores() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.quizScores);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function renderSavedScores() {
  const scores = loadQuizScores();
  savedScoresList.innerHTML = "";

  if (scores.length === 0) {
    savedScoresBox.hidden = true;
    return;
  }

  for (const entry of scores) {
    const li = document.createElement("li");
    li.textContent = `${entry.score}/${entry.total} (${entry.percent}%) — ${entry.date}`;
    savedScoresList.appendChild(li);
  }
  savedScoresBox.hidden = false;
}

function saveQuizScore(score, total, percent) {
  const scores = loadQuizScores();
  scores.unshift({
    score,
    total,
    percent,
    date: new Date().toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
  });

  // Keep only the 5 most recent quiz attempts
  try {
    localStorage.setItem(STORAGE_KEYS.quizScores, JSON.stringify(scores.slice(0, 5)));
  } catch (err) {
    // Ignore storage errors
  }
  renderSavedScores();
}

// Save notes automatically whenever the user types or pastes
notesInput.addEventListener("input", () => {
  try {
    localStorage.setItem(STORAGE_KEYS.notes, notesInput.value);
  } catch (err) {
    // Ignore storage errors
  }
});

// Restore saved notes, summary, and quiz scores on page load
function restoreSavedData() {
  try {
    const savedNotes = localStorage.getItem(STORAGE_KEYS.notes);
    if (savedNotes !== null) {
      notesInput.value = savedNotes;
      updateCharacterCounter();
    }

    const savedSummaryRaw = localStorage.getItem(STORAGE_KEYS.summary);
    if (savedSummaryRaw) {
      const savedSummary = JSON.parse(savedSummaryRaw);
      if (
        savedSummary &&
        (Array.isArray(savedSummary.bullets) || Array.isArray(savedSummary.topics))
      ) {
        renderSummary(savedSummary);
      }
    }
  } catch (err) {
    // Ignore corrupted storage data
  }

  renderSavedScores();
}

restoreSavedData();

// Clear saved study data (notes, summary, quiz scores)
clearDataBtn.addEventListener("click", () => {
  try {
    localStorage.removeItem(STORAGE_KEYS.notes);
    localStorage.removeItem(STORAGE_KEYS.summary);
    localStorage.removeItem(STORAGE_KEYS.quizScores);
  } catch (err) {
    // Ignore storage errors
  }

  notesInput.value = "";
  updateCharacterCounter();

  summaryOutput.classList.add("placeholder-box");
  summaryOutput.innerHTML = "";
  const p = document.createElement("p");
  p.className = "muted";
  p.textContent = "Paste your notes above, pick Gemini or Groq (or Auto), and click Summarize.";
  summaryOutput.appendChild(p);

  renderSavedScores();
  clearStatus.textContent = "Saved notes, summary, and quiz scores cleared.";
  setTimeout(() => {
    clearStatus.textContent = "";
  }, 4000);
});

// --------------------------------------------------------------------------
// 10. File Upload (.txt, .md, .csv, .pdf) -> Loads Text Into Notes Box
// --------------------------------------------------------------------------
const fileUploadInput = document.getElementById("file-upload");
const uploadBtn = document.getElementById("upload-btn");
const uploadStatus = document.getElementById("upload-status");

uploadBtn.addEventListener("click", () => {
  fileUploadInput.click();
});

clearNotesBtn.addEventListener("click", () => {
  notesInput.value = "";
  uploadStatus.textContent = "";
  updateCharacterCounter();
  try {
    localStorage.removeItem(STORAGE_KEYS.notes);
  } catch (err) {
    // Ignore storage errors
  }
  notesInput.focus();
});

fileUploadInput.addEventListener("change", async () => {
  const file = fileUploadInput.files && fileUploadInput.files[0];
  if (!file) return;

  const maxUploadBytes = 25 * 1024 * 1024;
  if (file.size > maxUploadBytes) {
    uploadStatus.textContent = "That file is over 25 MB. Please choose a smaller file.";
    fileUploadInput.value = "";
    return;
  }

  uploadBtn.disabled = true;
  uploadStatus.textContent = `Reading ${file.name}...`;

  const formData = new FormData();
  formData.append("file", file);

  try {
    const response = await fetch("/api/upload", {
      method: "POST",
      body: formData,
    });
    const data = await response.json();

    if (!response.ok) {
      uploadStatus.textContent = data.error || "Could not read that file.";
      return;
    }

    notesInput.value = data.text;
    updateCharacterCounter();
    try {
      localStorage.setItem(STORAGE_KEYS.notes, notesInput.value);
    } catch (err) {
      // Ignore storage errors
    }

    uploadStatus.textContent = data.trimmed
      ? `Loaded first ${MAX_NOTES_CHARS.toLocaleString()} characters from ${data.filename} (original had ${data.original_length.toLocaleString()}).`
      : `Loaded ${data.filename} (${data.original_length.toLocaleString()} characters).`;
  } catch (err) {
    uploadStatus.textContent = "Could not upload file. Is app.py running?";
  } finally {
    uploadBtn.disabled = false;
    fileUploadInput.value = "";
  }
});

// --------------------------------------------------------------------------
// 11. Floating Corner AI Doubt Chatbot Widget
// --------------------------------------------------------------------------
const chatFab = document.getElementById("chat-fab");
const chatWidget = document.getElementById("chat-widget");
const chatCloseBtn = document.getElementById("chat-close-btn");
const chatClearBtn = document.getElementById("chat-clear-btn");
const chatMessagesEl = document.getElementById("chat-messages");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const chatSendBtn = document.getElementById("chat-send-btn");

let chatHistory = [];
let isChatSending = false;

function appendChatBubble(role, text, metaText = "", isError = false, speakable = false) {
  const bubble = document.createElement("div");
  bubble.className = `chat-bubble ${
    role === "user" ? "chat-bubble-user" : "chat-bubble-ai"
  }${isError ? " chat-bubble-error" : ""}`;

  const body = document.createElement("span");
  body.textContent = text;
  bubble.appendChild(body);

  const chatSpeakBtn =
    role === "assistant" && speakable && !isError
      ? createSpeakButton(() => text, "🔊 Speak", true)
      : null;

  if (metaText || chatSpeakBtn) {
    const footer = document.createElement("div");
    footer.className = "chat-bubble-footer";

    if (metaText) {
      const meta = document.createElement("span");
      meta.className = "chat-bubble-meta";
      meta.textContent = metaText;
      footer.appendChild(meta);
    }

    if (chatSpeakBtn) {
      footer.appendChild(chatSpeakBtn);
    }

    bubble.appendChild(footer);
  }

  chatMessagesEl.appendChild(bubble);
  chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  return bubble;
}

function resetChatMessages() {
  chatHistory = [];
  chatMessagesEl.innerHTML = "";
  appendChatBubble(
    "assistant",
    "Hi! Ask me any study doubt. If you pasted notes in the box above, I can answer questions about them too."
  );
}

function toggleChatWidget(forceOpen) {
  const shouldOpen = typeof forceOpen === "boolean" ? forceOpen : chatWidget.hidden;
  chatWidget.hidden = !shouldOpen;
  chatFab.setAttribute("aria-expanded", shouldOpen ? "true" : "false");

  if (shouldOpen) {
    chatInput.focus();
  }
}

chatFab.addEventListener("click", () => toggleChatWidget());
chatCloseBtn.addEventListener("click", () => {
  toggleChatWidget(false);
  chatFab.focus();
});
chatClearBtn.addEventListener("click", resetChatMessages);

// Close chatbot cleanly with Escape when focused inside it
chatWidget.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    toggleChatWidget(false);
    chatFab.focus();
  }
});

// IME-safe Enter-to-submit inside the chat textarea (Shift+Enter adds a newline)
chatInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    chatForm.requestSubmit();
  }
});

async function sendChatQuestion(question) {
  const cleanQuestion = String(question || "").trim();
  if (!cleanQuestion || isChatSending) return;

  // Check if notes exist (skip if notes are over limit so chat still works cleanly)
  const rawNotes = notesInput.value.trim();
  const contextNotes = rawNotes.length <= MAX_NOTES_CHARS ? rawNotes : "";

  appendChatBubble("user", cleanQuestion);
  isChatSending = true;
  chatSendBtn.disabled = true;

  const typingBubble = appendChatBubble("assistant", "Thinking...");

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question: cleanQuestion,
        notes: contextNotes,
        history: chatHistory.slice(-6),
        model: modelSelect.value,
      }),
    });

    const data = await response.json();
    typingBubble.remove();

    if (!response.ok) {
      appendChatBubble(
        "assistant",
        data.error || "Could not answer right now. Please try again.",
        "",
        true
      );
      return;
    }

    const metaParts = [`⚡ ${data.provider} (${data.model})`];
    if (data.cached) metaParts.push("Cached");
    if (data.fallback_used) metaParts.push("Auto-fallback");

    appendChatBubble("assistant", data.reply, metaParts.join(" • "), false, true);
    chatHistory.push({ role: "user", content: cleanQuestion });
    chatHistory.push({ role: "assistant", content: data.reply });
  } catch (err) {
    typingBubble.remove();
    appendChatBubble(
      "assistant",
      "Could not reach the Study Assistant server. Is app.py running?",
      "",
      true
    );
  } finally {
    isChatSending = false;
    chatSendBtn.disabled = false;
    chatInput.focus();
  }
}

chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isChatSending) return;

  const question = chatInput.value.trim();
  if (!question) return;

  chatInput.value = "";
  await sendChatQuestion(question);
});

resetChatMessages();

// --------------------------------------------------------------------------
// 12. Question Paper Image Solver (POST /api/solve-paper)
// --------------------------------------------------------------------------
const paperImageInput = document.getElementById("paper-image-input");
const paperChooseBtn = document.getElementById("paper-choose-btn");
const paperFileName = document.getElementById("paper-file-name");
const paperPreviewWrap = document.getElementById("paper-preview-wrap");
const paperPreviewImg = document.getElementById("paper-preview");
const paperInstructionsInput = document.getElementById("paper-instructions");
const paperUseNotesCheckbox = document.getElementById("paper-use-notes");
const solvePaperBtn = document.getElementById("solve-paper-btn");
const paperLoading = document.getElementById("paper-loading");
const paperError = document.getElementById("paper-error");
const paperOutput = document.getElementById("paper-output");

let selectedPaperFile = null;
let paperPreviewUrl = null;

paperChooseBtn.addEventListener("click", () => {
  paperImageInput.click();
});

paperImageInput.addEventListener("change", () => {
  const file = paperImageInput.files && paperImageInput.files[0];
  paperError.hidden = true;

  if (!file) return;

  if (file.size > 10 * 1024 * 1024) {
    paperError.textContent = "Please choose an image smaller than 10 MB.";
    paperError.hidden = false;
    paperImageInput.value = "";
    return;
  }

  selectedPaperFile = file;
  paperFileName.textContent = `${file.name} (${Math.round(file.size / 1024).toLocaleString()} KB)`;
  solvePaperBtn.disabled = false;

  if (paperPreviewUrl) {
    URL.revokeObjectURL(paperPreviewUrl);
  }
  paperPreviewUrl = URL.createObjectURL(file);
  paperPreviewImg.src = paperPreviewUrl;
  paperPreviewWrap.hidden = false;
});

function renderPaperSolutions(data) {
  stopSpeaking();
  paperOutput.classList.remove("placeholder-box");
  paperOutput.innerHTML = "";

  const toolbar = document.createElement("div");
  toolbar.className = "result-toolbar";
  toolbar.appendChild(buildProviderHeader(data));
  const speakAllBtn = createSpeakButton(
    () =>
      (data.solutions || [])
        .map((item) => `${item.number}: ${item.question}. Answer: ${item.answer}`)
        .join(" "),
    "🔊 Speak all"
  );
  if (speakAllBtn) toolbar.appendChild(speakAllBtn);
  paperOutput.appendChild(toolbar);

  const list = document.createElement("div");
  list.className = "qa-list";

  for (const item of data.solutions || []) {
    const card = document.createElement("article");
    card.className = "qa-card";

    const qRow = document.createElement("div");
    qRow.className = "qa-question-row";

    const badge = document.createElement("span");
    badge.className = "qa-badge";
    badge.textContent = item.number || "Q";

    const qText = document.createElement("p");
    qText.className = "qa-question";
    qText.textContent = item.question;

    qRow.append(badge, qText);

    const ans = document.createElement("p");
    ans.className = "qa-answer";
    ans.textContent = item.answer;

    card.append(qRow, ans);

    const cardSpeakBtn = createSpeakButton(
      () => `${item.number}: ${item.question}. Answer: ${item.answer}`,
      "🔊 Speak answer",
      true
    );
    if (cardSpeakBtn) {
      const cardFooter = document.createElement("div");
      cardFooter.className = "qa-card-footer";
      cardFooter.appendChild(cardSpeakBtn);
      card.appendChild(cardFooter);
    }

    list.appendChild(card);
  }

  paperOutput.appendChild(list);
}

solvePaperBtn.addEventListener("click", async () => {
  if (!selectedPaperFile) {
    paperError.textContent = "Please upload a question paper image first.";
    paperError.hidden = false;
    return;
  }

  solvePaperBtn.disabled = true;
  paperChooseBtn.disabled = true;
  paperLoading.hidden = false;
  paperError.hidden = true;

  const formData = new FormData();
  formData.append("image", selectedPaperFile);
  formData.append("model", modelSelect.value);
  formData.append("instructions", paperInstructionsInput.value.trim());

  if (paperUseNotesCheckbox.checked) {
    const rawNotes = notesInput.value.trim();
    if (rawNotes.length <= MAX_NOTES_CHARS) {
      formData.append("notes", rawNotes);
    }
  }

  try {
    const response = await fetch("/api/solve-paper", {
      method: "POST",
      body: formData,
    });
    const data = await response.json();

    if (!response.ok) {
      paperError.textContent = data.error || "Could not solve the question paper. Please try again.";
      paperError.hidden = false;
      return;
    }

    renderPaperSolutions(data);
  } catch (err) {
    paperError.textContent = "Could not reach the Study Assistant server. Is app.py running?";
    paperError.hidden = false;
  } finally {
    solvePaperBtn.disabled = false;
    paperChooseBtn.disabled = false;
    paperLoading.hidden = true;
  }
});

// --------------------------------------------------------------------------
// 13. Select-to-Explain Word in Summary -> Opens Chatbot with Meaning + Example
// --------------------------------------------------------------------------
const explainSelectionBtn = document.getElementById("explain-selection-btn");
let selectedSummaryText = "";

function hideExplainPopover() {
  explainSelectionBtn.hidden = true;
  selectedSummaryText = "";
}

function getSummarySelectionInfo() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }

  const text = selection.toString().trim();
  if (!text || text.length > 180) {
    return null;
  }

  // Only show when selection is inside the generated summary content
  const range = selection.getRangeAt(0);
  const containerNode =
    range.commonAncestorContainer.nodeType === Node.TEXT_NODE
      ? range.commonAncestorContainer.parentElement
      : range.commonAncestorContainer;

  if (!containerNode || !containerNode.closest("#summary-output .summary-list, #summary-output .topic-list")) {
    return null;
  }

  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return null;
  }

  return { text, rect };
}

function positionExplainPopover(rect) {
  explainSelectionBtn.hidden = false;
  const btnWidth = explainSelectionBtn.offsetWidth || 110;
  const btnHeight = explainSelectionBtn.offsetHeight || 40;

  let left = rect.left + rect.width / 2 - btnWidth / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - btnWidth - 8));

  let top = rect.top - btnHeight - 8;
  if (top < 8) {
    top = Math.min(rect.bottom + 8, window.innerHeight - btnHeight - 8);
  }

  explainSelectionBtn.style.left = `${Math.round(left)}px`;
  explainSelectionBtn.style.top = `${Math.round(top)}px`;
}

function updateExplainPopover() {
  const info = getSummarySelectionInfo();
  if (!info) {
    hideExplainPopover();
    return;
  }

  selectedSummaryText = info.text;
  const shortLabel =
    info.text.length > 22 ? `${info.text.slice(0, 20)}…` : info.text;
  explainSelectionBtn.textContent = `💡 Explain "${shortLabel}"`;
  positionExplainPopover(info.rect);
}

summaryOutput.addEventListener("mouseup", () => setTimeout(updateExplainPopover, 10));
summaryOutput.addEventListener("touchend", () => setTimeout(updateExplainPopover, 80));
document.addEventListener("selectionchange", updateExplainPopover);

// Replace right-click Copy menu with our Explain popup when text is selected in Summary
summaryOutput.addEventListener("contextmenu", (event) => {
  const info = getSummarySelectionInfo();
  if (info) {
    event.preventDefault();
    updateExplainPopover();
  }
});

// Keep selection intact when pressing the floating Explain button
explainSelectionBtn.addEventListener("mousedown", (event) => {
  event.preventDefault();
});

explainSelectionBtn.addEventListener("click", () => {
  const phrase = selectedSummaryText;
  if (!phrase) return;

  hideExplainPopover();
  const selection = window.getSelection();
  if (selection) {
    selection.removeAllRanges();
  }

  toggleChatWidget(true);
  sendChatQuestion(
    `Explain the meaning of "${phrase}" from my summary in simple words, and give a clear example.`
  );
});

window.addEventListener("scroll", hideExplainPopover, { passive: true });
