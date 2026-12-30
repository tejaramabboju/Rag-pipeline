"""Translate indexed records into typed dashboard responses."""
from typing import Any

from fastapi import HTTPException

from app.config import settings
from app.schemas import ChunkView, Event


def check_key(key: str) -> None:
    if not key.startswith(settings().s3_prefix) or len(key.encode()) > 1024 or not key:
        raise HTTPException(400, "Object key is outside the ingestion scope")


def event_view(row: dict[str, Any]) -> Event:
    return Event(**{
        name: int(row[name]) if name == "chunks_generated" else row.get(name)
        for name in Event.model_fields
    })


def chunk_view(hit: dict[str, Any]) -> ChunkView:
    source = hit["_source"]
    metadata = source["metadata"]
    score = hit.get("_score")
    return ChunkView(
        chunk_id=source["chunk_id"], chunk_index=int(metadata["chunk_index"]), text=source["text"],
        token_count=int(source["token_count"]), opensearch_doc_id=hit["_id"],
        source_file_key=metadata["source_file_key"], content_hash=metadata["content_hash"],
        last_updated=metadata["last_updated"], score=float(score) if score is not None else None,
    )


def is_current(hit: dict[str, Any], state: dict[str, Any]) -> bool:
    return (
        state.get("status") in {"Synced", "Skipped"}
        and "pending_chunk_ids" not in state
        and hit["_id"] in state.get("chunk_ids", [])
    )
