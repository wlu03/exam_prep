import json
import uuid
from pathlib import Path
from datetime import datetime, timezone
from typing import Optional

BASE = Path(__file__).parent
EXAMS_DIR = BASE / "exams"
ATTEMPTS_DIR = BASE / "attempts"

EXAMS_DIR.mkdir(exist_ok=True)
ATTEMPTS_DIR.mkdir(exist_ok=True)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def save_exam(name: str, source_filename: str, questions: list[dict]) -> dict:
    exam_id = str(uuid.uuid4())
    for q in questions:
        q["id"] = str(uuid.uuid4())

    exam = {
        "id": exam_id,
        "name": name,
        "source_filename": source_filename,
        "created_at": _now(),
        "questions": questions,
    }
    (EXAMS_DIR / f"{exam_id}.json").write_text(json.dumps(exam, indent=2))
    return exam


def list_exams() -> list[dict]:
    summaries = []
    for path in EXAMS_DIR.glob("*.json"):
        try:
            data = json.loads(path.read_text())
        except (json.JSONDecodeError, OSError):
            continue
        summaries.append({
            "id": data["id"],
            "name": data["name"],
            "source_filename": data["source_filename"],
            "created_at": data["created_at"],
            "question_count": len(data["questions"]),
        })
    summaries.sort(key=lambda e: e["created_at"], reverse=True)
    return summaries


def get_exam(exam_id: str) -> Optional[dict]:
    path = EXAMS_DIR / f"{exam_id}.json"
    if not path.exists():
        return None
    return json.loads(path.read_text())


def delete_exam(exam_id: str) -> None:
    path = EXAMS_DIR / f"{exam_id}.json"
    if path.exists():
        path.unlink()
    for ap in ATTEMPTS_DIR.glob(f"{exam_id}_*.json"):
        ap.unlink()


def save_attempt(
    exam_id: str,
    question_id: str,
    user_answer: str,
    result: dict,
    diagram: Optional[dict] = None,
) -> dict:
    attempt_id = str(uuid.uuid4())
    attempt = {
        "id": attempt_id,
        "exam_id": exam_id,
        "question_id": question_id,
        "user_answer": user_answer,
        "score": result["score"],
        "max_score": result["max_score"],
        "feedback": result["feedback"],
        "strengths": result["strengths"],
        "improvements": result["improvements"],
        "created_at": _now(),
    }
    if diagram:
        attempt["diagram_png_base64"] = diagram.get("png_base64")
        attempt["diagram_structured"] = diagram.get("structured")
    path = ATTEMPTS_DIR / f"{exam_id}_{question_id}_{attempt_id}.json"
    path.write_text(json.dumps(attempt, indent=2))
    return attempt


def list_attempts(exam_id: str, question_id: str) -> list[dict]:
    attempts = []
    for path in ATTEMPTS_DIR.glob(f"{exam_id}_{question_id}_*.json"):
        try:
            attempts.append(json.loads(path.read_text()))
        except (json.JSONDecodeError, OSError):
            continue
    attempts.sort(key=lambda a: a["created_at"], reverse=True)
    return attempts
