"""Authenticated control-plane HTTP API."""
import hmac
import logging

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from opensearchpy import OpenSearchException

from app.config import settings
from app.routers import dlq, documents, overview, sandbox

log = logging.getLogger(__name__)
bearer = HTTPBearer(auto_error=False)


def authenticate(credentials: HTTPAuthorizationCredentials | None = Depends(bearer)) -> None:
    if credentials is None or not hmac.compare_digest(
        credentials.credentials.encode(), settings().api_token.get_secret_value().encode(),
    ):
        raise HTTPException(401, "A valid dashboard access token is required", headers={"WWW-Authenticate": "Bearer"})


def create_app() -> FastAPI:
    app = FastAPI(title="RAG Sync Control Plane", docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(
        CORSMiddleware, allow_origins=[settings().dashboard_origin], allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["Authorization", "Content-Type"], expose_headers=["Content-Disposition"],
    )

    @app.middleware("http")
    async def no_cache(request: Request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.exception_handler(ClientError)
    async def aws_error(request: Request, exc: ClientError) -> JSONResponse:
        code = exc.response["Error"]["Code"]
        log.warning("AWS operation failed", extra={"operation": exc.operation_name, "aws_error_code": code})
        if code in {"NoSuchKey", "404", "NotFound"}:
            return JSONResponse({"detail": "Source object was not found"}, status_code=404)
        if code in {"ReceiptHandleIsInvalid", "InvalidParameterValue"} and request.url.path.startswith("/api/v1/dlq"):
            return JSONResponse({"detail": "DLQ receipt expired. Reload available messages."}, status_code=409)
        return JSONResponse({"detail": "An AWS dependency could not complete the request"}, status_code=502)

    @app.exception_handler(BotoCoreError)
    @app.exception_handler(OpenSearchException)
    async def dependency_error(request: Request, exc: Exception) -> JSONResponse:
        log.warning("Dependency request failed", extra={"error_type": type(exc).__name__})
        return JSONResponse({"detail": "An AWS dependency is unavailable"}, status_code=502)

    for router in (overview.router, documents.router, dlq.router, sandbox.router):
        app.include_router(router, prefix="/api/v1", dependencies=[Depends(authenticate)])
    return app
