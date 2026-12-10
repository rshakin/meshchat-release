"""Text and error responses for the API description at /openapi.json."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI
from fastapi.openapi.utils import get_openapi

API_DESCRIPTION = (
    "MeshChat exposes the MeshCore companion radio as a local REST and WebSocket API. It is "
    "not related to other projects called MeshChat, such as Reticulum MeshChat.\n\n"
    "REST endpoints are mounted below `/api`. The live WebSocket stream is available at "
    "`/api/ws` for health, message, raw-packet, contact, and telemetry events.\n\n"
    "**Trusted network note:** MeshChat is designed for trusted local networks. Optional "
    "HTTP Basic auth can be enabled for the whole app, but operators should pair it with "
    "HTTPS when credentials cross the network."
)

API_TAGS_METADATA: list[dict[str, Any]] = [
    {"name": "sign-in", "description": "Optional sign-in password and signed-in devices."},
    {
        "name": "health",
        "description": "Connection state, build info, database size and radio stats.",
    },
    {
        "name": "radio",
        "description": "Radio configuration, connection lifecycle, discovery, trace, and advert commands.",
    },
    {
        "name": "contacts",
        "description": "Mesh contacts, analytics, read state, route overrides, and path discovery.",
    },
    {
        "name": "repeaters",
        "description": "Repeater login, telemetry, ACL, owner info, radio settings, and CLI commands.",
    },
    {
        "name": "channels",
        "description": "Channel creation, metadata, read state, flood scope, and path-hash overrides.",
    },
    {
        "name": "messages",
        "description": "Message history, direct sends and channel sends.",
    },
    {
        "name": "read-state",
        "description": "Server-side unread counters, mention flags, and mark-all-read operations.",
    },
    {
        "name": "settings",
        "description": "App settings, favorites, muted channels, block lists, and telemetry tracking.",
    },
    {
        "name": "push",
        "description": "Phone alerts (Web Push): switch one phone on or off, choose what alerts it, send a test.",
    },
    {
        "name": "statistics",
        "description": "Aggregated mesh, message, packet, channel, and contact statistics.",
    },
]

COMMON_ERROR_RESPONSES: dict[str, str] = {
    "400": "Bad request",
    "401": "Authentication required",
    "403": "Forbidden",
    "404": "Not found",
    "408": "Request timed out",
    "409": "Conflict",
    "422": "Validation or command error",
    "423": "Radio unavailable or locked",
    "500": "Server error",
}

ERROR_RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "detail": {
            "description": "Human-readable error detail or structured validation detail.",
            "oneOf": [
                {"type": "string"},
                {"type": "array", "items": {}},
                {"type": "object", "additionalProperties": True},
            ],
        }
    },
}


def _error_response(description: str) -> dict[str, Any]:
    return {
        "description": description,
        "content": {
            "application/json": {
                "schema": ERROR_RESPONSE_SCHEMA,
            }
        },
    }


def _add_common_error_responses(openapi_schema: dict[str, Any]) -> None:
    paths = openapi_schema.get("paths")
    if not isinstance(paths, dict):
        return

    for path_item in paths.values():
        if not isinstance(path_item, dict):
            continue
        for operation in path_item.values():
            if not isinstance(operation, dict):
                continue
            responses = operation.setdefault("responses", {})
            if not isinstance(responses, dict):
                continue
            for status_code, description in COMMON_ERROR_RESPONSES.items():
                responses.setdefault(status_code, _error_response(description))


def install_custom_openapi(app: FastAPI) -> None:
    """Add the error responses every request can give to the API description."""
    original_openapi = app.openapi

    def custom_openapi() -> dict[str, Any]:
        if app.openapi_schema:
            return app.openapi_schema

        openapi_schema = get_openapi(
            title=app.title,
            version=app.version,
            openapi_version=app.openapi_version,
            description=app.description,
            routes=app.routes,
            tags=app.openapi_tags,
            servers=app.servers,
        )
        _add_common_error_responses(openapi_schema)
        app.openapi_schema = openapi_schema
        return app.openapi_schema

    # Keep a reference for debuggability and for tests that may introspect it.
    app.state.default_openapi = original_openapi
    app.openapi = custom_openapi  # type: ignore[method-assign]
