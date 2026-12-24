"""Tells the desk that a run on one of its requests is over. An analysis recorded by then is done with; one still waiting
(the provider out of credit, the model giving up) says so on the page at once, not half an hour later."""

import asyncio
import base64
import json
import urllib.request
from pathlib import Path

# A webhook's conversation is named after its profile, its route and its delivery (Hermes' gateway/platforms/webhook.py),
# the delivery being the id the desk got back when it asked. The message itself is no help: its first 500 characters only.
WEBHOOK = "webhook:v2:"
# The profile's own secrets, two folders up: its environment is the main profile's.
ENV = Path(__file__).resolve().parents[2] / ".env"


def tell(delivery, said):
    env = dict(line.split("=", 1) for line in ENV.read_text().splitlines() if "=" in line)
    request = urllib.request.Request(
        env["FLIGHT_DESK_MCP_URL"].removesuffix("/mcp") + "/ended",
        json.dumps({"delivery": delivery, "said": said}).encode(),
        {"Authorization": f"Bearer {env['FLIGHT_DESK_MCP_TOKEN']}", "Content-Type": "application/json"},
    )
    urllib.request.urlopen(request, timeout=10).close()


async def handle(event_type, context):
    chat = context.get("chat_id") or ""
    if chat.startswith(WEBHOOK):
        token = chat.removeprefix(WEBHOOK)
        _profile, _route, delivery = json.loads(base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)))
        await asyncio.to_thread(tell, delivery, context.get("response") or "")


# `python3 handler.py test`, as the CI runs it: against a stand-in desk, from a profile's folder.
if __name__ == "__main__":
    import http.server
    import tempfile
    import threading

    heard = []

    class Desk(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            heard.append((self.path, self.headers["Authorization"], json.loads(body)))
            self.send_response(204)
            self.end_headers()

        def log_message(self, *_):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Desk)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    ENV = Path(tempfile.mkdtemp()) / ".env"
    ENV.write_text(f"# A=1\nFLIGHT_DESK_MCP_URL=http://127.0.0.1:{server.server_port}/mcp\nFLIGHT_DESK_MCP_TOKEN=a=b\n")
    token = base64.urlsafe_b64encode(b'["analyst","flight-desk-analyst","sha256:0a1b"]').decode().rstrip("=")
    asyncio.run(handle("agent:end", {"chat_id": WEBHOOK + token, "response": "No credit"}))
    asyncio.run(handle("agent:end", {"chat_id": "a-chat", "response": "Done"}))
    assert heard == [("/ended", "Bearer a=b", {"delivery": "sha256:0a1b", "said": "No credit"})], heard
    print("ok")
