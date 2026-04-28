"use strict";

const state = {
  exams: [],
  currentExamId: null,
  currentExam: null,
  editors: {}, // questionId -> FSMEditor instance
};

const DIAGRAM_STORAGE_PREFIX = "fsm-diagram:";

function diagramStorageKey(examId, questionId) {
  return `${DIAGRAM_STORAGE_PREFIX}${examId}:${questionId}`;
}

function loadDiagram(examId, questionId) {
  try {
    const raw = localStorage.getItem(diagramStorageKey(examId, questionId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveDiagram(examId, questionId, data) {
  try {
    if (!data || (data.nodes?.length === 0 && data.links?.length === 0)) {
      localStorage.removeItem(diagramStorageKey(examId, questionId));
    } else {
      localStorage.setItem(diagramStorageKey(examId, questionId), JSON.stringify(data));
    }
  } catch (e) {
    console.warn("Could not save diagram:", e);
  }
}

const KATEX_DELIMS = [
  { left: "$$", right: "$$", display: true },
  { left: "$", right: "$", display: false },
  { left: "\\(", right: "\\)", display: false },
  { left: "\\[", right: "\\]", display: true },
];

function renderMath(element) {
  if (typeof renderMathInElement !== "function") {
    // KaTeX not yet loaded; retry shortly
    setTimeout(() => renderMath(element), 100);
    return;
  }
  renderMathInElement(element, {
    delimiters: KATEX_DELIMS,
    throwOnError: false,
    errorColor: "#f87171",
  });
}

function escapeHtml(s) {
  if (s == null) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Markdown rendering. We protect LaTeX math regions ($...$, $$...$$, \(...\),
// \[...\]) before running the markdown parser, then restore them so KaTeX
// auto-render can pick them up. Without this, markdown would parse `_x_` and
// `*x*` inside math as italic/emphasis and mangle equations.
const MATH_PREFIX = "%%MATHPROTECT_";
const MATH_SUFFIX = "_PROTECTMATH%%";
const MATH_RESTORE_RE = /%%MATHPROTECT_(\d+)_PROTECTMATH%%/g;

function _protectMath(text) {
  const regions = [];
  const stash = (m) => {
    regions.push(m);
    return `${MATH_PREFIX}${regions.length - 1}${MATH_SUFFIX}`;
  };
  const protectedText = text
    .replace(/\$\$([\s\S]+?)\$\$/g, stash)
    .replace(/\\\[([\s\S]+?)\\\]/g, stash)
    .replace(/\\\(([\s\S]+?)\\\)/g, stash)
    .replace(/\$([^\n$]+?)\$/g, stash);
  return { protectedText, regions };
}

function _restoreMath(html, regions) {
  return html.replace(MATH_RESTORE_RE, (_, i) => regions[parseInt(i, 10)]);
}

function renderMarkdown(text) {
  if (!text) return "";
  if (typeof marked === "undefined") return escapeHtml(text).replace(/\n/g, "<br>");
  const { protectedText, regions } = _protectMath(String(text));
  const html = marked.parse(protectedText);
  return _restoreMath(html, regions);
}

function renderMarkdownInline(text) {
  if (!text) return "";
  if (typeof marked === "undefined") return escapeHtml(text);
  const { protectedText, regions } = _protectMath(String(text));
  const html = marked.parseInline(protectedText);
  return _restoreMath(html, regions);
}

function configureMarked() {
  if (typeof marked === "undefined") return;
  marked.setOptions({
    gfm: true,
    breaks: true, // single newline -> <br>; matches how Claude tends to format
  });
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  const isJson = res.headers.get("content-type")?.includes("application/json");
  const body = isJson ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = isJson && body && body.error ? body.error : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return body;
}

async function loadExams() {
  state.exams = await api("/api/exams");
  renderExamList();
}

function renderExamList() {
  const ul = document.getElementById("exam-list");
  ul.innerHTML = "";
  if (state.exams.length === 0) {
    ul.innerHTML = '<li style="cursor:default;background:transparent;color:var(--muted);font-size:13px;text-align:center;padding:8px;">No exams yet</li>';
    return;
  }
  for (const exam of state.exams) {
    const li = document.createElement("li");
    if (exam.id === state.currentExamId) li.classList.add("active");
    li.innerHTML = `
      <span class="exam-name">${escapeHtml(exam.name)}</span>
      <span class="exam-meta">${exam.question_count} question${exam.question_count === 1 ? "" : "s"} • ${formatDate(exam.created_at)}</span>
    `;
    li.addEventListener("click", () => loadExam(exam.id));
    ul.appendChild(li);
  }
}

async function loadExam(examId) {
  // Tear down editors from the previous exam
  for (const qid of Object.keys(state.editors)) destroyDiagramEditor(qid);

  state.currentExamId = examId;
  renderExamList();
  document.getElementById("empty-state").hidden = true;
  document.getElementById("exam-view").hidden = false;
  document.getElementById("questions-list").innerHTML = '<p class="muted">Loading…</p>';

  try {
    state.currentExam = await api(`/api/exams/${examId}`);
  } catch (err) {
    document.getElementById("questions-list").innerHTML = `<p class="status error">Failed to load: ${escapeHtml(err.message)}</p>`;
    return;
  }
  renderExam();
  // Load past attempts in parallel
  for (const q of state.currentExam.questions) {
    loadAttempts(state.currentExam.id, q.id);
  }
}

function renderExam() {
  const exam = state.currentExam;
  document.getElementById("exam-title").textContent = exam.name;
  document.getElementById("exam-meta").textContent =
    `${exam.questions.length} question${exam.questions.length === 1 ? "" : "s"} • From ${exam.source_filename} • ${formatDate(exam.created_at)}`;

  const container = document.getElementById("questions-list");
  container.innerHTML = "";

  for (const q of exam.questions) {
    const card = document.createElement("div");
    card.className = "question-card";
    card.dataset.questionId = q.id;

    const ptsLabel = q.max_points ? `${q.max_points} point${q.max_points === 1 ? "" : "s"}` : "";
    const refButton = q.reference_answer
      ? `<button class="reference-toggle" data-action="toggle-ref">Show reference answer</button>
         <div class="reference-block markdown-content hidden">${renderMarkdown(q.reference_answer)}</div>`
      : "";

    card.innerHTML = `
      <div class="question-header">
        <span class="question-number">Question ${escapeHtml(q.number)}</span>
        <span class="question-points">${ptsLabel}</span>
      </div>
      <div class="question-text markdown-content">${renderMarkdown(q.question_text)}</div>
      ${refButton}
      <textarea class="answer-textarea" placeholder="Type your answer here. You can use $...$ for math (it'll render after grading)..."></textarea>
      <div class="diagram-section">
        <button class="diagram-toggle" data-action="toggle-diagram">Add diagram (DFA / NFA / PDA / TM)</button>
        <div class="diagram-wrap">
          <div class="diagram-help">
            <strong>Controls:</strong>
            <kbd>Double-click</kbd> empty space → add state ·
            <kbd>Double-click</kbd> a state → toggle accept (double circle) ·
            <kbd>Shift</kbd>+drag from a state → transition ·
            <kbd>Shift</kbd>+drag from empty space to a state → start arrow ·
            <kbd>Shift</kbd>+drag a state to itself → self-loop ·
            Click an item then type to label it ·
            <kbd>Delete</kbd> to remove ·
            Use <code>_0</code> for subscripts (q₀), <code>\\epsilon</code> for ε.
            <br><strong>Label syntax:</strong> DFA/NFA: <code>a</code> or <code>a,b</code> · PDA: <code>a,X/YX</code> (read,pop/push) · TM: <code>a/b,R</code> (read/write,direction).
          </div>
          <canvas class="diagram-canvas" width="700" height="320"></canvas>
          <div class="diagram-controls">
            <button class="clear-btn" data-action="clear-diagram">Clear</button>
            <span class="diagram-status"></span>
          </div>
        </div>
      </div>
      <div class="action-row">
        <button data-action="grade">Grade Answer</button>
        <span class="grading-status"></span>
      </div>
      <div class="result-container"></div>
      <div class="attempts-section">
        <button class="attempts-toggle" data-action="toggle-attempts">Past attempts (loading…)</button>
        <div class="attempts-list"></div>
      </div>
    `;
    container.appendChild(card);
    renderMath(card.querySelector(".question-text"));
    if (q.reference_answer) {
      renderMath(card.querySelector(".reference-block"));
    }

    // Auto-open the diagram editor if there's a saved drawing
    const saved = loadDiagram(exam.id, q.id);
    if (saved) {
      ensureDiagramEditor(card, q.id);
    }
  }
}

function ensureDiagramEditor(card, questionId) {
  if (state.editors[questionId]) return state.editors[questionId];

  const canvas = card.querySelector(".diagram-canvas");
  const status = card.querySelector(".diagram-status");
  const wrap = card.querySelector(".diagram-wrap");
  const toggle = card.querySelector('button[data-action="toggle-diagram"]');

  // Set canvas pixel size to match its CSS width for crisp rendering
  const cssWidth = canvas.clientWidth || 700;
  canvas.width = cssWidth;
  canvas.height = 320;

  const examId = state.currentExamId;
  const editor = new FSMEditor(canvas, {
    onChange: (data) => {
      saveDiagram(examId, questionId, data);
      const ts = new Date().toLocaleTimeString();
      status.textContent = data.nodes.length === 0 ? "" : `Saved at ${ts}`;
    },
  });

  const saved = loadDiagram(examId, questionId);
  if (saved) editor.deserialize(saved);

  wrap.classList.add("expanded");
  toggle.classList.add("active");
  toggle.textContent = "Hide diagram";

  state.editors[questionId] = editor;
  return editor;
}

function destroyDiagramEditor(questionId) {
  const editor = state.editors[questionId];
  if (editor) {
    editor.destroy();
    delete state.editors[questionId];
  }
}

function getResultClass(score, maxScore) {
  const pct = maxScore > 0 ? score / maxScore : 0;
  if (pct >= 0.8) return "";
  if (pct >= 0.5) return "medium";
  return "low";
}

function renderResult(card, attempt) {
  const container = card.querySelector(".result-container");
  const cls = getResultClass(attempt.score, attempt.max_score);
  const strengthsHtml = (attempt.strengths || []).length
    ? `<div class="result-section"><h4>Strengths</h4><ul class="markdown-content">${attempt.strengths.map(s => `<li>${renderMarkdownInline(s)}</li>`).join("")}</ul></div>`
    : "";
  const improvementsHtml = (attempt.improvements || []).length
    ? `<div class="result-section"><h4>Improvements</h4><ul class="markdown-content">${attempt.improvements.map(s => `<li>${renderMarkdownInline(s)}</li>`).join("")}</ul></div>`
    : "";

  container.innerHTML = `
    <div class="result-block ${cls}">
      <div class="result-score">Score: ${attempt.score} / ${attempt.max_score}</div>
      <div class="result-feedback markdown-content">${renderMarkdown(attempt.feedback)}</div>
      ${strengthsHtml}
      ${improvementsHtml}
    </div>
  `;
  renderMath(container);
}

async function loadAttempts(examId, questionId) {
  const card = document.querySelector(`.question-card[data-question-id="${questionId}"]`);
  if (!card) return;
  const toggleBtn = card.querySelector(".attempts-toggle");
  const list = card.querySelector(".attempts-list");

  let attempts;
  try {
    attempts = await api(`/api/attempts/${examId}/${questionId}`);
  } catch {
    toggleBtn.textContent = "Past attempts (failed to load)";
    return;
  }

  if (attempts.length === 0) {
    toggleBtn.textContent = "No past attempts";
    toggleBtn.disabled = true;
    return;
  }
  toggleBtn.textContent = `Past attempts (${attempts.length})`;
  list.innerHTML = attempts.map(a => {
    const answerHtml = a.user_answer
      ? `<div class="attempt-answer">${escapeHtml(a.user_answer)}</div>`
      : "";
    const diagramHtml = a.diagram_png_base64
      ? `<div class="attempt-diagram"><img src="data:image/png;base64,${a.diagram_png_base64}" alt="Diagram"></div>`
      : "";
    return `
      <div class="attempt-item">
        <div class="attempt-meta">
          <span>${formatDate(a.created_at)}</span>
          <span><strong>${a.score} / ${a.max_score}</strong></span>
        </div>
        ${answerHtml}
        ${diagramHtml}
        <div class="markdown-content">${renderMarkdown(a.feedback)}</div>
      </div>
    `;
  }).join("");
  renderMath(list);
}

async function gradeAnswer(card) {
  const questionId = card.dataset.questionId;
  const textarea = card.querySelector(".answer-textarea");
  const status = card.querySelector(".grading-status");
  const button = card.querySelector('button[data-action="grade"]');
  const answer = textarea.value.trim();

  // Build diagram payload if an editor exists and isn't empty
  const editor = state.editors[questionId];
  let diagram = null;
  if (editor && !editor.isEmpty()) {
    diagram = {
      png_base64: editor.toPNG().replace(/^data:image\/png;base64,/, ""),
      structured: editor.toStructuredJSON(),
    };
  }

  if (!answer && !diagram) {
    status.textContent = "Write an answer or draw a diagram first.";
    status.className = "grading-status error";
    return;
  }

  button.disabled = true;
  status.textContent = "Grading…";
  status.className = "grading-status";

  try {
    const attempt = await api("/api/grade", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        exam_id: state.currentExamId,
        question_id: questionId,
        user_answer: answer,
        diagram: diagram,
      }),
    });
    status.textContent = "";
    renderResult(card, attempt);
    loadAttempts(state.currentExamId, questionId);
  } catch (err) {
    status.textContent = `Error: ${err.message}`;
    status.className = "grading-status error";
  } finally {
    button.disabled = false;
  }
}

document.addEventListener("click", (e) => {
  const action = e.target.dataset?.action;
  if (!action) return;
  const card = e.target.closest(".question-card");

  if (action === "grade" && card) {
    gradeAnswer(card);
  } else if (action === "toggle-ref" && card) {
    const block = card.querySelector(".reference-block");
    const wasHidden = block.classList.contains("hidden");
    block.classList.toggle("hidden");
    e.target.textContent = wasHidden ? "Hide reference answer" : "Show reference answer";
  } else if (action === "toggle-attempts" && card) {
    card.querySelector(".attempts-list").classList.toggle("expanded");
  } else if (action === "toggle-diagram" && card) {
    const questionId = card.dataset.questionId;
    const wrap = card.querySelector(".diagram-wrap");
    if (wrap.classList.contains("expanded")) {
      // Collapse — keep the editor instance so its data survives, but stop the caret
      wrap.classList.remove("expanded");
      e.target.classList.remove("active");
      e.target.textContent = "Add diagram (DFA / NFA / PDA / TM)";
    } else {
      ensureDiagramEditor(card, questionId);
    }
  } else if (action === "clear-diagram" && card) {
    const questionId = card.dataset.questionId;
    const editor = state.editors[questionId];
    if (editor && confirm("Clear the diagram?")) {
      editor.clear();
    }
  }
});

document.getElementById("upload-btn").addEventListener("click", async () => {
  const input = document.getElementById("file-input");
  const nameInput = document.getElementById("exam-name");
  const status = document.getElementById("upload-status");
  const button = document.getElementById("upload-btn");

  if (!input.files.length) {
    status.textContent = "Choose a file first.";
    status.className = "status error";
    return;
  }

  const fd = new FormData();
  fd.append("file", input.files[0]);
  if (nameInput.value.trim()) fd.append("name", nameInput.value.trim());

  button.disabled = true;
  status.textContent = "Extracting questions (this may take 20–60 seconds)…";
  status.className = "status";

  try {
    const exam = await api("/api/exams", { method: "POST", body: fd });
    status.textContent = `Extracted ${exam.questions.length} question${exam.questions.length === 1 ? "" : "s"}.`;
    status.className = "status success";
    input.value = "";
    nameInput.value = "";
    await loadExams();
    loadExam(exam.id);
  } catch (err) {
    status.textContent = `Error: ${err.message}`;
    status.className = "status error";
  } finally {
    button.disabled = false;
  }
});

document.getElementById("delete-exam-btn").addEventListener("click", async () => {
  if (!state.currentExamId) return;
  if (!confirm(`Delete this exam and all attempts? This cannot be undone.`)) return;
  try {
    await api(`/api/exams/${state.currentExamId}`, { method: "DELETE" });
    state.currentExamId = null;
    state.currentExam = null;
    document.getElementById("exam-view").hidden = true;
    document.getElementById("empty-state").hidden = false;
    await loadExams();
  } catch (err) {
    alert(`Failed to delete: ${err.message}`);
  }
});

configureMarked();
loadExams();
