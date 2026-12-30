"""Vector storage contract and OpenSearch Serverless NextGen adapter."""
from typing import Any, Protocol, TypedDict
from urllib.parse import urlsplit

from opensearchpy import AWSV4SignerAuth, OpenSearch, RequestsHttpConnection


class Chunk(TypedDict):
    chunk_id: str
    text: str
    token_count: int
    metadata: dict[str, Any]


class VectorStore(Protocol):
    def delete_by_source(self, file_key: str, chunk_ids: list[str] | None = None) -> None: ...
    def upsert_chunks(self, chunks: list[Chunk], embeddings: list[list[float]]) -> None: ...


def connect(session: Any, endpoint: str, region: str) -> OpenSearch:
    url = urlsplit(endpoint)
    if url.scheme != "https" or not url.hostname or url.username or url.password or url.path not in {"", "/"} or url.query or url.fragment:
        raise ValueError("Set OPENSEARCH_ENDPOINT to the HTTPS collection endpoint")
    credentials = session.get_credentials()
    if credentials is None:
        raise RuntimeError("AWS credential chain returned no credentials")
    return OpenSearch(
        hosts=[{"host": url.hostname, "port": 443}],
        http_auth=AWSV4SignerAuth(credentials, region, "aoss"),
        connection_class=RequestsHttpConnection, use_ssl=True, verify_certs=True,
        timeout=15, max_retries=1, retry_on_timeout=True,
    )


class OpenSearchStore:
    def __init__(self, client: OpenSearch, index: str, batch_size: int = 25) -> None:
        self.client = client
        self.index = index
        self.batch_size = batch_size

    @staticmethod
    def source_filter(file_key: str) -> dict[str, Any]:
        return {"term": {"metadata.source_file_key": file_key}}

    def _bulk(self, operations: list[dict[str, Any]], expected: int, deleting: bool = False) -> None:
        result = self.client.bulk(index=self.index, body=operations)
        items = result["items"]
        if len(items) != expected:
            raise RuntimeError("OpenSearch bulk acknowledgement count mismatch")
        for item in items:
            response = next(iter(item.values()))
            status = response["status"]
            if status >= 300 and not (deleting and status == 404 and response.get("result") == "not_found"):
                raise RuntimeError(f"OpenSearch bulk operation failed ({status})")

    def delete_by_source(self, file_key: str, chunk_ids: list[str] | None = None) -> None:
        ids = chunk_ids
        if ids is None:
            ids = [hit["_id"] for hit in self.chunks(file_key)]
        for start in range(0, len(ids), self.batch_size):
            batch = ids[start:start + self.batch_size]
            self._bulk([{"delete": {"_id": chunk_id}} for chunk_id in batch], len(batch), deleting=True)

    def upsert_chunks(self, chunks: list[Chunk], embeddings: list[list[float]]) -> None:
        if len(chunks) != len(embeddings):
            raise ValueError("Each chunk must have exactly one embedding")
        for start in range(0, len(chunks), self.batch_size):
            operations = []
            for chunk, vector in zip(chunks[start:start + self.batch_size], embeddings[start:start + self.batch_size], strict=True):
                operations.extend([{"index": {"_id": chunk["chunk_id"]}}, {**chunk, "vector": vector}])
            self._bulk(operations, len(operations) // 2)

    def chunks(self, file_key: str) -> list[dict[str, Any]]:
        result = self.client.search(index=self.index, body={
            "size": 1000, "_source": {"excludes": ["vector"]},
            "query": self.source_filter(file_key), "sort": [{"metadata.chunk_index": "asc"}],
        })
        return result["hits"]["hits"]

    def nearest(self, vector: list[float], file_key: str | None) -> list[dict[str, Any]]:
        spec: dict[str, Any] = {"vector": vector, "k": 30}
        if file_key:
            spec["filter"] = self.source_filter(file_key)
        result = self.client.search(index=self.index, body={
            "size": 30, "_source": {"excludes": ["vector"]}, "query": {"knn": {"vector": spec}},
        })
        return result["hits"]["hits"]

    def count(self) -> int:
        result = self.client.search(index=self.index, body={"size": 0, "track_total_hits": True})
        return int(result["hits"]["total"]["value"])
