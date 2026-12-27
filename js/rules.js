// Dou Dizhu rules, ported from DouZero (Apache-2.0, github.com/kwai/DouZero) so
// the moves offered here are exactly the moves its models were trained on.
// Cards are numbers: 3-14 are 3 to ace, 17 is a 2, 20 the small joker, 30 the big one.

export const RANKS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 20, 30];
export const copiesOf = (card) => (card >= 20 ? 1 : 4);
export const FULL_DECK = RANKS.flatMap((r) => Array(copiesOf(r)).fill(r));

const LABELS = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 17: '2', 20: 'Small joker', 30: 'Big joker' };
export const label = (card) => LABELS[card] ?? String(card);

export const sorted = (cards) => [...cards].sort((a, b) => a - b);

export function count(cards) {
  const counts = new Map();
  for (const c of cards) counts.set(c, (counts.get(c) ?? 0) + 1);
  return counts;
}

/** Removes `cards` from `from`, or returns null if any of them is not there. */
export function subtract(from, cards) {
  const rest = [...from];
  for (const c of cards) {
    const i = rest.indexOf(c);
    if (i < 0) return null;
    rest.splice(i, 1);
  }
  return rest;
}

function combinations(items, size) {
  const out = [];
  const pick = (start, chosen) => {
    if (chosen.length === size) return void out.push(chosen);
    for (let i = start; i <= items.length - (size - chosen.length); i++) pick(i + 1, [...chosen, items[i]]);
  };
  pick(0, []);
  return out;
}

const isRun = (ranks) => ranks.every((r, i) => i === 0 || r - ranks[i - 1] === 1);

/** Runs of consecutive ranks, each repeated: straights, pair runs and planes. */
function runs(ranks, minLength, repeat, exactLength = 0) {
  if (exactLength < minLength) exactLength = 0;
  const list = sorted(new Set(ranks));
  const out = [];
  for (let start = 0; start < list.length; start++) {
    for (let end = start + 1; end <= list.length; end++) {
      const run = list.slice(start, end);
      if (!isRun(run)) break;
      if (exactLength ? run.length === exactLength : run.length >= minLength) {
        out.push(run.flatMap((r) => Array(repeat).fill(r)));
      }
    }
  }
  return out;
}

function generator(hand) {
  const counts = count(hand);
  const atLeast = (n) => [...counts].filter(([, c]) => c >= n).map(([r]) => r);
  const times = (n) => (r) => Array(n).fill(r);
  const planes = (length) => runs(atLeast(3), 2, 3, length);
  const fours = () => atLeast(4);

  const gen = {
    single: () => atLeast(1).map(times(1)),
    pair: () => atLeast(2).map(times(2)),
    triple: () => atLeast(3).map(times(3)),
    bomb: () => fours().map(times(4)),
    rocket: () => (counts.has(20) && counts.has(30) ? [[20, 30]] : []),
    triple1: () => atLeast(3).flatMap((t) => atLeast(1).filter((s) => s !== t).map((s) => [t, t, t, s])),
    triple2: () => atLeast(3).flatMap((t) => atLeast(2).filter((p) => p !== t).map((p) => [t, t, t, p, p])),
    straight: (length) => runs(hand, 5, 1, length),
    pairRun: (length) => runs(atLeast(2), 3, 2, length),
    plane: planes,
    plane1: (length) => planes(length).flatMap((body) => {
      const spare = hand.filter((c) => !body.includes(c));
      return combinations(spare, body.length / 3).map((wings) => [...body, ...wings]);
    }),
    plane2: (length) => planes(length).flatMap((body) => {
      const spare = sorted(atLeast(2)).filter((r) => !body.includes(r));
      return combinations(spare, body.length / 3).map((wings) => [...body, ...wings, ...wings]);
    }),
    four2: () => fours().flatMap((f) =>
      combinations(hand.filter((c) => c !== f), 2).map((extra) => [f, f, f, f, ...extra])),
    four22: () => fours().flatMap((f) =>
      combinations(atLeast(2).filter((r) => r !== f), 2).map(([a, b]) => [f, f, f, f, a, a, b, b])),
  };
  gen.all = () => ['single', 'pair', 'triple', 'bomb', 'rocket', 'triple1', 'triple2', 'straight',
    'pairRun', 'plane', 'plane1', 'plane2', 'four2', 'four22'].flatMap((type) => gen[type]());
  return gen;
}

/** Names the shape of a play, with the rank it is compared on. */
export function moveType(cards) {
  const move = sorted(cards);
  const n = move.length;
  const counts = count(move);
  const wrong = { type: 'wrong' };
  if (n === 0) return { type: 'pass' };
  if (n === 1) return { type: 'single', rank: move[0] };
  if (n === 2) {
    if (move[0] === move[1]) return { type: 'pair', rank: move[0] };
    return move[0] === 20 ? { type: 'rocket' } : wrong;
  }
  if (n === 3) return counts.size === 1 ? { type: 'triple', rank: move[0] } : wrong;
  if (n === 4) {
    if (counts.size === 1) return { type: 'bomb', rank: move[0] };
    return counts.size === 2 && Math.max(...counts.values()) === 3 ? { type: 'triple1', rank: move[1] } : wrong;
  }
  if (isRun(move)) return { type: 'straight', rank: move[0], length: n };
  if (n === 5) {
    // DouZero only checks for two different ranks here, which lets 4+1 through.
    return counts.size === 2 && Math.max(...counts.values()) === 3 ? { type: 'triple2', rank: move[2] } : wrong;
  }

  const having = (k) => sorted([...counts].filter(([, c]) => c === k).map(([r]) => r));
  const [ones, twos, threes, fours] = [1, 2, 3, 4].map(having);
  if (n === 6 && fours.length === 1) return { type: 'four2', rank: move[2] };
  if (n === 8 && ((fours.length === 1 && twos.length === 2) || fours.length === 2)) {
    return { type: 'four22', rank: Math.max(...fours) };
  }
  const ranks = sorted(counts.keys());
  if (twos.length === counts.size && isRun(ranks)) return { type: 'pairRun', rank: ranks[0], length: ranks.length };
  if (threes.length === counts.size && isRun(ranks)) return { type: 'plane', rank: ranks[0], length: ranks.length };
  if (threes.length >= 2 && fours.length === 0) {
    if (isRun(threes)) {
      if (threes.length === ones.length + twos.length * 2) return { type: 'plane1', rank: threes[0], length: threes.length };
      if (threes.length === twos.length && counts.size === threes.length * 2) {
        return { type: 'plane2', rank: threes[0], length: threes.length };
      }
    }
    if (threes.length === 4) {
      if (isRun(threes.slice(1))) return { type: 'plane1', rank: threes[1], length: 3 };
      if (isRun(threes.slice(0, -1))) return { type: 'plane1', rank: threes[0], length: 3 };
    }
  }
  return wrong;
}

const highestWith = (cards, copies) =>
  Math.max(...[...count(cards)].filter(([, c]) => c === copies).map(([r]) => r));

/** The rank DouZero compares when one play tries to beat another of the same type. */
function strength(type, cards) {
  if (type === 'plane1' || type === 'plane2') return highestWith(cards, 3);
  if (type === 'four22') {
    // It keeps the last four-of-a-kind it meets, which only differs for two of them.
    return [...count(cards)].filter(([, c]) => c === 4).at(-1)[0];
  }
  const move = sorted(cards);
  return { triple1: move[1], triple2: move[2], four2: move[2] }[type] ?? move[0];
}

/** Every legal play for `hand`, given the play to beat ([] when leading). [] means pass. */
export function legalMoves(hand, toBeat) {
  const gen = generator(sorted(hand));
  const { type, length } = moveType(toBeat);
  let moves = [];
  if (type === 'pass') {
    moves = gen.all();
  } else {
    if (type !== 'rocket' && type !== 'wrong') {
      const target = strength(type, sorted(toBeat));
      moves = gen[type](length).filter((m) => strength(type, m) > target);
    }
    if (type !== 'rocket') {
      if (type !== 'bomb') moves.push(...gen.bomb());
      moves.push(...gen.rocket());
    }
    moves.push([]);
  }
  const unique = new Map(moves.map((m) => [sorted(m).join(), sorted(m)]));
  return [...unique.values()];
}

/** Whether `cards` is a legal play on top of `toBeat`. */
export function isLegalPlay(cards, toBeat) {
  const key = sorted(cards).join();
  return legalMoves(cards, toBeat).some((m) => m.join() === key);
}

/** Short enough to read at a glance: "7 7 7 + 4", "3 to 9", "3 3 to 6 6". */
export function describe(cards) {
  const move = sorted(cards);
  const { type, length } = moveType(move);
  const say = (list) => list.map(label).join(' ');
  if (type === 'pass') return 'Pass';
  if (type === 'rocket') return 'Both jokers';
  if (type === 'straight') return `${label(move[0])} to ${label(move.at(-1))}`;
  if (type === 'pairRun') return `${say(move.slice(0, 2))} to ${say(move.slice(-2))}`;
  if (['single', 'pair', 'triple', 'bomb', 'wrong'].includes(type)) return say(move);

  const counts = count(move);
  let body;
  if (type.startsWith('four')) body = [moveType(move).rank];
  else if (type.startsWith('triple')) body = [highestWith(move, 3)];
  else body = Array.from({ length }, (_, i) => moveType(move).rank + i);
  const copies = type.startsWith('four') ? 4 : 3;
  const main = body.flatMap((r) => Array(copies).fill(r));
  const extra = subtract(move, main);
  const mainText = body.length > 1
    ? body.map((r) => Array(copies).fill(label(r)).join('\u200a')).join(' ')
    : say(main);
  return extra.length ? `${mainText} + ${say(extra)}` : mainText;
}
