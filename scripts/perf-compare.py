#!/usr/bin/env python3
"""Randomly interleave A/B/D samples for P0-08 (editor-ready + 10s idle)."""
import json
import os
import random
import statistics
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HARNESS = ROOT / "perf-baseline.py"
MODES = ["A", "B", "D"]


def p95(values):
    ordered = sorted(values)
    rank = max(1, -(-len(ordered) * 95 // 100))
    return ordered[min(len(ordered) - 1, rank - 1)]


def main() -> None:
    pairs = int(sys.argv[1]) if len(sys.argv) > 1 else 30
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 20261130
    random.seed(seed)
    rows = []
    metadata = None
    for index in range(pairs):
        order = MODES[:]
        random.shuffle(order)
        for mode in order:
            out = subprocess.check_output(
                [sys.executable, str(HARNESS), "--mode", mode, "--samples", "1", "--idle-seconds", "10", "--rss-samples", "5"],
                env=os.environ,
                text=True,
            )
            data = json.loads(out)
            metadata = metadata or {key: data[key] for key in ("pi", "version", "node", "source_agent_dir")}
            sample = data["samples"][0]
            rows.append({
                "pair": index,
                "order": order,
                "mode": mode,
                **sample,
                "extension": data["extension"],
            })
    by_mode = {mode: [row for row in rows if row["mode"] == mode and row["ready_ms"] is not None and row["rss_median_kib"] is not None] for mode in MODES}
    summary = {}
    for mode, items in by_mode.items():
        ready = [item["ready_ms"] for item in items]
        rss = [item["rss_median_kib"] for item in items]
        summary[mode] = {
            "n": len(items),
            "readyMedian": statistics.median(ready) if ready else None,
            "readyP95": p95(ready) if ready else None,
            "rssMedian": statistics.median(rss) if rss else None,
            "rssP95": p95(rss) if rss else None,
        }
    paired = {}
    for left, right in (("B", "A"), ("B", "D"), ("A", "D")):
        ready = []
        rss = []
        for pair in range(pairs):
            a = next((row for row in rows if row["pair"] == pair and row["mode"] == left and row["ready_ms"] is not None and row["rss_median_kib"] is not None), None)
            b = next((row for row in rows if row["pair"] == pair and row["mode"] == right and row["ready_ms"] is not None and row["rss_median_kib"] is not None), None)
            if a is not None and b is not None:
                ready.append(a["ready_ms"] - b["ready_ms"])
                rss.append(a["rss_median_kib"] - b["rss_median_kib"])
        paired[f"{left}-{right}"] = {
            "n": len(ready),
            "readyMedian": statistics.median(ready) if ready else None,
            "readyP95": p95(ready) if ready else None,
            "rssMedian": statistics.median(rss) if rss else None,
            "rssP95": p95(rss) if rss else None,
            "readyRange": [min(ready), max(ready)] if ready else None,
            "rssRange": [min(rss), max(rss)] if rss else None,
        }
    print(json.dumps({
        "seed": seed,
        "pairs": pairs,
        "metadata": metadata,
        "summary": summary,
        "paired": paired,
        "failures": [row for row in rows if row["ready_ms"] is None or row["rss_median_kib"] is None or row["exit_status"] != 0],
        "rows": rows,
    }, indent=2))


if __name__ == "__main__":
    main()
