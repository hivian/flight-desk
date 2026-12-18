"""The research panel: closes and volumes of the S&P 500 members by trading day, and who was a member when."""
import sqlite3
from dataclasses import dataclass
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / "data" / "research.db"


@dataclass
class Panel:
    days: list[str]  # the trading days, SPY's
    symbols: list[str]
    close: np.ndarray  # (symbols, days), NaN where no bar
    volume: np.ndarray
    member: np.ndarray  # (symbols, days), True while in the index
    spy: np.ndarray  # (days,)


def load() -> Panel:
    db = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    days = [d for (d,) in db.execute("SELECT day FROM bar WHERE symbol = 'SPY' ORDER BY day")]
    index = {d: i for i, d in enumerate(days)}
    symbols = [s for (s,) in db.execute("SELECT DISTINCT symbol FROM bar WHERE symbol != 'SPY' ORDER BY symbol")]
    row = {s: i for i, s in enumerate(symbols)}
    close = np.full((len(symbols), len(days)), np.nan)
    volume = np.full_like(close, np.nan)
    spy = np.full(len(days), np.nan)
    for symbol, day, c, v in db.execute("SELECT symbol, day, close, volume FROM bar"):
        j = index.get(day)
        if j is None:
            continue
        if symbol == "SPY":
            spy[j] = c
        else:
            close[row[symbol], j] = c
            volume[row[symbol], j] = v
    member = np.zeros_like(close, dtype=bool)
    for symbol, start, end in db.execute("SELECT symbol, start, end FROM member"):
        if symbol in row:
            member[row[symbol]] = [(start <= d) and (end is None or d <= end) for d in days]
    return Panel(days, symbols, close, volume, member, spy)
