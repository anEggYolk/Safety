// Replays games recorded from the original DouZero and checks that this port
// offers the same moves and feeds the networks the same numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { legalMoves } from '../js/rules.js';
import { derive } from '../js/game.js';
import { encode } from '../js/features.js';

const path = process.env.FIXTURES ?? new URL('./fixtures.json', import.meta.url);
const games = JSON.parse(readFileSync(path));
const byCard = (a, b) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
};
const crc = (floats) => crc32(Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength));

test(`matches DouZero over ${games.length} games`, () => {
  games.forEach((game, g) => {
    const history = [];
    for (const turn of game.turns) {
      const where = `game ${g}, turn ${history.length}`;
      const view = derive({ role: turn.seat, hand: game.hands[turn.seat], history });
      assert.equal(view.turn, turn.seat, where);
      const moves = legalMoves(view.mine, view.toBeat).sort(byCard);
      assert.equal(moves.length, turn.moves, `${where}: number of moves`);
      assert.equal(crc32(JSON.stringify(moves)), turn.movesCrc, `${where}: moves`);
      const { x, z } = encode(view, moves);
      assert.equal(crc(x), turn.xCrc, `${where}: x`);
      assert.equal(crc(z), turn.zCrc, `${where}: z`);
      history.push(turn.played);
    }
  });
});
