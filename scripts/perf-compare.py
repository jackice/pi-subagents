#!/usr/bin/env python3
"""Randomly interleave A/B/D single samples for P0-08."""
import json
import os
import random
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HARNESS = ROOT / "perf-baseline.py"
MODES = ["A", "B", "D"]


def main() -> None:
    pairs = int(sys.argv[1]) if len(sys.argv) > 1 else 20
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 20261129
    random.seed(seed)
    rows = []
    for index in range(pairs):
        order = MODES[:]
        random.shuffle(order)
        for mode in order:
            out = subprocess.check_output(
                [sys.executable, str(HARNESS), "--mode", mode, "--samples", "1"],
                env=os.environ,
                text=True,
            )
            data = json.loads(out)
            sample = data["samples"][0]
            rows.append({
                "pair": index,
                "order": order,
                "mode": mode,
                "ready_ms": sample["ready_ms"],
                "rss_median_kib": sample["rss_median_kib"],
                "exit_status": sample["exit_status"],
            })
    print(json.dumps({"seed": seed, "pairs": pairs, "rows": rows}, indent=2))


if __name__ == "__main__":
    main()
