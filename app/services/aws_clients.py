"""Shared AWS clients using the standard AWS credential chain."""
from functools import lru_cache
from types import SimpleNamespace

import boto3
from botocore.config import Config

from app.config import settings
from state_manager import StateManager
from vector_store import OpenSearchStore, connect


@lru_cache
def aws() -> SimpleNamespace:
    cfg = settings()
    session = boto3.Session(region_name=cfg.aws_region)
    options = Config(connect_timeout=3, read_timeout=40, retries={"mode": "standard", "total_max_attempts": 3})
    return SimpleNamespace(
        s3=session.client("s3", config=options), sqs=session.client("sqs", config=options),
        bedrock=session.client("bedrock-runtime", config=options),
        state=StateManager(session.resource("dynamodb", config=options), cfg.dynamodb_table_name, cfg.operations_table_name),
        vectors=OpenSearchStore(connect(session, cfg.opensearch_endpoint, cfg.aws_region), cfg.opensearch_index),
    )
