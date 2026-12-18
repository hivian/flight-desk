"""Daily bars of every S&P 500 member since 2016, adjusted for splits and dividends, from Alpaca (SIP feed).

Reads the keys from the desk's .env; writes data/research.db. Run again: it fetches only the symbols missing.
"""
import csv
import json
import sqlite3
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / "data" / "research.db"
MEMBERS = ROOT / "data" / "research" / "sp500_ticker_start_end.csv"
START = "2016-01-01"
BATCH = 50
PACE_S = 0.35  # Alpaca's free plan: 200 requests a minute.


def env() -> dict[str, str]:
    pairs = (line.split("=", 1) for line in (ROOT / ".env").read_text().splitlines() if "=" in line and not line.startswith("#"))
    return {key.strip(): value.strip() for key, value in pairs}


def get(url: str, keys: dict[str, str]) -> dict:
    request = urllib.request.Request(url, headers={"APCA-API-KEY-ID": keys["ALPACA_API_KEY_ID"], "APCA-API-SECRET-KEY": keys["ALPACA_API_SECRET_KEY"]})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as failure:
            if failure.code != 429 or attempt == 4:
                raise
            time.sleep(60)
    raise RuntimeError("unreachable")


def main() -> None:
    keys = env()
    db = sqlite3.connect(DB, timeout=300)
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS bar (symbol TEXT NOT NULL, day TEXT NOT NULL, open REAL, high REAL, low REAL, close REAL, volume REAL,
          PRIMARY KEY (symbol, day)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS member (symbol TEXT PRIMARY KEY, start TEXT NOT NULL, end TEXT);
        CREATE TABLE IF NOT EXISTS fetched (symbol TEXT PRIMARY KEY, bars INTEGER NOT NULL);
        """
    )
    members = [r for r in csv.DictReader(MEMBERS.open()) if not r["end_date"] or r["end_date"] >= START]
    db.executemany("INSERT OR REPLACE INTO member VALUES (?, ?, ?)", [(r["ticker"], r["start_date"], r["end_date"] or None) for r in members])
    done = {row[0] for row in db.execute("SELECT symbol FROM fetched")}
    wanted = sorted(({r["ticker"] for r in members} | {"SPY"}) - done)
    print(f"{len(wanted)} valeurs à récupérer", flush=True)
    for i in range(0, len(wanted), BATCH):
        batch = wanted[i : i + BATCH]
        counts = dict.fromkeys(batch, 0)
        token = None
        while True:
            query = {"symbols": ",".join(batch), "timeframe": "1Day", "start": START, "adjustment": "all", "feed": "sip", "limit": 10000}
            if token:
                query["page_token"] = token
            page = get("https://data.alpaca.markets/v2/stocks/bars?" + urllib.parse.urlencode(query), keys)
            for symbol, bars in (page.get("bars") or {}).items():
                db.executemany(
                    "INSERT OR REPLACE INTO bar VALUES (?, ?, ?, ?, ?, ?, ?)",
                    [(symbol, b["t"][:10], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in bars],
                )
                counts[symbol] = counts.get(symbol, 0) + len(bars)
            token = page.get("next_page_token")
            time.sleep(PACE_S)
            if not token:
                break
        db.executemany("INSERT OR REPLACE INTO fetched VALUES (?, ?)", list(counts.items()))
        db.commit()
        print(f"{min(i + BATCH, len(wanted))}/{len(wanted)}, sans barre : {[s for s, n in counts.items() if n == 0]}", flush=True)
    total, symbols = db.execute("SELECT count(*), count(DISTINCT symbol) FROM bar").fetchone()
    print(f"fini : {total} barres, {symbols} valeurs")


if __name__ == "__main__":
    main()
