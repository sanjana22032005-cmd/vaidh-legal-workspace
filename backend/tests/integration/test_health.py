"""Integration tests for FastAPI health endpoint and standard headers."""

from __future__ import annotations

from httpx import AsyncClient


async def test_health_endpoint_ok_and_standard_headers(api_client: AsyncClient) -> None:
    response = await api_client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "x-request-id" in response.headers
