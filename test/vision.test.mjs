import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tally, closeUp, countRanks, merge } from '../js/vision.js';

const corner = (code, x, y = 0.4) => ({ code, x, y, w: 0.03, h: 0.06, score: 0.8 });

test('two corners of one card count once', () => {
  assert.deepEqual([...countRanks([corner('2C', 0.6, 0.4), corner('2C', 0.72, 0.65)])], [[17, 1]]);
});

test('neighbours read as the same suit are still two cards', () => {
  assert.deepEqual([...countRanks([corner('3C', 0.02), corner('3C', 0.065)])], [[3, 2]]);
});

test('a suit that flickers between frames does not add a card', () => {
  const tally = new Tally();
  tally.add([corner('3C', 0.02), corner('3C', 0.065)]);
  tally.add([corner('3C', 0.02), corner('3D', 0.065)]);
  tally.add([corner('3S', 0.02), corner('3D', 0.065)]);
  assert.deepEqual(tally.cards, [3, 3]);
});

test('a card seen in only one frame is not trusted', () => {
  const tally = new Tally();
  tally.add([corner('KH', 0.1), corner('9D', 0.3)]);
  tally.add([corner('KH', 0.1)]);
  assert.deepEqual(tally.cards, [13]);
});

test('zooms in on cards that fill only part of the picture', () => {
  const small = (code, x) => ({ ...corner(code, x), w: 0.01, h: 0.02 });
  const area = closeUp([small('3C', 0.4), small('KH', 0.6)]);
  assert.ok(area.side < 0.6 && area.x < 0.4 && area.x + area.side > 0.63);
  assert.equal(closeUp([corner('3C', 0.05), corner('KH', 0.9)]), null);
  assert.equal(closeUp([]), null);
});

test('a shaky suit on a far corner is the same card, not another one', () => {
  const [firm, shaky] = [corner('6S', 0.6, 0.1), { ...corner('6D', 0.2, 0.7), score: 0.4 }];
  assert.deepEqual([...countRanks([firm, shaky])], [[6, 1]]);
  assert.deepEqual([...countRanks([firm, { ...shaky, score: 0.7 }])], [[6, 2]]);
});

test('one corner seen twice is counted once, but a pair stays a pair', () => {
  const firm = corner('KS', 0.3, 0.2);
  const ghost = { ...corner('KH', 0.3 - firm.w * 0.5, 0.2 + firm.h * 0.4), score: 0.38 };
  assert.deepEqual(merge([firm], [ghost]).map((c) => c.code), ['KS']);
  const neighbour = { ...corner('KH', 0.3 + firm.w * 1.1, 0.2), score: 0.45 };
  assert.equal(merge([firm, neighbour]).length, 2);
});
