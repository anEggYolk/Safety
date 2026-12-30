#!/usr/bin/env python3
"""Combine plate_upscale.py and plate_cnn.py readings into one ranked guess.

Both look at the same pixels, so their votes are averaged (in log space), not
multiplied as if they were independent witnesses.

  python3 guess.py out/reading.json out/cnn_reading.json
"""
import heapq, json, sys
import numpy as np
from plate_upscale import ALPH


def load(path):
    m = json.load(open(path))["marginals"]
    return np.array([[r.get(c, 0.) for c in ALPH] for r in m])


def ranked(p, n):
    """n most likely plates, treating positions as independent."""
    best = [(0., "")]
    for row in p:
        best = heapq.nlargest(n, ((lp + np.log(row[k]), s + ALPH[k]) for lp, s in best for k in np.where(row > 0)[0]))
    return [(s, float(np.exp(lp))) for lp, s in best]


def main():
    ps = [load(f) for f in sys.argv[1:]]
    if not ps or len({len(p) for p in ps}) != 1:
        sys.exit(__doc__)
    allowed = sum(ps) > 0
    p = np.exp(np.mean([np.log(q + 2e-3) for q in ps], 0)) * allowed
    p /= p.sum(1, keepdims=True)
    for i, row in enumerate(p):
        o = np.argsort(-row)[:5]
        each = " / ".join(ALPH[q[i].argmax()] for q in ps)
        print(f"{i + 1}: " + "  ".join(f"{ALPH[k]} {row[k]:.0%}" for k in o) + f"   (each reader's pick: {each})")
    print()
    for s, q in ranked(p, 10):
        print(f"{s}  {q:.1%}")


if __name__ == "__main__":
    main()
