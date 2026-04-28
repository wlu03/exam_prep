import os
import sys
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

from claude_client import extract_questions, grade_answer
from storage import (
    delete_exam,
    get_exam,
    list_attempts,
    list_exams,
    save_attempt,
    save_exam,
)

app = Flask(__name__, static_folder="static", static_url_path="/static")

# Limit upload size to 32 MB
app.config["MAX_CONTENT_LENGTH"] = 32 * 1024 * 1024

EXTENSION_MEDIA_TYPES = {
    "pdf": "application/pdf",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "gif": "image/gif",
}


@app.route("/")
def index():
    return send_from_directory("static", "index.html")


@app.route("/api/exams", methods=["GET"])
def api_list_exams():
    return jsonify(list_exams())


@app.route("/api/exams", methods=["POST"])
def api_upload_exam():
    if "file" not in request.files:
        return jsonify({"error": "No file provided (form field 'file')"}), 400

    file = request.files["file"]
    if not file.filename:
        return jsonify({"error": "Empty filename"}), 400

    name = (request.form.get("name") or "").strip() or Path(file.filename).stem
    ext = Path(file.filename).suffix.lower().lstrip(".")
    media_type = EXTENSION_MEDIA_TYPES.get(ext)
    if not media_type:
        return jsonify({
            "error": f"Unsupported file type '.{ext}'. Use PDF, PNG, JPG, JPEG, WEBP, or GIF."
        }), 400

    file_bytes = file.read()
    if not file_bytes:
        return jsonify({"error": "File is empty"}), 400

    try:
        questions = extract_questions(file_bytes, media_type)
    except Exception as e:
        return jsonify({"error": f"Extraction failed: {e}"}), 500

    if not questions:
        return jsonify({"error": "No free-response questions were found in the document."}), 422

    exam = save_exam(name=name, source_filename=file.filename, questions=questions)
    return jsonify(exam)


@app.route("/api/exams/<exam_id>", methods=["GET"])
def api_get_exam(exam_id: str):
    exam = get_exam(exam_id)
    if not exam:
        return jsonify({"error": "Exam not found"}), 404
    return jsonify(exam)


@app.route("/api/exams/<exam_id>", methods=["DELETE"])
def api_delete_exam(exam_id: str):
    delete_exam(exam_id)
    return jsonify({"ok": True})


@app.route("/api/grade", methods=["POST"])
def api_grade():
    data = request.get_json(silent=True) or {}
    exam_id = data.get("exam_id")
    question_id = data.get("question_id")
    user_answer = (data.get("user_answer") or "").strip()
    diagram = data.get("diagram")  # {png_base64, structured} or None

    if not (exam_id and question_id):
        return jsonify({"error": "Missing exam_id or question_id"}), 400
    if not user_answer and not diagram:
        return jsonify({"error": "Provide a written answer or a diagram"}), 400

    exam = get_exam(exam_id)
    if not exam:
        return jsonify({"error": "Exam not found"}), 404

    question = next((q for q in exam["questions"] if q["id"] == question_id), None)
    if not question:
        return jsonify({"error": "Question not found"}), 404

    try:
        result = grade_answer(question, user_answer, diagram=diagram)
    except Exception as e:
        return jsonify({"error": f"Grading failed: {e}"}), 500

    attempt = save_attempt(
        exam_id=exam_id,
        question_id=question_id,
        user_answer=user_answer,
        result=result,
        diagram=diagram,
    )
    return jsonify(attempt)


@app.route("/api/attempts/<exam_id>/<question_id>", methods=["GET"])
def api_attempts(exam_id: str, question_id: str):
    return jsonify(list_attempts(exam_id, question_id))


if __name__ == "__main__":
    if not os.environ.get("ANTHROPIC_API_KEY"):
        print("ERROR: ANTHROPIC_API_KEY environment variable not set.", file=sys.stderr)
        print("Run:  export ANTHROPIC_API_KEY=your-key-here", file=sys.stderr)
        sys.exit(1)
    app.run(host="127.0.0.1", port=5000, debug=True)
