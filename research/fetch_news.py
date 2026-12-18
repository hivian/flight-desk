"""Alpaca's headlines since its history begins (May 2026) that name an S&P 500 member, kept in data/research.db.
Run again, it goes on from the last one kept.
"""
import json
import sqlite3
import time
import urllib.parse

from fetch_bars import PACE_S, env, get
from panel import DB

START = "2026-05-01T00:00:00Z"


def main() -> None:
    keys = env()
    db = sqlite3.connect(DB, timeout=300)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("CREATE TABLE IF NOT EXISTS news (id INTEGER PRIMARY KEY, created TEXT NOT NULL, headline TEXT NOT NULL, summary TEXT, symbols TEXT NOT NULL)")
    members = {s for (s,) in db.execute("SELECT symbol FROM member")}
    start = db.execute("SELECT max(created) FROM news").fetchone()[0] or START
    token, kept, pages = None, 0, 0
    while True:
        query = {"start": start, "limit": 50, "sort": "asc"}
        if token:
            query["page_token"] = token
        page = get("https://data.alpaca.markets/v1beta1/news?" + urllib.parse.urlencode(query), keys)
        rows = [
            (n["id"], n["created_at"], n["headline"], n.get("summary") or None, json.dumps(sorted(set(n["symbols"]) & members)))
            for n in page.get("news", [])
            if set(n["symbols"]) & members
        ]
        db.executemany("INSERT OR IGNORE INTO news VALUES (?, ?, ?, ?, ?)", rows)
        kept += len(rows)
        pages += 1
        if pages % 50 == 0:
            db.commit()
            print(f"{pages} pages, {kept} titres gardés, jusqu'au {page['news'][-1]['created_at'][:10]}", flush=True)
        token = page.get("next_page_token")
        time.sleep(PACE_S)
        if not token:
            break
    db.commit()
    print(f"fini : {kept} titres gardés en {pages} pages")


if __name__ == "__main__":
    main()
