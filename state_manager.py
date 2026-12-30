"""DynamoDB state, ordered telemetry and operation receipts."""
import hashlib
import time
import uuid
from datetime import UTC, datetime
from typing import Any

from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError


def utc_now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds")


DEFAULT_CONFIG = {
    "chunk_size": 1000, "chunk_overlap": 200, "semantic_boundaries": True,
    "deduplicate": True, "embedding_model_id": "amazon.titan-embed-text-v2:0", "batch_size": 25,
}


class StateManager:
    def __init__(self, dynamodb: Any, table: str, operations_table: str) -> None:
        self.state = dynamodb.Table(table)
        self.ops = dynamodb.Table(operations_table)

    def get(self, key: str) -> dict[str, Any]:
        return self.state.get_item(Key={"file_key": key}, ConsistentRead=True).get("Item", {})

    def acquire(self, key: str, lease_seconds: int) -> str:
        owner = uuid.uuid4().hex
        now = int(time.time())
        self.state.update_item(
            Key={"file_key": key}, UpdateExpression="SET lease_owner = :owner, lease_until = :until",
            ConditionExpression="attribute_not_exists(lease_owner) OR lease_until < :now",
            ExpressionAttributeValues={":owner": owner, ":until": now + lease_seconds, ":now": now},
        )
        return owner

    def release(self, key: str, owner: str) -> None:
        try:
            self.state.update_item(
                Key={"file_key": key}, UpdateExpression="REMOVE lease_owner, lease_until",
                ConditionExpression="lease_owner = :owner", ExpressionAttributeValues={":owner": owner},
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise

    def stage(self, key: str, owner: str, ids: list[str]) -> None:
        self.state.update_item(
            Key={"file_key": key}, UpdateExpression="SET pending_chunk_ids = :ids",
            ConditionExpression="lease_owner = :owner",
            ExpressionAttributeValues={":owner": owner, ":ids": ids},
        )

    def finish(self, item: dict[str, Any], owner: str, event_id: str, event: dict[str, Any]) -> None:
        telemetry = {
            "scope": "events", "id": f'{event["timestamp"]}#{event_id}', **event,
            "expires_at": int(time.time()) + 30 * 86400,
        }
        receipt = {"scope": "receipts", "id": event_id, "expires_at": int(time.time()) + 15 * 86400}
        operations = [{
            "Put": {
                "TableName": self.state.name, "Item": item,
                "ConditionExpression": "lease_owner = :owner",
                "ExpressionAttributeValues": {":owner": owner},
            }
        }, {"Put": {"TableName": self.ops.name, "Item": telemetry}},
        {"Put": {
            "TableName": self.ops.name, "Item": receipt,
            "ConditionExpression": "attribute_not_exists(#id)", "ExpressionAttributeNames": {"#id": "id"},
        }}]
        self.state.meta.client.transact_write_items(TransactItems=operations)

    def report_progress(self, file_key: str, event_id: str, stages: list[str], attempt: int) -> None:
        timestamp = utc_now()
        stage = stages[-1]
        details = {
            "file_key": file_key, "event_id": event_id, "stage": stage, "stages": stages, "attempt": attempt,
            "timestamp": timestamp, "expires_at": int(time.time()) + 86400,
        }
        key = hashlib.sha256(file_key.encode()).hexdigest()
        self.ops.put_item(Item={"scope": "progress-file", "id": key, **details})
        self.ops.put_item(Item={"scope": "progress", "id": f"{timestamp}#{event_id}#{stage}", **details})

    def progress(self, file_key: str | None) -> dict[str, Any]:
        if file_key is not None:
            return self.operation("progress-file", hashlib.sha256(file_key.encode()).hexdigest())
        rows = self.ops.query(
            KeyConditionExpression=Key("scope").eq("progress"),
            ScanIndexForward=False, Limit=1, ConsistentRead=True,
        )["Items"]
        return rows[0] if rows else {}

    def operation(self, scope: str, key: str) -> dict[str, Any]:
        return self.ops.get_item(Key={"scope": scope, "id": key}, ConsistentRead=True).get("Item", {})

    def record_failure(self, message_id: str, details: dict[str, Any]) -> None:
        self.ops.put_item(Item={
            "scope": "failures", "id": message_id, "expires_at": int(time.time()) + 15 * 86400,
            "status": "Failed attempt", **details,
        })

    def resolve_failure(self, message_id: str, status: str) -> None:
        try:
            self.ops.update_item(
                Key={"scope": "failures", "id": message_id},
                UpdateExpression="SET #status = :status",
                ConditionExpression="attribute_exists(#id) AND #status <> :recovered",
                ExpressionAttributeNames={"#status": "status", "#id": "id"},
                ExpressionAttributeValues={":status": status, ":recovered": "Recovered"},
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise

    def failures(self) -> list[dict[str, Any]]:
        rows = []
        params = {"KeyConditionExpression": Key("scope").eq("failures")}
        while True:
            page = self.ops.query(**params)
            rows.extend(page["Items"])
            if "LastEvaluatedKey" not in page:
                return rows
            params["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def events(self, limit: int = 50) -> list[dict[str, Any]]:
        return self.ops.query(KeyConditionExpression=Key("scope").eq("events"), ScanIndexForward=False, Limit=limit)["Items"]

    def documents(self) -> list[dict[str, Any]]:
        items = []
        params: dict[str, Any] = {}
        while True:
            page = self.state.scan(**params)
            items.extend(page["Items"])
            if "LastEvaluatedKey" not in page:
                return items
            params["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def config(self) -> dict[str, Any]:
        row = self.operation("settings", "pipeline").get("config", {})
        return {name: int(row.get(name, default)) if type(default) is int else row.get(name, default)
                for name, default in DEFAULT_CONFIG.items()}

    def save_config(self, config: dict[str, Any]) -> None:
        self.ops.put_item(Item={"scope": "settings", "id": "pipeline", "config": config})
