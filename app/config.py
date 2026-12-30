"""Control-plane environment settings."""
from functools import lru_cache

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    aws_region: str = "us-east-1"
    s3_bucket_name: str
    s3_prefix: str = ""
    sqs_queue_url: str
    sqs_dlq_url: str
    dynamodb_table_name: str
    operations_table_name: str
    opensearch_endpoint: str
    opensearch_index: str = "rag-chunks"
    bedrock_chat_model_id: str
    dashboard_origin: str = "http://localhost:5173"
    api_token: SecretStr = Field(min_length=32)
    collection_name: str = "rag-vectors"


@lru_cache
def settings() -> Settings:
    return Settings()
