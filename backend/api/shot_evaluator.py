"""Serve the original evaluator's API and video from the ARCade origin."""

import re

import httpx
from starlette.requests import Request
from starlette.responses import JSONResponse, StreamingResponse
from starlette.types import ASGIApp, Receive, Scope, Send


JOB = re.compile(r"/api/jobs/[a-zA-Z0-9-]+")
SESSION = re.compile(r"/api/sessions/(?:[a-zA-Z0-9-]+)(?:/shots(?:/[0-9]+)?)?")
EXAMPLE_JOB = re.compile(r"/api/examples/example-[0-9]+/jobs")
MEDIA = re.compile(r"/media/[a-zA-Z0-9-]+/[^/]+")
REQUEST_HEADERS = {"content-length", "content-type", "range", "if-range"}
RESPONSE_HEADERS = {
    "accept-ranges", "cache-control", "content-length", "content-range",
    "content-type", "etag", "last-modified",
}


class ShotEvaluatorWorker:
    def __init__(self, app: ASGIApp, socket_path: str):
        self.app = app
        self.socket_path = socket_path

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not self.handles(scope["method"], scope["path"]):
            await self.app(scope, receive, send)
            return

        request = Request(scope, receive)
        headers = {key: value for key, value in request.headers.items() if key in REQUEST_HEADERS}
        target = httpx.URL(path=request.url.path, query=scope["query_string"])
        transport = httpx.AsyncHTTPTransport(uds=self.socket_path)
        async with httpx.AsyncClient(transport=transport, base_url="http://shot-evaluator", timeout=30) as client:
            outgoing = client.build_request(
                request.method, target, headers=headers,
                content=request.stream() if request.method in {"POST", "PATCH"} else None,
            )
            try:
                upstream = await client.send(outgoing, stream=True)
            except httpx.RequestError:
                response = JSONResponse({"detail": "The local shot analysis worker is unavailable"}, status_code=503)
                await response(scope, receive, send)
                return
            try:
                if request.method == "GET" and upstream.status_code == 404:
                    # Results previously created by ARCade's built-in server can still be opened.
                    await self.app(scope, receive, send)
                    return
                response = StreamingResponse(
                    upstream.aiter_raw(), status_code=upstream.status_code,
                    headers={key: value for key, value in upstream.headers.items() if key in RESPONSE_HEADERS},
                )
                await response(scope, receive, send)
            finally:
                await upstream.aclose()

    @staticmethod
    def handles(method: str, path: str) -> bool:
        if method == "GET":
            return path == "/api/examples" or bool(
                JOB.fullmatch(path) or SESSION.fullmatch(path) or MEDIA.fullmatch(path)
            )
        if method == "POST":
            return path == "/api/jobs" or bool(EXAMPLE_JOB.fullmatch(path)) or (
                path.endswith("/shots") and SESSION.fullmatch(path) is not None
            )
        if method == "PATCH":
            return "/shots/" in path and SESSION.fullmatch(path) is not None
        return method == "DELETE" and JOB.fullmatch(path) is not None
