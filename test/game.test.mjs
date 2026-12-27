import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describe as say, isLegalPlay } from '../js/rules.js';
import { derive, problemWith } from '../js/game.js';
import { message } from '../js/glasses.js';

const hand = [3, 3, 4, 5, 6, 7, 7, 7, 8, 9, 10, 11, 12, 13, 13, 14, 17];

test('plays are worded to read at a glance', () => {
  const cases = [
    [[], 'Pass'], [[17], '2'], [[10, 10], '10 10'], [[7, 7, 7, 4], '7 7 7 + 4'], [[7, 7, 7, 4, 4], '7 7 7 + 4 4'],
    [[3, 4, 5, 6, 7], '3 to 7'], [[10, 11, 12, 13, 14], '10 to A'], [[3, 3, 4, 4, 5, 5], '3 3 to 5 5'],
    [[8, 8, 8, 8, 3, 5], '8 8 8 8 + 3 5'], [[20, 30], 'Both jokers'], [[30], 'Big joker'],
    [[3, 3, 3, 4, 4, 4, 9, 11], '3\u200a3\u200a3 4\u200a4\u200a4 + 9 J'],
  ];
  for (const [cards, words] of cases) assert.equal(say(cards), words);
});

test('the glasses message leads with the move', () => {
  assert.deepEqual(message([{ cards: [7, 7, 7, 4], win: 0.724 }, { cards: [5, 5], win: 0.68 }]),
    { title: 'PLAY 7 7 7 + 4', body: 'Win 72% · or 5 5 (68%)' });
  assert.deepEqual(message([{ cards: [], win: 0.4 }]), { title: 'PASS', body: 'Win 40%' });
});

test('four of a kind with one extra card is not a play', () => {
  assert.equal(isLegalPlay([8, 8, 8, 8, 3], []), false);
  assert.equal(isLegalPlay([8, 8, 8, 8, 3], [7, 7, 7, 4, 4]), false);
});

test('impossible plays are refused with a reason', () => {
  const at = (history) => derive({ role: 'landlord_down', hand, history });
  assert.match(problemWith(at([]), []), /leading/);
  assert.match(problemWith(at([]), [3, 3, 3]), /accounted for/); // I hold two of the four 3s
  assert.match(problemWith(at([]), [5, 6]), /valid combination/);
  assert.match(problemWith(at([[5, 5]]), [4]), /does not beat/);
  assert.equal(problemWith(at([[5, 5]]), [13, 13]), null);
  assert.equal(problemWith(at([[5, 5]]), []), null);
});

test('after two passes the last player leads again', () => {
  const view = derive({ role: 'landlord', hand: [...hand, 3, 4, 5], history: [[14], [], []] });
  assert.deepEqual([view.turn, view.toBeat, view.left.landlord], ['landlord', [], 19]);
});
