"""Standard API error envelope and FastAPI exception handlers."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.monitoring import capture_backend_exception

logger = logging.getLogger(__name__)


class AppError(Exception):
    """Domain/HTTP error rendered using the standard VAIDH error envelope."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details or {}
        self.headers = headers or {}


def _request_id(request: Request) -> str:
    return getattr(request.state, "request_id", "unknown")


def _error_response(
    request: Request,
    status_code: int,
    code: str,
    message: str,
    details: dict[str, Any] | None = None,
    extra_headers: dict[str, str] | None = None,
) -> JSONResponse:
    headers = {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": _request_id(request),
    }
    if extra_headers:
        headers.update(extra_headers)
    return JSONResponse(
        status_code=status_code,
        content={
            "error": {
                "code": code,
                "message": message,
                "request_id": _request_id(request),
                "details": details or {},
            }
        },
        headers=headers,
    )


def register_exception_handlers(app: FastAPI) -> None:
    """Attach standard error handlers matching VAIDH_API_CONTRACTS_FINAL.md."""

    @app.exception_handler(AppError)
    async def handle_app_error(request: Request, exc: AppError) -> JSONResponse:
        if exc.status_code >= 500:
            capture_backend_exception(
                exc,
                request_id=_request_id(request),
                tags={"error_code": exc.code},
            )
        return _error_response(
            request,
            exc.status_code,
            exc.code,
            exc.message,
            exc.details,
            extra_headers=exc.headers,
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code_map = {
            400: "bad_request",
            401: "unauthenticated",
            403: "permission_denied",
            404: "not_found",
            405: "bad_request",
            429: "rate_limited",
            503: "service_unavailable",
        }
        fallback = "internal_error" if exc.status_code >= 500 else "bad_request"
        code = code_map.get(exc.status_code, fallback)
        message = str(exc.detail) if exc.status_code < 500 else "An unexpected error occurred."
        if exc.status_code >= 500:
            capture_backend_exception(
                exc,
                request_id=_request_id(request),
                tags={"error_code": code},
            )
        return _error_response(request, exc.status_code, code, message)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return _error_response(
            request,
            422,
            "validation_error",
            "Request validation failed.",
            details={"errors": jsonable_encoder(exc.errors())},
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        rid = _request_id(request)
        logger.exception("Unhandled error request_id=%s", rid, exc_info=exc)
        capture_backend_exception(exc, request_id=rid)
        return _error_response(
            request,
            500,
            "internal_error",
            "An internal server error occurred.",
        )
