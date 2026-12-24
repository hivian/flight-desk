"""Timestral's forecast for every member, every fifth trading day: the median log return at 5 and 20 days and the
10-90 width at 20 days, from the closes up to that day only. Kept in data/research.db; run again, it goes on.

Usage: research/.venv/bin/python research/timestral_forecasts.py [model] [context]
"""
import sqlite3
import sys
import time

import numpy as np
from timestral import TimestralForecaster

from panel import DB, load

MODEL = sys.argv[1] if len(sys.argv) > 1 else "mistralai/Timestral-28M"
CONTEXT = int(sys.argv[2]) if len(sys.argv) > 2 else 256
STEP = 5
FIRST = 260  # a year of bars behind the first origin, as the other ingredients need
BATCH = 128

panel = load()
db = sqlite3.connect(DB, timeout=300)
db.execute("PRAGMA journal_mode=WAL")
db.execute(
    "CREATE TABLE IF NOT EXISTS forecast (symbol TEXT NOT NULL, day TEXT NOT NULL, h5 REAL, h20 REAL, width20 REAL, PRIMARY KEY (symbol, day)) WITHOUT ROWID"
)
done = {d for (d,) in db.execute("SELECT DISTINCT day FROM forecast")}
forecaster = TimestralForecaster.from_pretrained(MODEL)
origins = [t for t in range(FIRST, len(panel.days), STEP) if panel.days[t] not in done]
print(f"{len(origins)} origins to forecast", flush=True)
started = time.time()
for n, t in enumerate(origins, 1):
    # The members that day with a bar that day: a stock outside the index then is not ranked then.
    rows = np.where(panel.member[:, t] & ~np.isnan(panel.close[:, t]))[0]
    context = panel.close[rows, max(0, t + 1 - CONTEXT) : t + 1]
    out = []
    for i in range(0, len(rows), BATCH):
        f = forecaster.forecast(context[i : i + BATCH, None, :], prediction_length=20)
        q = np.asarray(f.quantiles)[:, 0]
        levels = np.array(f.quantile_levels)
        mid, lo, hi = (int(np.argmin(abs(levels - p))) for p in (0.5, 0.1, 0.9))
        last = context[i : i + BATCH, -1][:, None]
        ret = np.log(np.maximum(q, 1e-9) / last[:, :, None])
        out.extend(zip(ret[:, 4, mid], ret[:, 19, mid], ret[:, 19, hi] - ret[:, 19, lo]))
    db.executemany(
        "INSERT OR REPLACE INTO forecast VALUES (?, ?, ?, ?, ?)",
        [(panel.symbols[r], panel.days[t], float(a), float(b), float(c)) for r, (a, b, c) in zip(rows, out)],
    )
    db.commit()
    if n % 20 == 0 or n == len(origins):
        print(f"{n}/{len(origins)} ({panel.days[t]}), {(time.time() - started) / n:.1f} s par origine", flush=True)
