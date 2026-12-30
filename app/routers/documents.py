"""Document tree, inspection and explicit document operations."""
import json
import uuid
from urllib.parse import quote_plus

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from app.config import settings
from app.schemas import Action, Document, Inspector, Tree
from app.services.aws_clients import aws
from app.services.presentation import check_key, chunk_view, event_view, is_current

router = APIRouter(prefix="/documents")


@router.get("/tree", response_model=Tree)
def tree() -> Tree:
    """Merge current S3 objects with DynamoDB ingestion state and tombstones."""
    cfg, clients = settings(), aws()
    state = {item["file_key"]: item for item in clients.state.documents()}
    docs = []
    for page in clients.s3.get_paginator("list_objects_v2").paginate(Bucket=cfg.s3_bucket_name, Prefix=cfg.s3_prefix):
        for item in page.get("Contents", []):
            key = item["Key"]
            if key.rsplit(".", 1)[-1].lower() not in {"pdf", "txt", "md"}:
                continue
            row = state.pop(key, {})
            status = row.get("status", "Pending")
            if status == "Deleted" or "pending_chunk_ids" in row:
                status = "Pending"
            docs.append(Document(file_key=key, status=status, chunk_count=len(row.get("chunk_ids", [])),
                                 size=item["Size"], last_updated=row.get("last_updated")))
    docs.extend(Document(file_key=key, status="Deleted", chunk_count=0, size=0,
                         last_updated=row.get("last_updated")) for key, row in state.items() if row.get("status") == "Deleted")
    return Tree(documents=docs, storage_bytes=sum(doc.size for doc in docs))


@router.get("/{file_key:path}/chunks", response_model=Inspector)
def chunks(file_key: str) -> Inspector:
    """Show committed hash history and currently visible chunks."""
    check_key(file_key)
    clients = aws()
    state = clients.state.get(file_key)
    latest = next((event_view(row) for row in clients.state.events() if row["file_key"] == file_key), None)
    chunks = [chunk_view(hit) for hit in clients.vectors.chunks(file_key) if is_current(hit, state)]
    return Inspector(current_hash=state.get("content_hash"), previous_hash=state.get("previous_hash"),
                     chunking=dict(state.get("chunking", {})), chunks=chunks, latest_event=latest)


@router.post("/{file_key:path}/resync", response_model=Action, status_code=202)
def resync(file_key: str) -> Action:
    """Queue an idempotent forced sync of the current S3 object."""
    check_key(file_key)
    cfg, clients = settings(), aws()
    clients.s3.head_object(Bucket=cfg.s3_bucket_name, Key=file_key)
    payload = {"Records": [{"eventSource": "aws:s3", "eventName": "ObjectCreated:Manual",
                            "force_resync": True, "request_id": uuid.uuid4().hex,
                            "s3": {"bucket": {"name": cfg.s3_bucket_name}, "object": {"key": quote_plus(file_key)}}}]}
    result = clients.sqs.send_message(QueueUrl=cfg.sqs_queue_url, MessageBody=json.dumps(payload))
    return Action(status="Queued", message_id=result["MessageId"])


@router.get("/{file_key:path}/download")
def download(file_key: str) -> StreamingResponse:
    """Stream the source through the authenticated API."""
    check_key(file_key)
    obj = aws().s3.get_object(Bucket=settings().s3_bucket_name, Key=file_key)
    body = obj["Body"]

    def stream():
        with body:
            yield from body.iter_chunks(128 * 1024)

    name = quote_plus(file_key.rsplit("/", 1)[-1]).replace("+", "%20")
    return StreamingResponse(stream(), media_type="application/octet-stream",
                             headers={"Content-Disposition": f"attachment; filename*=UTF-8''{name}",
                                      "Content-Length": str(obj["ContentLength"])})


@router.delete("/{file_key:path}", response_model=Action, status_code=202)
def delete(file_key: str) -> Action:
    """Delete the S3 object. Its notification schedules vector cleanup."""
    check_key(file_key)
    clients, cfg = aws(), settings()
    clients.s3.delete_object(Bucket=cfg.s3_bucket_name, Key=file_key)
    return Action(status="Source deleted. Vector cleanup queued by S3.")
