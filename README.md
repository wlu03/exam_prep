# Exam Prep

A local web app for practicing free-response exam questions. Upload a PDF or
image of an exam, Claude extracts the questions (with LaTeX math preserved),
then you practice answering them and Claude grades your work.

Everything runs locally and is stored on your own disk.

## Features

- **PDF and image extraction** — upload PDFs, PNGs, JPGs, WEBPs, or GIFs;
  Claude pulls out every free-response question.
- **LaTeX math rendering** — all math is wrapped in `$...$` and rendered live
  with KaTeX in the browser.
- **Built-in diagram editor** — draw DFAs, NFAs, PDAs, and Turing machines
  inline on each question; the drawing is sent to Claude alongside your
  written answer for grading.
- **AI grading** — get a score, written feedback, strengths, and improvements
  for each answer, calibrated to the question's point value.
- **Reference answers** — if the source document includes a marking scheme or
  solution key, it's extracted too and hidden behind a toggle (so you can
  attempt the question first).
- **Persistent history** — every exam you upload and every attempt you submit
  is saved as a JSON file on disk; past attempts (with their diagram
  thumbnails) are shown inline under each question.

## Requirements

- Python 3.10+
- An [Anthropic API key](https://console.claude.com/settings/keys)

## Setup

```bash
cd /Users/wesleylu/Projects/Class/exam_prep

# Create a virtualenv and install dependencies
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Running

```bash
export ANTHROPIC_API_KEY=sk-ant-...   # your key
python3 app.py
```

Then open <http://127.0.0.1:5000> in your browser.

To stop the server, press `Ctrl+C`.

## Usage

1. **Upload an exam.** Use the sidebar form: pick a PDF or image, optionally
   give it a name, click *Upload & Extract*. Extraction usually takes 20–60
   seconds for a multi-page PDF.
2. **Pick a saved exam** from the sidebar to view its questions.
3. **Answer a question.** Type your response in the textarea. You can use
   `$...$` for math; it'll be rendered after grading.
4. **Click *Grade Answer*.** Claude returns a score, feedback, strengths, and
   improvements (5–15 seconds).
5. **Toggle *Past attempts*** to see all prior attempts for the same question
   with their scores and feedback.
6. **Toggle *Show reference answer*** if one was extracted — useful after you
   attempt the question.

### Drawing automata

Each question has an *Add diagram* button. Click it to open an inline canvas
on which you can sketch a finite automaton, pushdown automaton, or Turing
machine. Controls (adapted from Evan Wallace's
[FSM Designer](https://madebyevan.com/fsm/)):

| Action                                          | Result                              |
| ----------------------------------------------- | ----------------------------------- |
| **Double-click** on empty canvas                | Add a state                         |
| **Double-click** on a state                     | Toggle accept (double circle)       |
| **Shift + drag** from one state to another      | Add a transition                    |
| **Shift + drag** from empty space to a state    | Mark it as the start state          |
| **Shift + drag** a state to itself              | Add a self-loop                     |
| Click an item then **type**                     | Edit its label                      |
| **Delete** key                                  | Remove the selected state/edge      |
| Type `_0`, `_1`, …                              | Subscripts (q₀, q₁, …)              |
| Type `\epsilon` or `\eps`                       | Epsilon (ε)                         |
| Type `\alpha`, `\beta`, … (any Greek letter)    | Greek letter                        |

Recommended label syntax (Claude understands these conventions when grading):

| Machine | Transition label             | Meaning                    |
| ------- | ---------------------------- | -------------------------- |
| DFA/NFA | `a` or `a,b`                 | Symbol(s) consumed         |
| NFA     | `\eps`                       | Epsilon transition         |
| PDA     | `a, X / YX`                  | Read `a`, pop `X`, push `Y X` |
| TM      | `a / b, R`                   | Read `a`, write `b`, move Right |
| Multi-tape TM | `a₁,a₂ / b₁,b₂, R,L`   | Per-tape read/write/move   |

The diagram is **auto-saved** to your browser's `localStorage` keyed by
question, so it persists across page reloads. When you click *Grade Answer*,
the editor sends Claude both:

1. A **PNG screenshot** of the diagram (visual context)
2. A **structured JSON description** (`{states, start_state, accept_states,
   transitions}`) extracted directly from the editor — this is the source of
   truth for grading, so labels you type get parsed unambiguously.

You can grade with just a diagram, just text, or both.

## Where things are stored

```
exam_prep/
├── exams/      # one JSON file per exam (questions + metadata)
└── attempts/   # one JSON file per graded attempt
```

Both folders are gitignored. Deleting an exam from the UI also deletes all of
its attempts.

## Configuration

Settings live at the top of `claude_client.py`:

- `MODEL = "claude-opus-4-7"` — the Claude model used for both extraction and
  grading. Switch to `"claude-sonnet-4-6"` to cut costs ~5× with minimal
  quality loss for most subjects.

The Flask upload size limit (32 MB by default) is in `app.py`:

```python
app.config["MAX_CONTENT_LENGTH"] = 32 * 1024 * 1024
```

## Project layout

```
exam_prep/
├── app.py              # Flask routes
├── claude_client.py    # Claude API: extraction + grading
├── storage.py          # JSON file storage
├── requirements.txt
├── static/
│   ├── index.html
│   ├── style.css
│   ├── app.js          # Vanilla JS frontend, KaTeX rendering
│   └── fsm.js          # Multi-instance FSM editor (adapted from evanw/fsm, MIT)
├── exams/              # gitignored
└── attempts/           # gitignored
```

## Credits

The diagram editor (`static/fsm.js`) is adapted from
[Evan Wallace's Finite State Machine Designer](https://github.com/evanw/fsm)
(MIT License, © 2010 Evan Wallace), refactored into a multi-instance class so
that several canvases can coexist on a single page.

## Cost notes

This app uses `claude-opus-4-7` by default with adaptive thinking. Rough
ballpark per operation:

- **Extraction** of a 5-page PDF: a few cents
- **Grading** one answer: under a cent

If you're doing high volume, switch to Sonnet 4.6 (see Configuration above).

## Troubleshooting

- **"ANTHROPIC_API_KEY environment variable not set"** — export the key in
  your shell before running `python3 app.py`. It must be set in the same
  shell session that launches the server.
- **"Extraction failed"** — usually means the document was unreadable
  (corrupted PDF, blurry photo) or had no recognizable free-response
  questions. Try a clearer scan.
- **"No free-response questions were found"** — the document only had
  multiple-choice or no questions at all.
- **Math doesn't render** — check the browser console; KaTeX is loaded from a
  CDN, so you need internet access for the rendering library.
