"""Offline regression tests for worker ordering and partial write recovery."""
import io
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from botocore.exceptions import ClientError

import lambda_handler as worker
from state_manager import DEFAULT_CONFIG


class MemoryState:
    def __init__(self):
        self.data = {}
        self.receipts = set()
        self.events = []
        self.stages = []

    def operation(self, scope, key):
        return {"id": key} if scope == "receipts" and key in self.receipts else {}

    def acquire(self, key, seconds):
        return "owner"

    def release(self, key, owner):
        pass

    def get(self, key):
        return dict(self.data.get(key, {}))

    def config(self):
        return dict(DEFAULT_CONFIG)

    def stage(self, key, owner, ids):
        self.data.setdefault(key, {})["pending_chunk_ids"] = ids

    def finish(self, item, owner, identifier, details):
        self.data[item["file_key"]] = item
        self.receipts.add(identifier)
        self.events.append(details)

    def report_progress(self, file_key, event_id, stages, attempt):
        self.stages.append(stages[-1])

    def record_failure(self, message_id, details):
        pass

    def resolve_failure(self, message_id, status):
        pass


class MemoryVectorClient:
    def __init__(self):
        self.rows = {}
        self.fail_upsert = False

    def bulk(self, index, body):
        items = []
        it = iter(body)
        for op in it:
            action, request = next(iter(op.items()))
            key = request["_id"]
            if action == "delete":
                existed = self.rows.pop(key, None) is not None
                items.append({"delete": {"status": 200 if existed else 404, "result": "deleted" if existed else "not_found"}})
            else:
                self.rows[key] = next(it)
                if self.fail_upsert:
                    self.fail_upsert = False
                    raise RuntimeError("Connection failed after a vector write")
                items.append({"index": {"status": 201}})
        return {"items": items}


class TestIngestion(unittest.TestCase):
    def setUp(self):
        self.state = MemoryState()
        self.store = MemoryVectorClient()
        self.contents = b"A security document"
        self.bedrock_calls = 0
        self.key = "documents/A + B.md"
        self.context = SimpleNamespace(get_remaining_time_in_millis=lambda: 300000)
        self.stack = [
            patch.dict(os.environ, {"S3_BUCKET_NAME": "sample", "S3_PREFIX": "documents/"}),
            patch.object(worker, "clients", return_value=(
                SimpleNamespace(get_object=self.s3_object), object(), self.state,
                SimpleNamespace(client=self.store, index="rag"),
            )),
            patch.object(worker, "embed", side_effect=self.embedding),
        ]
        for context in self.stack:
            context.start()
            self.addCleanup(context.stop)

    def s3_object(self, **kwargs):
        self.assertEqual(kwargs["Key"], self.key)
        if self.contents is None:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        payload = self.contents

        class Readable(io.BytesIO):
            def iter_chunks(self, chunk_size):
                yield self.read()

        return {"ContentLength": len(payload), "Body": Readable(payload)}

    def embedding(self, client, text, model):
        self.bedrock_calls += 1
        return [0.5] * 1024

    def row(self, sequence, kind="ObjectCreated:Put"):
        payload = {"Records": [{"eventSource": "aws:s3", "eventName": kind, "s3": {
            "bucket": {"name": "sample"},
            "object": {"key": "documents%2FA+%2B+B.md", "sequencer": sequence},
        }}]}
        return {"messageId": sequence, "body": json.dumps(payload)}

    def run_rows(self, *rows):
        return worker.lambda_handler({"Records": rows}, self.context)["batchItemFailures"]

    def test_ordering_hash_skip_and_current_object_removal(self):
        self.assertEqual(self.run_rows(self.row("A"), self.row("A"), self.row("000B")), [])
        self.assertEqual(self.bedrock_calls, 1)
        self.assertEqual(self.state.stages, [
            "received", "download", "hash_check", "parsing", "embedding", "indexing", "completed",
            "received", "download", "hash_check", "skipped",
        ])
        self.assertEqual([row["status"] for row in self.state.events], ["Completed", "Skipped"])
        self.contents = b"New content"
        self.assertEqual(self.run_rows(self.row("D", "ObjectRemoved:Delete")), [])
        self.assertEqual(len(self.store.rows), 1)
        self.contents = None
        self.assertEqual(self.run_rows(self.row("10", "ObjectRemoved:DeleteMarkerCreated"), self.row("F")), [])
        self.assertEqual(self.store.rows, {})
        self.assertNotIn("content_hash", self.state.get(self.key))
        self.assertEqual(self.state.get(self.key)["sequencer"], "10")

    def test_partial_write_retry_and_partial_batch_acknowledgement(self):
        self.assertEqual(self.run_rows(self.row("1")), [])
        old_id = next(iter(self.store.rows))
        self.contents = b"New version"
        self.store.fail_upsert = True
        test_event = {"messageId": "test", "body": '{"Event":"s3:TestEvent"}'}
        with self.assertLogs(worker.log, level="ERROR"):
            self.assertEqual(self.run_rows(self.row("2"), test_event), [{"itemIdentifier": "2"}])
        self.assertEqual(self.state.stages[-1], "failed")
        self.assertNotIn(old_id, self.store.rows)
        journal_id = self.state.get(self.key)["pending_chunk_ids"][0]
        self.assertEqual(self.run_rows(self.row("2")), [])
        self.assertEqual(list(self.store.rows), [journal_id])
        self.assertNotIn("pending_chunk_ids", self.state.get(self.key))
        self.assertEqual(self.state.get(self.key)["chunk_ids"], [journal_id])


if __name__ == "__main__":
    unittest.main()
