"""Dashboard contract."""
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class PipelineConfig(StrictModel):
    chunk_size: int = Field(ge=200, le=4000)
    chunk_overlap: int = Field(ge=0, le=1000)
    semantic_boundaries: bool
    deduplicate: bool
    embedding_model_id: Literal["amazon.titan-embed-text-v2:0"]
    batch_size: int = Field(ge=1, le=100)

    @model_validator(mode="after")
    def overlap_fits(self) -> "PipelineConfig":
        if self.chunk_overlap >= self.chunk_size:
            raise ValueError("Overlap must be smaller than chunk size")
        return self


class Metrics(StrictModel):
    documents: int
    vectors: int
    deduplicated_skips: int
    avg_latency_ms: float
    in_flight: int
    delayed: int
    dlq_visible: int
    recovered: int
    retry_success_rate: float | None
    bedrock_throttles: int
    corrupt_files: int
    last_sync: str | None


class Event(StrictModel):
    timestamp: str
    event_type: str
    file_key: str
    sha256_hash: str | None
    chunks_generated: int
    action_taken: str
    status: str


class Document(StrictModel):
    file_key: str
    status: Literal["Synced", "Skipped", "Deleted", "Pending"]
    chunk_count: int
    last_updated: str | None
    size: int


class Tree(StrictModel):
    documents: list[Document]
    storage_bytes: int


class ChunkView(StrictModel):
    chunk_id: str
    chunk_index: int
    text: str
    token_count: int
    opensearch_doc_id: str
    source_file_key: str
    content_hash: str
    last_updated: str
    score: float | None = None


class Inspector(StrictModel):
    current_hash: str | None
    previous_hash: str | None
    chunking: dict[str, Any]
    chunks: list[ChunkView]
    latest_event: Event | None = None


class PipelineProgress(StrictModel):
    event_id: str
    file_key: str
    stage: Literal["received", "download", "hash_check", "parsing", "embedding", "indexing",
                   "deleting", "completed", "skipped", "deleted", "failed"]
    stages: list[str]
    attempt: int
    timestamp: str


class UploadResult(StrictModel):
    file_key: str
    version_id: str | None


class Action(StrictModel):
    status: str
    message_id: str | None = None


class DlqMessage(StrictModel):
    message_id: str
    file_key: str
    event_type: str
    error_category: str
    reason: str
    retries: int
    timestamp: str
    stack_trace: str
    payload: Any
    attributes: dict[str, str]
    receipt_token: str
    status: str


class Receipt(StrictModel):
    receipt_token: str = Field(min_length=1, max_length=65536)


class Query(StrictModel):
    query: str = Field(min_length=1, max_length=4000)
    filter_file_key: str | None = Field(default=None, max_length=1024)


class QueryResult(StrictModel):
    answer: str
    chunks: list[ChunkView]
    stale_candidates_excluded: int
