"""Inspect and operate on individual SQS DLQ deliveries."""
import base64
import hashlib
import hmac
import json
import time

from fastapi import APIRouter, HTTPException

from app.config import settings
from app.schemas import Action, DlqMessage, Receipt
from app.services.aws_clients import aws
from lambda_handler import parse_body
from state_manager import utc_now

router = APIRouter(prefix="/dlq")
VISIBILITY = 90


def signature(payload: str) -> str:
    return hmac.new(settings().api_token.get_secret_value().encode(), payload.encode(), hashlib.sha256).hexdigest()


def receipt_token(message: dict) -> str:
    # The token contains an SQS receipt handle. Return it only to authenticated operators.
    fields = [message["MessageId"], message["ReceiptHandle"], int(time.time()) + VISIBILITY - 5]
    payload = base64.urlsafe_b64encode(json.dumps(fields).encode()).decode()
    return f"{payload}.{signature(payload)}"


def verify(message_id: str, token: str) -> str:
    try:
        payload, digest = token.split(".", 1)
        if not hmac.compare_digest(digest, signature(payload)):
            raise ValueError
        token_id, receipt, expires = json.loads(base64.urlsafe_b64decode(payload))
        if token_id != message_id or expires < time.time():
            raise ValueError
    except (ValueError, TypeError, UnicodeError) as exc:
        raise HTTPException(409, "DLQ receipt expired or invalid. Reload available messages.") from exc
    return receipt


@router.get("/messages", response_model=list[DlqMessage])
def messages() -> list[DlqMessage]:
    """Receive up to ten DLQ messages with a short operator lease."""
    clients, cfg = aws(), settings()
    response = clients.sqs.receive_message(
        QueueUrl=cfg.sqs_dlq_url, MaxNumberOfMessages=10, VisibilityTimeout=VISIBILITY, WaitTimeSeconds=1,
        MessageSystemAttributeNames=["All"],
    )
    results = []
    for raw in response.get("Messages", []):
        msg_id = raw["MessageId"]
        failure = clients.state.operation("failures", msg_id)
        # Store a short-lived server-side copy of the body under this specific receipt.
        token = receipt_token(raw)
        clients.state.ops.put_item(Item={
            "scope": "dlq_receipts", "id": hashlib.sha256(token.encode()).hexdigest(),
            "body": raw["Body"], "expires_at": int(time.time()) + VISIBILITY,
        })
        try:
            payload = json.loads(raw["Body"])
            events = parse_body(raw["Body"])
        except (ValueError, TypeError, KeyError, AttributeError):
            payload, events = raw["Body"], []
        attrs = raw.get("Attributes", {})
        results.append(DlqMessage(
            message_id=msg_id, file_key=failure.get("file_key") or (events[0].key if events else ""),
            event_type=failure.get("event_type") or (events[0].name.split(":")[0] if events else "Unknown"),
            error_category=failure.get("error_category", "Unknown"),
            reason=failure.get("reason", "No failure details were recorded by the worker."),
            retries=int(failure.get("attempts", attrs.get("ApproximateReceiveCount", "1"))),
            timestamp=failure.get("timestamp", utc_now()), stack_trace=failure.get("stack_trace", ""),
            payload=payload, attributes=attrs, receipt_token=token, status="In DLQ",
        ))
    return results


@router.get("/history")
def history() -> list[dict]:
    """Return recent failures and successfully retried or replayed events."""
    clients = aws()
    failures = [{key: value for key, value in row.items() if key in {
        "timestamp", "file_key", "event_type", "error_category", "reason", "attempts", "status",
    }} for row in clients.state.failures()]
    recovered = [{
        "timestamp": row["timestamp"], "file_key": row["file_key"], "event_type": row["event_type"],
        "error_category": "Retry", "reason": row["action_taken"], "attempts": int(row["attempts"]),
        "status": "Recovered",
    } for row in clients.state.events() if row.get("recovered")]
    return sorted(failures + recovered, key=lambda row: row["timestamp"], reverse=True)[:50]


def operate(message_id: str, request: Receipt, replay: bool) -> Action:
    cfg, clients = settings(), aws()
    receipt = verify(message_id, request.receipt_token)
    token_key = hashlib.sha256(request.receipt_token.encode()).hexdigest()
    stored = clients.state.operation("dlq_receipts", token_key)
    if not stored:
        raise HTTPException(409, "DLQ delivery is no longer available")
    if replay and not stored.get("replay_message_id"):
        result = clients.sqs.send_message(
            QueueUrl=cfg.sqs_queue_url, MessageBody=stored["body"],
            MessageAttributes={"replay_of": {"DataType": "String", "StringValue": message_id}},
        )
        clients.state.ops.update_item(
            Key={"scope": "dlq_receipts", "id": token_key},
            UpdateExpression="SET replay_message_id = :msg",
            ExpressionAttributeValues={":msg": result["MessageId"]},
        )
        stored["replay_message_id"] = result["MessageId"]
    clients.sqs.delete_message(QueueUrl=cfg.sqs_dlq_url, ReceiptHandle=receipt)
    clients.state.ops.delete_item(Key={"scope": "dlq_receipts", "id": token_key})
    clients.state.resolve_failure(message_id, "Requeued" if replay else "Purged")
    return Action(status="Replay queued" if replay else "Message purged", message_id=stored.get("replay_message_id"))


@router.post("/messages/{message_id}/replay", response_model=Action, status_code=202)
def replay(message_id: str, request: Receipt) -> Action:
    """Enqueue the original notification before acknowledging the DLQ delivery."""
    return operate(message_id, request, replay=True)


@router.delete("/messages/{message_id}", response_model=Action)
def purge(message_id: str, request: Receipt) -> Action:
    """Acknowledge only the selected DLQ receipt."""
    return operate(message_id, request, replay=False)
