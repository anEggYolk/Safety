import test from 'node:test';
import assert from 'node:assert/strict';
import { derive } from '../js/game.js';
import { codesFor, readHand, readOpening, readTurn } from '../js/turn.js';

// Cards side by side, overlapping, as the reader reports them.
const row = (codes, x, y, h = 0.03) => codes.split(' ').filter(Boolean)
  .map((code, i) => ({ code, score: 0.8, x: x + i * h * 0.7, y, w: h * 0.6, h }));
const photo = (hand, ...piles) => [...row(hand, 0.1, 0.7), ...piles.flatMap((p, i) => row(p, [0.1, 0.6][i], 0.2))];

const dealt = '3C 4C 5D 5H 7S 7D 8C 9C 10H JD QC QS KH KC AS 2D 2S'; // 17 cards
const player = { role: 'landlord_down', hand: readHand('landlord_down', photo(dealt)).hand };
const without = (codes, gone) => codes.split(' ').filter((c) => !gone.split(' ').includes(c)).join(' ');
const dealtRanks = (codes) => readHand('landlord', photo(codes)).hand;
const start = (table, who = player) => {
  const { codes, table: corners } = readHand('landlord_down', photo(dealt, table));
  const { history, games } = readOpening(who, corners);
  return { history, state: { games, codes, known: corners.map((c) => c.code) } };
};

test('the first photo gives my hand and what the landlord opened with', () => {
  assert.equal(player.hand.length, 17);
  assert.deepEqual(start('3D 3S').history, [[3, 3]]);
  assert.equal(readOpening(player, []), null); // no opening in view: wait for the next photo
});

test('the next photo gives my play, theirs, and who passed', () => {
  const { state } = start('4D');
  const read = readTurn(player, { ...state, advised: [7] }, photo(without(dealt, '7S'), '4D 7S', 'KD'));
  assert.deepEqual(read.history, [[4], [7], [], [13]]);
  assert.equal(read.unsure, false);
});

test('not taking the advice is noticed', () => {
  const { state } = start('4D');
  const read = readTurn(player, { ...state, advised: [7] }, photo(without(dealt, '9C'), '9C', 'KD'));
  assert.deepEqual(read.history[1], [9]);
});

test('a second photo of the same turn changes nothing', () => {
  const { state } = start('4D');
  assert.equal(readTurn(player, { ...state, advised: [7] }, photo(dealt, '4D')).same, true);
  // Also when I lead, and so can't have passed.
  const led = readTurn(player, { ...state, advised: [17] }, photo(without(dealt, '2D'), '4D 2D'));
  assert.deepEqual(led.history, [[4], [17], [], []]);
  assert.equal(readTurn(player, { ...led, advised: [3] }, photo(without(dealt, '2D'), '4D 2D')).same, true);
});

test('a play that only one player could have made goes to them', () => {
  const { state } = start('4D');
  // Everyone passed on the landlord's king, so only the landlord can lead a pair.
  // (My partner could have played the pair only if the king had been theirs.)
  const one = readTurn(player, { ...state, advised: [] }, photo(dealt, '4D', 'KD'));
  const two = readTurn(player, { ...one, advised: [] }, photo(dealt, '4D KD', '9D 9H'));
  assert.deepEqual(two.history.at(-1), [9, 9]);
});

test('the J of a joker in my hand is not a jack', () => {
  const hand = [...player.hand.filter((c) => c !== 3), 30].sort((a, b) => a - b);
  const mine = without(dealt, '3C');
  const holder = { role: 'landlord_down', hand };
  const { state } = start('4D', holder);
  const read = readTurn(holder, { ...state, codes: mine.split(' '), advised: [7] },
    photo(`${without(mine, '7S')} JC`, '7S', 'KD'));
  assert.deepEqual(read.history, [[4], [7], [], [13]]);
});

test('a turn without a photo is flagged, and my hand comes right after the next one', () => {
  const { state } = start('4D');
  const first = readTurn(player, { ...state, advised: [7] }, photo(without(dealt, '7S QC QS'), 'AD AH'));
  assert.equal(first.unsure, true);
  const next = readTurn(player, { ...first, advised: [] }, photo(without(dealt, '7S QC QS'), 'AD AH', '8D'));
  const { mine } = derive({ ...player, history: next.history });
  assert.deepEqual(mine, readHand('landlord', photo(without(dealt, '7S QC QS'))).hand);
});

test('with only a winning move left, a photo is the same turn or nothing', () => {
  const history = [[4], dealtRanks(without(dealt, '2S')), [], []];
  const state = { games: [{ history, cost: 0 }], codes: ['2S'], known: ['4D'], advised: [17] };
  assert.equal(readTurn(player, state, photo('2S', '4D')).same, true);
  assert.equal(readTurn(player, state, photo('', '9D')), null);
});

test('a card I took out of my hand can still be played by someone else', () => {
  assert.deepEqual(codesFor([9, 11, 30], ['9C', 'JD', 'JS']), ['9C', 'JD']);
  assert.deepEqual(codesFor([9], ['JS', '9C']), ['9C']);
});

test('one card too many does not spoil two big plays', () => {
  const last = { role: 'landlord_up', hand: [3, 3, 4, 4, 4, 5, 8, 9, 10, 10, 11, 12, 14, 14, 14, 20, 30] };
  const table = photo('', '5H 6H 7H 8C 9S 10H JH QC KS KH', '6S 7D 8H 9C 10D JS QH KC AH');
  assert.deepEqual(readOpening(last, table).history, [[5, 6, 7, 8, 9, 10, 11, 12, 13], [6, 7, 8, 9, 10, 11, 12, 13, 14]]);
});
