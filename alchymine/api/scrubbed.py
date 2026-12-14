"""Bounded errors for public routes receiving personal data."""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute


class ScrubbedRoute(APIRoute):
    """No-store on every answer, and a 422 that names no input.

    FastAPI's default 422 repeats each refused value (and an unknown key is
    itself input), so it would echo an email address or whatever a caller
    stuffed in. One generic error, bounded, is all the client needs.
    """

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def scrubbed_handler(request: Request) -> Response:
            try:
                response = await handler(request)
            except RequestValidationError:
                response = JSONResponse(
                    {"detail": [{"loc": ["body"], "msg": "Invalid request", "type": "invalid"}]},
                    status_code=422,
                )
            except HTTPException as exc:
                response = JSONResponse(
                    {"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers
                )
            response.headers["Cache-Control"] = "no-store"
            return response

        return scrubbed_handler
