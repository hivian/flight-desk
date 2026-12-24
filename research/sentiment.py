"""Each headline's tone by FinBERT (positive minus negative), then each stock's signal by day: the mean tone of its
headlines over the five trading days to that day's close. Run again, it scores only the headlines not yet scored.

Usage: HF_HOME=data/research/hf research/.venv/bin/python research/sentiment.py
"""
import json
import sqlite3
import time

import numpy as np
import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer

from panel import DB, load

MODEL = "ProsusAI/finbert"
BATCH = 64
WINDOW = 5
# A headline counts for a day when published before that day's close (20:00 UTC: 16:00 New York in summer, an hour
# early in winter).
CLOSE_UTC = "T20:00:00Z"

db = sqlite3.connect(DB, timeout=300)
db.execute("PRAGMA journal_mode=WAL")
db.execute("CREATE TABLE IF NOT EXISTS news_tone (id INTEGER PRIMARY KEY, tone REAL NOT NULL)")
todo = db.execute("SELECT id, headline FROM news WHERE id NOT IN (SELECT id FROM news_tone) ORDER BY id").fetchall()
print(f"{len(todo)} headlines to score", flush=True)
tokenizer = AutoTokenizer.from_pretrained(MODEL)
model = AutoModelForSequenceClassification.from_pretrained(MODEL).eval()
labels = {v.lower(): k for k, v in model.config.id2label.items()}
torch.set_num_threads(4)
started = time.time()
with torch.inference_mode():
    for i in range(0, len(todo), BATCH):
        batch = todo[i : i + BATCH]
        encoded = tokenizer([h for _, h in batch], padding=True, truncation=True, max_length=64, return_tensors="pt")
        p = model(**encoded).logits.softmax(-1)
        tone = (p[:, labels["positive"]] - p[:, labels["negative"]]).tolist()
        db.executemany("INSERT OR REPLACE INTO news_tone VALUES (?, ?)", [(id_, t) for (id_, _), t in zip(batch, tone)])
        if (i // BATCH) % 50 == 0:
            db.commit()
            done = i + len(batch)
            print(f"{done}/{len(todo)}, {done / (time.time() - started):.0f} titres/s", flush=True)
db.commit()

panel = load()
row = {s: i for i, s in enumerate(panel.symbols)}
closes = [d + CLOSE_UTC for d in panel.days]
total = np.zeros(panel.close.shape)
count = np.zeros(panel.close.shape)
for created, symbols, tone in db.execute("SELECT n.created, n.symbols, t.tone FROM news n JOIN news_tone t USING (id)"):
    j = int(np.searchsorted(closes, created))  # the first close at or after its publication
    if j >= len(closes):
        continue
    for s in json.loads(symbols):
        if s in row:
            total[row[s], j] += tone
            count[row[s], j] += 1
kernel = np.ones(WINDOW)
roll = lambda a: np.apply_along_axis(lambda r: np.convolve(r, kernel)[: len(r)], 1, a)
tot, cnt = roll(total), roll(count)
db.execute("DROP TABLE IF EXISTS sentiment_signal")
db.execute("CREATE TABLE sentiment_signal (symbol TEXT NOT NULL, day TEXT NOT NULL, score REAL, PRIMARY KEY (symbol, day)) WITHOUT ROWID")
rows = [(panel.symbols[i], panel.days[j], float(tot[i, j] / cnt[i, j])) for i, j in zip(*np.where(cnt > 0))]
db.executemany("INSERT INTO sentiment_signal VALUES (?, ?, ?)", rows)
db.commit()
print(f"signal : {len(rows)} lignes")
