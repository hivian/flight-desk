"""Monitor of the « Signal du jour » job (`monitor: signal-due.py` in jobs/signal-du-jour.md, copied into Hermes' scripts
folder by hermes/setup.sh). Hermes runs it at each tick and wakes the agent only when its output differs from the
output of the last tick that woke it.

The signal is due once IBKR answers (the desk's account connected, not the simulation) and no signal is recorded today:
it prints `due <day> <hour>` and keeps that line beside itself. In every other case (IBKR or the engine down, the signal
done) it prints the kept line again, which wakes nothing. The hour in the line retries a failed run once an hour, not
at every tick. It fails only when it is itself broken (no MCP variables, an answer of a shape it does not know): Hermes
alerts then.

Self-check: python3 signal-due.py test
"""

import json
import os
import sys
import time
import urllib.request
from pathlib import Path

STATE = Path(__file__).with_suffix(".state")
# The output before the first due line: Hermes' first tick wakes the agent whatever it reads, the job's prompt sends it
# back to silence.
WAITING = "waiting"


def output(ibkr_up: bool, signal_done: bool, hour: str, kept: str | None) -> str:
    return f"due {hour}" if ibkr_up and not signal_done else kept or WAITING


# A read-only tool of the desk's MCP server, as Hermes calls it: the server is stateless, one request is a whole call.
def call(tool: str, arguments: dict) -> object:
    request = urllib.request.Request(
        os.environ["FLIGHT_DESK_MCP_URL"],
        json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": arguments}}).encode(),
        {
            "Authorization": f"Bearer {os.environ['FLIGHT_DESK_MCP_TOKEN']}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(json.load(response)["result"]["content"][0]["text"])


def desk(today: str) -> tuple[bool, bool]:
    try:
        account = call("get_account", {})["account"]
        notes = call("list_coaching_notes", {"limit": 200})
    except (OSError, ValueError):  # the engine down or not answering
        return False, False
    # writtenAt comes as the desk's local time, "YYYY-MM-DD HH:MM".
    done = any(note["kind"] == "signal" and note["writtenAt"].startswith(today) for note in notes)
    return account["connected"] and not account.get("simulated", False), done


if sys.argv[1:] == ["test"]:
    assert output(True, False, "2026-12-21 08", None) == "due 2026-12-21 08"
    assert output(True, False, "2026-12-21 09", "due 2026-12-21 08") == "due 2026-12-21 09"
    assert output(True, True, "2026-12-21 09", "due 2026-12-21 08") == "due 2026-12-21 08"
    assert output(False, False, "2026-12-22 08", "due 2026-12-21 08") == "due 2026-12-21 08"
    assert output(False, False, "2026-12-21 08", None) == WAITING
    assert output(True, True, "2026-12-21 08", None) == WAITING
    print("ok")
    sys.exit()

hour = time.strftime("%Y-%m-%d %H")
kept = STATE.read_text() if STATE.exists() else None
line = output(*desk(hour[:10]), hour, kept)
if line != kept:
    STATE.write_text(line)
print(line)
