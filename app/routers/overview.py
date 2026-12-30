"""Pipeline telemetry and isolated test uploads."""
import posixpath
import uuid

from fastapi import APIRouter, HTTPException, UploadFile

from app.config import settings
from app.schemas import Event, Metrics, PipelineProgress, UploadResult
from app.services.aws_clients import aws
from app.services.presentation import check_key, event_view
from lambda_handler import SUPPORTED
from processor import MAX_BYTES

router = APIRouter(prefix="/overview")


@router.get("/metrics", response_model=Metrics)
def metrics() -> Metrics:
    """Combine live service counters and the latest 50 worker events."""
    cfg, clients = settings(), aws()
    states = clients.state.documents()
    events = clients.state.events()
    queue = clients.sqs.get_queue_attributes(QueueUrl=cfg.sqs_queue_url, AttributeNames=[
        "ApproximateNumberOfMessagesNotVisible", "ApproximateNumberOfMessagesDelayed",
    ])["Attributes"]
    dlq = clients.sqs.get_queue_attributes(
        QueueUrl=cfg.sqs_dlq_url, AttributeNames=["ApproximateNumberOfMessages"],
    )["Attributes"]
    failures = clients.state.failures()
    return Metrics(
        documents=sum(row.get("status") in {"Synced", "Skipped"} for row in states),
        vectors=clients.vectors.count(), deduplicated_skips=sum(int(row.get("skip_count", 0)) for row in states),
        avg_latency_ms=sum(float(row["latency_ms"]) for row in events) / max(1, len(events)),
        in_flight=int(queue["ApproximateNumberOfMessagesNotVisible"]), delayed=int(queue["ApproximateNumberOfMessagesDelayed"]),
        dlq_visible=int(dlq["ApproximateNumberOfMessages"]),
        recovered=sum(row.get("status") == "Recovered" for row in failures),
        retry_success_rate=(
            sum(row.get("status") == "Recovered" for row in failures) / len(failures)
            if failures else None
        ),
        bedrock_throttles=sum(row["error_category"] in {"ThrottlingException", "TooManyRequestsException"} for row in failures),
        corrupt_files=sum(row["error_category"] == "PDFParsingError" for row in failures),
        last_sync=events[0]["timestamp"] if events else None,
    )


@router.get("/progress", response_model=PipelineProgress | None)
def progress(file_key: str | None = None) -> PipelineProgress | None:
    """Read the latest worker stage, optionally restricted to a particular upload."""
    if file_key is not None:
        check_key(file_key)
    row = aws().state.progress(file_key)
    if not row:
        return None
    return PipelineProgress(**{
        name: int(row[name]) if name == "attempt" else row[name]
        for name in PipelineProgress.model_fields
    })


@router.get("/events", response_model=list[Event])
def events() -> list[Event]:
    """Return the 50 latest committed file-level outcomes."""
    return [event_view(row) for row in aws().state.events()]


@router.post("/simulate-upload", response_model=UploadResult, status_code=201)
def simulate_upload(file: UploadFile) -> UploadResult:
    """Upload a bounded test file beneath the configured sandbox prefix."""
    name = posixpath.basename((file.filename or "").replace(chr(92), "/"))
    if posixpath.splitext(name)[1].lower() not in SUPPORTED or len(name.encode()) > 200:
        raise HTTPException(415, "Use a PDF, TXT, or MD file with a short filename")
    if not file.size or file.size > MAX_BYTES:
        raise HTTPException(413, "Upload must be between 1 byte and 20 MiB")
    cfg = settings()
    key = f"{cfg.s3_prefix}sandbox/{uuid.uuid4().hex}/{name}"
    result = aws().s3.put_object(Bucket=cfg.s3_bucket_name, Key=key, Body=file.file, ContentLength=file.size)
    return UploadResult(file_key=key, version_id=result.get("VersionId"))
