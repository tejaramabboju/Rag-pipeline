"""S3 notification consumer with per-key leases and durable vector journals."""
import hashlib
import json
import logging
import os
import tempfile
import time
import traceback
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import unquote_plus

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from processor import MAX_BYTES, embed, extract_text, sha256_file, split_text, token_estimate
from state_manager import StateManager, utc_now
from vector_store import Chunk, OpenSearchStore, connect

log = logging.getLogger(__name__)
log.setLevel(logging.INFO)
SUPPORTED = {".pdf", ".txt", ".md"}


@dataclass(frozen=True)
class StorageEvent:
    bucket: str
    key: str
    name: str
    sequencer: str
    force_id: str | None = None


def parse_body(body: str) -> list[StorageEvent]:
    payload = json.loads(body)
    if payload.get("Event") == "s3:TestEvent":
        return []
    events = []
    for row in payload["Records"]:
        name = row["eventName"]
        if name.split(":")[0] not in {"ObjectCreated", "ObjectRemoved"}:
            continue
        if row["eventSource"] != "aws:s3":
            raise ValueError("Unexpected event source")
        source = row["s3"]
        key = unquote_plus(source["object"]["key"])
        force_id = row.get("request_id") if row.get("force_resync") is True else None
        sequencer = source["object"].get("sequencer", "")
        if not force_id and (not sequencer or int(sequencer, 16) < 0):
            raise ValueError("S3 notification requires a hexadecimal sequencer")
        events.append(StorageEvent(source["bucket"]["name"], key, name, sequencer, force_id))
    return events


@lru_cache
def clients() -> tuple[Any, Any, StateManager, OpenSearchStore]:
    region = os.environ["AWS_REGION"]
    session = boto3.Session(region_name=region)
    options = Config(connect_timeout=3, read_timeout=15, retries={"mode": "standard", "total_max_attempts": 2})
    state = StateManager(session.resource("dynamodb", config=options), os.environ["DYNAMODB_TABLE_NAME"], os.environ["OPERATIONS_TABLE_NAME"])
    vectors = OpenSearchStore(connect(session, os.environ["OPENSEARCH_ENDPOINT"], region), os.environ["OPENSEARCH_INDEX"])
    return session.client("s3", config=options), session.client("bedrock-runtime", config=options), state, vectors


def event_id(event: StorageEvent) -> str:
    identity = event.force_id or f"{event.name}:{int(event.sequencer, 16):x}"
    return hashlib.sha256(f"{event.bucket}\0{event.key}\0{identity}".encode()).hexdigest()


def download(s3: Any, event: StorageEvent, path: Path) -> bool:
    try:
        response = s3.get_object(Bucket=event.bucket, Key=event.key)
    except ClientError as exc:
        if exc.response["Error"]["Code"] in {"NoSuchKey", "NotFound", "404"}:
            return False
        raise
    with response["Body"] as body:
        if response["ContentLength"] > MAX_BYTES:
            raise ValueError("Document exceeds 20 MiB")
        with path.open("wb") as file:
            for block in body.iter_chunks(chunk_size=128 * 1024):
                file.write(block)
    return True


def process(event: StorageEvent, context: Any, message_id: str, attempts: int, replay_of: str | None) -> None:
    if event.bucket != os.environ["S3_BUCKET_NAME"] or not event.key.startswith(os.environ.get("S3_PREFIX", "")):
        raise ValueError("Event is outside the configured input bucket or prefix")
    suffix = Path(event.key).suffix.lower()
    if suffix not in SUPPORTED:
        return
    s3, bedrock, state, base_vectors = clients()
    identifier = event_id(event)
    if state.operation("receipts", identifier):
        return
    stages: list[str] = []

    def report(stage: str) -> None:
        stages.append(stage)
        try:
            state.report_progress(event.key, identifier, stages, attempts)
        except Exception:
            log.exception("Unable to persist ingestion stage")

    started = time.monotonic()
    # This lease outlives the current invocation, including hard Lambda timeouts.
    owner = state.acquire(event.key, context.get_remaining_time_in_millis() // 1000 + 45)
    try:
        old = state.get(event.key)
        if state.operation("receipts", identifier):
            return
        sequence = old.get("sequencer", "")
        if not event.force_id and sequence and int(event.sequencer, 16) <= int(sequence, 16):
            return
        report("received")
        config = state.config()
        vectors = OpenSearchStore(base_vectors.client, base_vectors.index, int(config["batch_size"]))
        now = utc_now()
        current = {key: value for key, value in old.items() if key not in {"lease_owner", "lease_until", "pending_chunk_ids"}}
        current.update(file_key=event.key, last_updated=now)
        if not event.force_id:
            current["sequencer"] = event.sequencer
        ids = list(dict.fromkeys(old.get("chunk_ids", []) + old.get("pending_chunk_ids", [])))
        result_hash = None
        generated = 0
        with tempfile.TemporaryDirectory(dir=tempfile.gettempdir()) as folder:
            path = Path(folder) / f"document{suffix}"
            report("download")
            exists = download(s3, event, path)
            if not exists:
                report("deleting")
                state.stage(event.key, owner, old.get("pending_chunk_ids", []))
                vectors.delete_by_source(event.key, ids)
                current = {
                    "file_key": event.key, "sequencer": current.get("sequencer", ""),
                    "last_updated": now, "status": "Deleted", "skip_count": old.get("skip_count", 0),
                }
                status, action = "Deleted", f"Deleted {len(ids)} tracked chunks"
            else:
                report("hash_check")
                result_hash = sha256_file(path)
                settings = {name: config[name] for name in ("chunk_size", "chunk_overlap", "semantic_boundaries", "embedding_model_id")}
                unchanged = old.get("content_hash") == result_hash and old.get("chunking") == settings
                if config["deduplicate"] and unchanged and "pending_chunk_ids" not in old and not event.force_id:
                    status, action = "Skipped", "Skipped - Hash Match (Deduplicated)"
                    current.update(status=status, skip_count=old.get("skip_count", 0) + 1)
                    log.info(json.dumps({"message": "No content change detected, skipping", "file_key": event.key}))
                else:
                    # Prepare before deleting, so parse/embedding errors leave the previous version intact.
                    report("parsing")
                    parts = split_text(extract_text(path), int(config["chunk_size"]), int(config["chunk_overlap"]), config["semantic_boundaries"])
                    chunks: list[Chunk] = []
                    embeddings = []
                    if parts:
                        report("embedding")
                    for index, part in enumerate(parts):
                        if context.get_remaining_time_in_millis() < 35000:
                            raise TimeoutError("Insufficient Lambda time to finish embedding")
                        chunk_id = hashlib.sha256(f"{identifier}:{result_hash}:{index}".encode()).hexdigest()
                        chunks.append({
                            "chunk_id": chunk_id, "text": part, "token_count": token_estimate(part),
                            "metadata": {"source_file_key": event.key, "chunk_index": index,
                                         "content_hash": result_hash, "last_updated": now},
                        })
                        embeddings.append(embed(bedrock, part, config["embedding_model_id"]))
                    report("indexing")
                    state.stage(event.key, owner, old.get("pending_chunk_ids", []))
                    vectors.delete_by_source(event.key, ids)
                    new_ids = [chunk["chunk_id"] for chunk in chunks]
                    state.stage(event.key, owner, new_ids)
                    vectors.upsert_chunks(chunks, embeddings)
                    previous = old.get("content_hash")
                    if previous and previous != result_hash:
                        current["previous_hash"] = previous
                    current.update(content_hash=result_hash, chunk_ids=new_ids, chunking=settings, status="Synced")
                    generated = len(new_ids)
                    status, action = "Completed", f"Deleted {len(ids)} tracked chunks, upserted {generated}"
        details = {
            "timestamp": utc_now(), "event_type": event.name.split(":")[0], "file_key": event.key,
            "sha256_hash": result_hash, "chunks_generated": generated, "action_taken": action, "status": status,
            "latency_ms": round((time.monotonic() - started) * 1000), "message_id": message_id,
            "attempts": attempts, "recovered": attempts > 1 or bool(replay_of), "deleted_chunks": len(ids) if status != "Skipped" else 0,
        }
        state.finish(current, owner, identifier, details)
        report(status.lower())
        if details["recovered"]:
            try:
                state.resolve_failure(replay_of or message_id, "Recovered")
            except Exception:
                log.exception("Unable to update recovery telemetry")
        log.info(json.dumps({"event": "ingestion_complete", **details}))
    except Exception:
        report("failed")
        raise
    finally:
        state.release(event.key, owner)


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, list[dict[str, str]]]:
    failures = []
    for message in event["Records"]:
        message_id = message["messageId"]
        attempts = int(message.get("attributes", {}).get("ApproximateReceiveCount", 1))
        current = None
        try:
            for current in parse_body(message["body"]):
                replay_of = message.get("messageAttributes", {}).get("replay_of", {}).get("stringValue")
                process(current, context, message_id, attempts, replay_of)
        except Exception as exc:
            failures.append({"itemIdentifier": message_id})
            log.exception(json.dumps({"event": "ingestion_failed", "message_id": message_id}))
            try:
                clients()[2].record_failure(message_id, {
                    "timestamp": utc_now(), "file_key": current.key if current else "",
                    "event_type": current.name.split(":")[0] if current else "Unknown",
                    "error_category": exc.response["Error"]["Code"] if isinstance(exc, ClientError) else type(exc).__name__,
                    "reason": str(exc)[:500],
                    "stack_trace": traceback.format_exc(limit=12)[-8000:], "attempts": attempts,
                })
            except Exception:
                log.exception("Unable to persist failure telemetry")
    return {"batchItemFailures": failures}
