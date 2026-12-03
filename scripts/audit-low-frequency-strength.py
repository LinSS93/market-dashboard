"""C5. Inspect one pre-specified daily-price filter on historical index memberships."""
import hashlib
import json
import sqlite3
import tempfile
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]


def spy_bars():
    cache = Path(tempfile.gettempdir()) / "market-dashboard-macro-audit-20261120"
    for host in ("query1", "query2"):
        url = f"https://{host}.finance.yahoo.com/v8/finance/chart/SPY?period1=946684800&period2=1767225600&interval=1d"
        path = cache / hashlib.sha256(url.encode()).hexdigest()
        if path.exists():
            chart = json.loads(path.read_bytes())["chart"]["result"][0]
            quotes = chart["indicators"]["quote"][0]
            return pd.DataFrame({"date": [datetime.fromtimestamp(t, ZoneInfo("America/New_York")).date().isoformat() for t in chart["timestamp"]],
                                 "open": quotes["open"], "close": quotes["close"]}).set_index("date").dropna()
    raise FileNotFoundError("SPY historical quote cache from validate-low-frequency-indicators.py")


def audit(market, file):
    with sqlite3.connect(f"file:{(ROOT / 'data' / file).as_posix()}?mode=ro", uri=True) as db:
        bars = pd.read_sql("SELECT symbol,date,open,close FROM pit_strategy_bars WHERE run_id=1", db)
        members = pd.read_sql("SELECT asof_date,symbol FROM pit_strategy_members WHERE run_id=1", db)
    bench = spy_bars() if market == "US" else bars[bars.symbol.eq("02800")].set_index("date")
    close = bars.pivot(index="date", columns="symbol", values="close")
    op = bars.pivot(index="date", columns="symbol", values="open")
    months = []
    dates = list(bench.index)
    member_dates = sorted(set(members.asof_date))
    for i, signal in enumerate(dates[:-1]):
        if i < 20 or signal[:7] == dates[i+1][:7] or not (close.index[0] <= signal < close.index[-1]):
            continue
        asofs = [a for a in member_dates if a <= signal]
        if not asofs:
            continue
        entry = dates[i+1]
        exits = [d for d in dates[i+1:] if d[:7] == entry[:7]]
        end = exits[-1]
        if not (end < dates[-1] and end <= close.index[-1] and dates[i-20] in close.index and
                signal in close.index and entry in op.index and end in close.index):
            continue
        pool = members[members.asof_date.eq(asofs[-1])].symbol.unique()
        momentum = close.loc[signal].reindex(pool) / close.loc[dates[i-20]].reindex(pool)
        qualified = momentum > bench.loc[signal,"close"] / bench.loc[dates[i-20],"close"]
        returns = (close.loc[end].reindex(pool) / op.loc[entry].reindex(pool) - 1) * 100
        eligible = momentum.notna()
        selected = returns[qualified].dropna()
        matched = returns[eligible].dropna()
        if selected.empty or matched.empty:
            continue
        months.append(dict(signal=signal, entry=entry, end=end, membership=asofs[-1], pool=len(pool),
                           known=int(eligible.sum()), qualified=int(qualified.sum()), outcomes=len(selected),
                           peerOutcomes=len(matched), selected=float(selected.mean()), peers=float(matched.mean()),
                           market=float(100*(bench.loc[end,"close"]/bench.loc[entry,"open"]-1))))
    return months


if __name__ == "__main__":
    samples = {"US":audit("US","pit_strategy_research_us_pre2021_v2.db"),
               "HK":audit("HK","pit_strategy_research_hk_flagship_v3.db")}
    output = ROOT / "docs/evidence/low-frequency-strength-2026-11-23.json"
    output.write_text(json.dumps(samples, indent=2, allow_nan=False)+"\n",encoding="utf8")
    for market, rows in samples.items():
        r = pd.DataFrame(rows)
        print(market, len(r), r.entry.min(), r.end.max(),
              "selected minus peers / market (pp)", (r.selected-r.peers).mean(), (r.selected-r.market).mean(),
              "missing endpoints", (r.qualified-r.outcomes).sum(), "/",r.qualified.sum(),
              "months outperforming pool",(r.selected>r.peers).sum())
