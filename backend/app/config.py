"""Application configuration loaded from environment variables."""

from __future__ import annotations

import base64
from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_ROOT_DIR = Path(__file__).resolve().parents[2]
_ENV_FILE = _ROOT_DIR / ".env"


class Settings(BaseSettings):
    """Typed runtime settings for the VAIDH modular monolith."""

    model_config = SettingsConfigDict(
        env_file=str(_ENV_FILE) if _ENV_FILE.exists() else None,
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "VAIDH Workspace API"
    app_env: str = "development"
    api_v1_prefix: str = "/api/v1"
    cors_origins: str = "http://localhost:3000"

    database_url: str = Field(
        default="postgresql+asyncpg://vaidh:vaidh_local_dev_password@127.0.0.1:5432/vaidh"
    )
    db_echo: bool = False
    db_pool_size: int = 10
    db_max_overflow: int = 10

    session_secret: str = Field(default="dev-only-change-me-session-secret")
    master_key_b64: str = Field(default="")
    kek_id: str = "local-kek-v1"
    session_cookie_name: str = "vaidh_session"
    session_idle_minutes: int = 60
    session_absolute_hours: int = 24
    cookie_secure: bool = False

    sample_data_dir: str = "../Workspace_Assignment/sample_data"
    demo_mode: bool = True
    seed_default_password: str = "VaidhLocal!2027"

    @field_validator("database_url")
    @classmethod
    def validate_async_pg_url(cls, value: str) -> str:
        if not value.startswith("postgresql+asyncpg://"):
            raise ValueError("DATABASE_URL must use the postgresql+asyncpg:// driver")
        return value

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def is_development(self) -> bool:
        return self.app_env.lower() in {"development", "dev", "local", "test"}

    @property
    def resolved_sample_data_dir(self) -> Path:
        candidate = Path(self.sample_data_dir)
        if candidate.is_absolute():
            return candidate
        backend_dir = Path(__file__).resolve().parents[1]
        return (backend_dir / candidate).resolve()

    def get_master_key_bytes(self) -> bytes:
        """Decode and validate the 32-byte AES-256 master key."""
        if not self.master_key_b64:
            raise ValueError("MASTER_KEY_B64 is not configured")
        key = base64.b64decode(self.master_key_b64)
        if len(key) != 32:
            raise ValueError("MASTER_KEY_B64 must decode to exactly 32 bytes")
        return key


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()
