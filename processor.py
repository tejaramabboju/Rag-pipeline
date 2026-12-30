"""Document parsing and Titan v2 embeddings."""
import hashlib
import json
import random
import re
import time
from pathlib import Path
from typing import Any

from botocore.exceptions import ClientError
from pypdf import PdfReader

TITAN = "amazon.titan-embed-text-v2:0"
DIMENSIONS = 1024
MAX_BYTES = 20 * 1024 * 1024
MAX_CHUNKS = 500


class PDFParsingError(ValueError):
    pass


def sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def extract_text(path: Path) -> str:
    if path.suffix == ".pdf":
        try:
            reader = PdfReader(path)
            if len(reader.pages) > 300:
                raise ValueError("PDF exceeds 300 pages")
            content = "\n\n".join(page.extract_text() or "" for page in reader.pages)
        except Exception as exc:
            raise PDFParsingError("Unable to extract text from the PDF") from exc
        if not content.strip():
            raise PDFParsingError("No extractable text. OCR scanned pages before upload.")
        return content
    return path.read_text(encoding="utf-8-sig")


def split_text(text: str, size: int, overlap: int, semantic: bool) -> list[str]:
    if not 0 <= overlap < size:
        raise ValueError("Overlap must be smaller than chunk size")
    text = text.strip()
    chunks = []
    start = 0
    while start < len(text):
        end = min(start + size, len(text))
        if semantic and end < len(text):
            minimum = start + max(size // 2, overlap + 1)
            for separator in ("\n\n", "\n", ". ", " "):
                boundary = text.rfind(separator, minimum, end)
                if boundary >= minimum:
                    end = boundary + len(separator)
                    break
        chunk = text[start:end].strip()
        if chunk:
            chunks.append(chunk)
        if len(chunks) > MAX_CHUNKS:
            raise ValueError("Document exceeds the supported chunk count")
        if end == len(text):
            break
        start = end - overlap
    return chunks


def token_estimate(text: str) -> int:
    return max(len(re.findall(r"\w+|[^\w\s]", text)), (len(text) + 3) // 4)


def embed(client: Any, text: str, model: str = TITAN, attempts: int = 5) -> list[float]:
    for attempt in range(attempts):
        try:
            result = client.invoke_model(
                modelId=model, contentType="application/json", accept="application/json",
                body=json.dumps({"inputText": text, "dimensions": DIMENSIONS, "normalize": True}),
            )
            with result["body"] as body:
                vector = json.load(body)["embedding"]
            if len(vector) != DIMENSIONS:
                raise ValueError("Embedding dimension differs from the index mapping")
            return vector
        except ClientError as exc:
            code = exc.response["Error"]["Code"]
            if code not in {"ThrottlingException", "TooManyRequestsException", "ServiceUnavailableException"} or attempt + 1 == attempts:
                raise
            time.sleep(random.uniform(0, min(8, 0.5 * 2**attempt)))
    raise RuntimeError("Embedding retry budget exhausted")
