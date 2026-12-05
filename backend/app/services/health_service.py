"""Service layer for aggregating system health."""
import os

from app.config.settings import get_settings
from app.database.session import check_database_health
from app.mcp.client_manager import get_mcp_client_manager
from app.mcp.config import get_mcp_settings
from app.schemas.health import HealthResponse, ServiceHealth

settings = get_settings()


class HealthService:
    """Service to evaluate backend and database health."""

    @staticmethod
    async def get_system_health() -> HealthResponse:
        """Report primary database connectivity and non-sensitive MCP/build status."""
        db_healthy = await check_database_health()
        overall = "healthy" if db_healthy else "unhealthy"
        mcp_enabled = bool(get_mcp_settings().MCP_ENABLED)
        mcp_servers = {
            name: info.status
            for name, info in get_mcp_client_manager()._health.items()
        }
        git_sha = (os.environ.get("GIT_SHA") or "dev").strip()[:12]

        return HealthResponse(
            status=overall,
            version="1.0.0",
            git_sha=git_sha,
            environment=settings.APP_ENV,
            database=ServiceHealth(
                connected=db_healthy,
                status="healthy" if db_healthy else "unhealthy",
            ),
            mcp_enabled=mcp_enabled,
            mcp_servers=mcp_servers,
        )
