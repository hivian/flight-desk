"""Earnings of the S&P 500 members from the SEC (EDGAR): each quarter's diluted EPS and the day it was announced
(the 8-K of item 2.02 that follows the quarter's end), then the two post-earnings signals, kept by day for 60
trading days after each announcement:
- sue: the EPS against the same quarter a year before, over the spread of that change in the last eight quarters;
- ear: the stock's return against SPY from the close before the announcement to the close after.

The SEC asks every client to name a contact in its User-Agent: SEC_CONTACT="Name email" in the environment.
Usage: SEC_CONTACT="..." research/.venv/bin/python research/fetch_earnings.py
"""
import json
import os
import sqlite3
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

import numpy as np

from panel import DB, load

AGENT = f"flight-desk-research {os.environ['SEC_CONTACT']}"
PACE_S = 0.15  # between any two requests, all threads together: the SEC allows ten a second
WORKERS = 3
# The filings older than this are not read: the bars begin in 2016.
SINCE = "2015-01-01"
HOLD = 60
MAX_LAG = timedelta(days=75)


_pace = threading.Lock()
_last = [0.0]


def get(url: str) -> dict:
    request = urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept-Encoding": "identity"})
    with _pace:
        time.sleep(max(0.0, _last[0] + PACE_S - time.monotonic()))
        _last[0] = time.monotonic()
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def quarters(facts: dict) -> dict[str, float]:
    """Diluted EPS by quarter end; the fourth quarter as the year's less its first three."""
    units = facts.get("facts", {}).get("us-gaap", {}).get("EarningsPerShareDiluted", {}).get("units", {}).get("USD/shares", [])
    by_end: dict[str, float] = {}
    annual: dict[str, tuple[str, float]] = {}
    for f in units:
        if "start" not in f:
            continue
        days = (date.fromisoformat(f["end"]) - date.fromisoformat(f["start"])).days
        if 80 <= days <= 100:
            by_end[f["end"]] = f["val"]
        elif 350 <= days <= 380:
            annual[f["end"]] = (f["start"], f["val"])
    for end, (start, val) in annual.items():
        if end in by_end:
            continue
        inside = [v for e, v in by_end.items() if start < e < end]
        if len(inside) == 3:
            by_end[end] = val - sum(inside)
    return dict(sorted(by_end.items()))


def announcements(submissions: dict) -> list[str]:
    """The days of the 8-Ks reporting results (item 2.02), on the pages of filings since SINCE."""
    older = [f for f in submissions["filings"].get("files", []) if f["filingTo"] >= SINCE]
    pages = [submissions["filings"]["recent"]] + [get(f"https://data.sec.gov/submissions/{f['name']}") for f in older]
    out = []
    for p in pages:
        for form, day, items in zip(p["form"], p["filingDate"], p["items"]):
            if form.startswith("8-K") and "2.02" in items:
                out.append(day)
    return sorted(set(out))


def main() -> None:
    panel = load()
    db = sqlite3.connect(DB, timeout=300)
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS earnings_event (symbol TEXT NOT NULL, quarter_end TEXT NOT NULL, announced TEXT, eps REAL,
          PRIMARY KEY (symbol, quarter_end)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS earnings_fetched (symbol TEXT PRIMARY KEY, error TEXT);
        """
    )
    tickers = get("https://www.sec.gov/files/company_tickers.json")
    cik = {v["ticker"].replace("-", "."): int(v["cik_str"]) for v in tickers.values()}
    done = {s for (s,) in db.execute("SELECT symbol FROM earnings_fetched")}
    todo = [s for s in panel.symbols if s not in done]
    print(f"{len(todo)} stocks, {sum(s in cik for s in todo)} known to the SEC", flush=True)

    def fetch(symbol: str) -> tuple[list[tuple], str | None]:
        try:
            if symbol not in cik:
                raise LookupError("unknown to the SEC (old ticker, or a company that is gone)")
            padded = f"{cik[symbol]:010d}"
            eps = quarters(get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{padded}.json"))
            days = announcements(get(f"https://data.sec.gov/submissions/CIK{padded}.json"))
            rows = []
            for end, value in eps.items():
                after = [d for d in days if date.fromisoformat(end) < date.fromisoformat(d) <= date.fromisoformat(end) + MAX_LAG]
                rows.append((symbol, end, after[0] if after else None, value))
            return rows, None
        except Exception as failure:  # one stock's failure is kept and the others go on
            return [], str(failure)[:200]

    # The requests in a few threads, the writes here, one at a time.
    with ThreadPoolExecutor(WORKERS) as pool:
        for n, (symbol, (rows, error)) in enumerate(zip(todo, pool.map(fetch, todo)), 1):
            db.executemany("INSERT OR REPLACE INTO earnings_event VALUES (?, ?, ?, ?)", rows)
            db.execute("INSERT OR REPLACE INTO earnings_fetched VALUES (?, ?)", (symbol, error))
            db.commit()
            if n % 50 == 0 or n == len(todo):
                print(f"{n}/{len(todo)}", flush=True)
    signals(panel, db)


def signals(panel, db) -> None:
    """Each announcement's SUE and reaction, carried over the 60 trading days that follow it."""
    col = {d: j for j, d in enumerate(panel.days)}
    row = {s: i for i, s in enumerate(panel.symbols)}
    logc, logspy = np.log(panel.close), np.log(panel.spy)
    db.execute("DROP TABLE IF EXISTS earnings_signal")
    db.execute("CREATE TABLE earnings_signal (symbol TEXT NOT NULL, day TEXT NOT NULL, sue REAL, ear REAL, PRIMARY KEY (symbol, day)) WITHOUT ROWID")
    events: dict[str, list[tuple[str, str, float]]] = {}
    for symbol, end, announced, eps in db.execute("SELECT symbol, quarter_end, announced, eps FROM earnings_event ORDER BY symbol, quarter_end"):
        events.setdefault(symbol, []).append((end, announced, eps))
    out = []
    for symbol, quarters_ in events.items():
        if symbol not in row:
            continue
        i = row[symbol]
        values = [eps for _, _, eps in quarters_]
        changes = [values[k] - values[k - 4] if k >= 4 else None for k in range(len(values))]
        for k, (end, announced, eps) in enumerate(quarters_):
            if announced is None or changes[k] is None:
                continue
            spread = [c for c in changes[max(0, k - 8) : k] if c is not None]
            sue = changes[k] / np.std(spread) if len(spread) >= 4 and np.std(spread) > 0 else None
            # The first trading day on or after the announcement: an 8-K filed after the close moves the next day.
            j = next((col[d] for d in panel.days[np.searchsorted(panel.days, announced) :][:5]), None)
            if j is None or j < 1 or j + 1 >= len(panel.days):
                continue
            ear = (logc[i, j + 1] - logc[i, j - 1]) - (logspy[j + 1] - logspy[j - 1])
            ear = None if np.isnan(ear) else float(ear)
            # Known from the close after the reaction on, for HOLD days.
            for t in range(j + 1, min(j + 1 + HOLD, len(panel.days))):
                out.append((symbol, panel.days[t], sue, ear))
    db.executemany("INSERT OR REPLACE INTO earnings_signal VALUES (?, ?, ?, ?)", out)
    db.commit()
    print(f"signaux : {len(out)} lignes, {len(events)} valeurs")


if __name__ == "__main__":
    main()
