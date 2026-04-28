import base64
import json
from typing import Optional

import anthropic
from pydantic import BaseModel

client = anthropic.Anthropic()

MODEL = "claude-opus-4-7"


class ExtractedQuestion(BaseModel):
    number: str
    question_text: str
    reference_answer: Optional[str] = None
    max_points: Optional[int] = None


class ExtractedExam(BaseModel):
    questions: list[ExtractedQuestion]


class GradingResult(BaseModel):
    score: float
    max_score: float
    feedback: str
    strengths: list[str]
    improvements: list[str]


EXTRACTION_PROMPT = r"""You are extracting free-response questions from an exam document.

For each distinct free-response (open-ended) question in this document:
1. Capture the question's number/identifier exactly as shown (e.g. "1", "2a", "Q3", "Problem 4").
2. Capture the full question text, preserving the original wording and structure.
3. Wrap ALL mathematical content in LaTeX delimiters: $...$ for inline math, $$...$$ for display math.
   - This includes variables (x, y, n), expressions, equations, fractions, integrals, summations, Greek letters, set notation, etc.
   - Even single variables should be wrapped: write $x$ not x, $\pi$ not pi, $\mathbb{R}$ not R.
   - Use proper LaTeX commands: \frac{a}{b}, \int_0^1, \sum_{i=1}^n, \sqrt{x}, \cdot, \neq, \leq, \geq, \in, \subseteq, etc.
4. If a reference answer, expected solution, marking scheme, or solution key is shown for the question, capture it in reference_answer (also with $...$ math). Otherwise leave it null.
5. If a point value is specified (e.g. "[10 points]", "(5 pts)"), capture the integer in max_points. Otherwise leave it null.

Skip:
- Multiple-choice questions (only free-response)
- Cover pages, instructions, formula sheets that are not questions
- Headers, page numbers, course logistics

Return the questions in their original order in the document."""


def extract_questions(file_bytes: bytes, media_type: str) -> list[dict]:
    """Extract free-response questions from a PDF or image."""
    b64 = base64.standard_b64encode(file_bytes).decode("utf-8")

    if media_type == "application/pdf":
        media_block = {
            "type": "document",
            "source": {
                "type": "base64",
                "media_type": "application/pdf",
                "data": b64,
            },
        }
    else:
        media_block = {
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": media_type,
                "data": b64,
            },
        }

    response = client.messages.parse(
        model=MODEL,
        max_tokens=16000,
        thinking={"type": "adaptive"},
        messages=[
            {
                "role": "user",
                "content": [media_block, {"type": "text", "text": EXTRACTION_PROMPT}],
            }
        ],
        output_format=ExtractedExam,
    )

    extracted = response.parsed_output
    if extracted is None:
        raise RuntimeError("Claude did not return structured output. Try a clearer document.")
    return [q.model_dump() for q in extracted.questions]


GRADING_SYSTEM = r"""You are a precise, constructive grader for free-response exam questions.

Score the student's answer on correctness, completeness, mathematical rigor, and clarity of reasoning. Be fair but rigorous — partial credit is appropriate when reasoning is sound but execution has small errors.

Format ALL math in your feedback with LaTeX: $...$ for inline, $$...$$ for display.

Return:
- score: numeric score out of max_score (can be a decimal like 7.5)
- max_score: the maximum possible
- feedback: 2-5 sentences explaining the grade, referencing specific parts of the student's answer
- strengths: 1-3 specific things they did well (empty list if none)
- improvements: 1-3 specific things to work on (empty list if the answer is essentially perfect)

Guidelines:
- If a reference answer is provided, use it as the gold standard but accept equivalent correct approaches.
- If no reference answer is provided, grade based on standard correctness in the subject area.
- Right answer with no work shown -> some deduction depending on the question type.
- Right reasoning with arithmetic slip -> small deduction.
- Wrong approach entirely -> mostly zero, but credit any correct intermediate steps."""


def grade_answer(
    question: dict,
    user_answer: str,
    diagram: Optional[dict] = None,
) -> dict:
    """Grade a student's free-response answer.

    `diagram`, if provided, is a dict with keys:
      - png_base64: base64-encoded PNG of the rendered diagram (no data: prefix)
      - structured: {states, start_state, accept_states, transitions}
    """
    max_points = question.get("max_points") or 10
    ref = question.get("reference_answer") or ""

    text_parts = [
        f"Question {question['number']} (worth {max_points} points):",
        question["question_text"],
    ]
    if ref:
        text_parts.append(f"\nReference answer / marking scheme:\n{ref}")

    if user_answer:
        text_parts.append(f"\nStudent's written answer:\n{user_answer}")
    else:
        text_parts.append("\nStudent did not write a textual answer.")

    has_diagram = bool(diagram and diagram.get("png_base64"))
    if has_diagram:
        structured = diagram.get("structured") or {}
        text_parts.append(
            "\nThe student also drew a diagram (attached as an image below). "
            "Here is its structured representation extracted directly from the editor — "
            "treat this as the source of truth for which states/transitions exist; the "
            "image is for visual context (layout, self-loops, etc.):\n"
            f"```json\n{json.dumps(structured, indent=2)}\n```"
        )
        text_parts.append(
            "\nIf the question asked for an automaton (DFA, NFA, PDA, Turing machine), "
            "grade the diagram for correctness: are the right states present, is exactly "
            "one start state marked, are accept states correct, do transitions cover the "
            "alphabet appropriately for the machine type (DFAs need exactly one transition "
            "per symbol per state; NFAs may have 0/multiple/ε), and does the machine "
            "actually compute / recognize / accept the intended language? Note any "
            "unreachable states, missing transitions, or incorrect labels."
        )

    text_parts.append(f"\nGrade out of {max_points}.")

    user_content: list = [{"type": "text", "text": "\n".join(text_parts)}]
    if has_diagram:
        user_content.append({
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": "image/png",
                "data": diagram["png_base64"],
            },
        })

    response = client.messages.parse(
        model=MODEL,
        max_tokens=8000,
        thinking={"type": "adaptive"},
        system=GRADING_SYSTEM,
        messages=[{"role": "user", "content": user_content}],
        output_format=GradingResult,
    )

    result = response.parsed_output
    if result is None:
        raise RuntimeError("Claude did not return a grading result.")

    data = result.model_dump()
    data["max_score"] = float(max_points)
    data["score"] = max(0.0, min(float(max_points), float(data["score"])))
    return data
