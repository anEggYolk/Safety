"""Plays random games in the original DouZero and records what it saw.

    pip install douzero numpy
    python test/make_fixtures.py 12 > test/fixtures.json
"""
import json
import random
import sys
import zlib

import numpy as np
from douzero.env.env import Env


def main(games):
    random.seed(1)
    np.random.seed(1)
    out = []
    for _ in range(games):
        env = Env("wp")
        env.reset()
        info = env.infoset
        hands = {k: sorted(map(int, v)) for k, v in info.all_handcards.items()}
        turns, done = [], False
        while not done:
            info = env.infoset
            moves = sorted({tuple(map(int, m)) for m in info.legal_actions})
            info.legal_actions = [list(m) for m in moves]
            from douzero.env.env import get_obs
            obs = get_obs(info)
            # Lead with short plays often enough that games run long.
            pool = [m for m in moves if m] or moves
            if () in moves and random.random() < 0.35:
                move = ()
            elif random.random() < 0.6:
                move = min(random.sample(pool, min(4, len(pool))), key=len)
            else:
                move = random.choice(pool)
            turns.append({
                "seat": info.player_position,
                "moves": len(moves),
                "movesCrc": zlib.crc32(json.dumps(moves, separators=(",", ":")).encode()),
                "xCrc": zlib.crc32(obs["x_batch"].astype("<f4").tobytes()),
                "zCrc": zlib.crc32(obs["z_batch"].astype("<f4").tobytes()),
                "played": list(move),
            })
            _, _, done, _ = env.step(list(move))
        out.append({"hands": hands, "turns": turns})
    json.dump(out, sys.stdout, separators=(",", ":"))


main(int(sys.argv[1]) if len(sys.argv) > 1 else 12)
