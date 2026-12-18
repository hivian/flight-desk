"""Does an ingredient rank the S&P 500 members by their coming return, and does Timestral add to the plain ones?

Each ingredient alone: its rank correlation with the return to come (IC), and a long-short of its top tenth against
its bottom tenth, net of costs. Then a combination fitted on the past years only and judged on the next one, with
and without Timestral. Non-overlapping periods: every 5 days for the 5-day return, every 20 for the 20-day.

Usage: research/.venv/bin/python research/rank_test.py
"""
import sqlite3

import numpy as np

from panel import DB, load

FIRST = 260
COST = 0.0005  # one way, per unit of weight traded: commission and half the spread of a large US stock
TENTH = 0.1

panel = load()
C = panel.close
logc = np.log(C)
days = panel.days
db = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
row = {s: i for i, s in enumerate(panel.symbols)}
col = {d: j for j, d in enumerate(days)}


def table(name: str, columns: tuple[str, ...]) -> dict[str, np.ndarray]:
    """An ingredient kept by another script, by day: NaN where absent; empty when the table is not there yet."""
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name = ?", (name,)).fetchone():
        return {}
    out = {c: np.full(C.shape, np.nan) for c in columns}
    for symbol, day, *values in db.execute(f"SELECT symbol, day, {', '.join(columns)} FROM {name}"):
        if symbol in row and day in col:
            for c, v in zip(columns, values):
                out[c][row[symbol], col[day]] = np.nan if v is None else v
    return out


forecast = table("forecast", ("h5", "h20"))
events = table("earnings_signal", ("sue", "ear"))
mood = table("sentiment_signal", ("score",))


def ingredients(t: int) -> dict[str, np.ndarray]:
    with np.errstate(invalid="ignore", divide="ignore"):
        daily = np.diff(logc[:, t - 60 : t + 1], axis=1)
        out = {
            "momentum 12-1 mois": logc[:, t - 21] - logc[:, t - 252],
            "retournement 5 j": -(logc[:, t] - logc[:, t - 5]),
            "volatilité basse 60 j": -np.nanstd(daily, axis=1),
        }
    for key, name in (("h5", "Timestral 5 j"), ("h20", "Timestral 20 j")):
        if key in forecast:
            out[name] = forecast[key][:, t]
    for key, name in (("sue", "surprise BPA (SUE)"), ("ear", "réaction aux résultats")):
        if key in events:
            out[name] = events[key][:, t]
    if "score" in mood:
        out["sentiment des actualités"] = mood["score"][:, t]
    return out


def centred_ranks(values: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Ranks spread over -0.5..0.5 among the mask; 0, the middle, elsewhere."""
    out = np.zeros(len(values))
    idx = np.where(mask)[0]
    if len(idx) > 1:
        out[idx] = np.argsort(np.argsort(values[idx])) / (len(idx) - 1) - 0.5
    return out


def periods(h: int):
    """Each rebalancing day: the stocks ranked, their ingredients' ranks and their return to come."""
    for t in range(FIRST, len(days) - h, h):
        alive = panel.member[:, t] & ~np.isnan(C[:, t]) & ~np.isnan(C[:, t + h])
        if alive.sum() < 100:
            continue
        coming = np.exp(logc[:, t + h] - logc[:, t]) - 1
        raw = ingredients(t)
        yield t, alive, coming, {k: (centred_ranks(v, alive & ~np.isnan(v)), alive & ~np.isnan(v)) for k, v in raw.items()}


def spearman(score: np.ndarray, coming: np.ndarray, mask: np.ndarray) -> float:
    a, b = score[mask], coming[mask]
    return float(np.corrcoef(np.argsort(np.argsort(a)), np.argsort(np.argsort(b)))[0, 1])


class Book:
    """A long-short of the top tenth against the bottom tenth, rebalanced each period, with its costs."""

    def __init__(self) -> None:
        self.long: set[int] = set()
        self.short: set[int] = set()
        self.gross: list[float] = []
        self.net: list[float] = []
        self.ic: list[float] = []
        self.years: list[str] = []
        # Every stock weighted by its rank, a euro long and a euro short: what a weak, broad signal is traded as.
        self.weights: np.ndarray | None = None
        self.spread_gross: list[float] = []
        self.spread_net: list[float] = []

    def add(self, day: str, score: np.ndarray, coming: np.ndarray, mask: np.ndarray) -> None:
        idx = np.where(mask)[0]
        if len(idx) < 50:
            return
        order = idx[np.argsort(score[idx])]
        k = max(1, int(len(order) * TENTH))
        long, short = set(order[-k:]), set(order[:k])
        turnover = (len(long - self.long) + len(short - self.short)) / k if self.long else 2.0
        gross = coming[list(long)].mean() - coming[list(short)].mean()
        self.long, self.short = long, short
        self.gross.append(gross)
        self.net.append(gross - 2 * COST * turnover)
        self.ic.append(spearman(score, coming, mask))
        self.years.append(day[:4])
        w = np.zeros(len(score))
        w[idx] = centred_ranks(score, mask)[idx]
        w[w > 0] /= w[w > 0].sum()
        w[w < 0] /= -w[w < 0].sum()
        traded = np.abs(w - self.weights).sum() if self.weights is not None else 2.0
        self.weights = w
        gross_w = float(np.nansum(w * coming))
        self.spread_gross.append(gross_w)
        self.spread_net.append(gross_w - COST * traded)

    def line(self, name: str, h: int) -> str:
        ic = np.array(self.ic)
        t_ic = ic.mean() / ic.std(ddof=1) * np.sqrt(len(ic))
        per_year = 252 / h
        by_year = {y: np.mean([v for v, yy in zip(ic, self.years) if yy == y]) for y in sorted(set(self.years))}
        positive = sum(v > 0 for v in by_year.values())
        return (
            f"{name:<28} IC {ic.mean():+.3f} (t {t_ic:+4.1f}) | années IC > 0 : {positive}/{len(by_year)}"
            f" | dixièmes net {np.mean(self.net) * per_year * 100:+5.1f} %/an"
            f" | pondéré par rang brut {np.mean(self.spread_gross) * per_year * 100:+5.1f} %/an, net {np.mean(self.spread_net) * per_year * 100:+5.1f} %/an"
            f" (ratio {np.mean(self.spread_net) / np.std(self.spread_net) * np.sqrt(per_year):+.2f})"
            f"\n{'':<28} par année : " + " ".join(f"{y[2:]} {v:+.3f}" for y, v in by_year.items())
        )


for h in (5, 20):
    print(f"\n=== rendement à {h} jours ===")
    data = list(periods(h))
    if not data:
        print("pas assez de données")
        continue
    print(f"{len(data)} périodes, {days[data[0][0]]} -> {days[data[-1][0]]}, {np.mean([a.sum() for _, a, _, _ in data]):.0f} valeurs en moyenne")
    names = list(data[0][3])
    for name in names:
        book = Book()
        for t, alive, coming, ranks in data:
            score, mask = ranks[name]
            book.add(days[t], score, coming, mask)
        print(book.line(name, h))

    # Combinations fitted on the years before, judged on the year itself.
    plain = [n for n in names if not n.startswith("Timestral")]
    for label, chosen in (("combinaison classique", plain), ("classique + Timestral", names)):
        books = Book()
        years = sorted({days[t][:4] for t, *_ in data})
        weights_by_year = {}
        for year in years[2:]:
            past = [(ranks, alive, coming) for t, alive, coming, ranks in data if days[t][:4] < year]
            X = np.concatenate([np.stack([r[n][0][a] for n in chosen], axis=1) for r, a, _ in past])
            y = np.concatenate([centred_ranks(c, a)[a] for _, a, c in past])
            w = np.linalg.solve(X.T @ X + 1.0 * np.eye(len(chosen)), X.T @ y)
            weights_by_year[year] = w
            for t, alive, coming, ranks in data:
                if days[t][:4] == year:
                    score = sum(wi * ranks[n][0] for wi, n in zip(w, chosen))
                    books.add(days[t], score, coming, alive)
        print(books.line(f"{label} (hors échantillon)", h))
        last = weights_by_year[max(weights_by_year)]
        print("   poids appris : " + ", ".join(f"{n} {wi:+.3f}" for n, wi in zip(chosen, last)))
        by_year = {}
        for v, y in zip(books.ic, books.years):
            by_year.setdefault(y, []).append(v)
        print("   IC par année : " + ", ".join(f"{y} {np.mean(v):+.3f}" for y, v in sorted(by_year.items())))
