// Works out a whole round from one photo of my hand and the table. Every photo is
// taken on my turn, so cards gone from my hand are what I played, and new cards on
// the table are what the other two played.
//
// One photo often fits several stories: a lone king could be either player's, and
// the reader misses cards. So this keeps a list of possible games, each with a
// cost for how much it has to explain away, and each new photo rules some out.
import { count, isLegalPlay, legalMoves, moveType, sorted, subtract } from './rules.js';
import { SEATS, derive } from './game.js';
import { cardOf, countRanks, group, within } from './vision.js';

const KEEP = 30; // possible games to carry on with
const COST = {
  otherMove: 1, // I didn't take the advice
  handMissing: 1.2, // each card that should be in my hand but wasn't seen
  handExtra: 2, // each card in my hand that should be gone: a sighting is stronger than a miss
  splitHand: 0.6, // my hand is usually one row
  notLandlord: 0.3, // a lone play is by the landlord more often than not
  mixedPlays: 0.8, // two plays that don't lie apart
  mineMisread: 0.4, // a "new" card is really the one I played, with its suit misread
  dropCard: 1.6, // a card on the table that wasn't played this round
  missedCard: 1.6, // a card on the table that the reader missed
  joker: 2.2, // the reader can't see jokers
  jokerAsJack: 1.2, // though it sometimes takes the J of JOKER for a jack
  sameTurn: 0.5, // a second photo of one turn; less likely than an unseen joker played as advised
  takeBack: 2, // a move I was thought to have made, but the cards are still in my hand
  missedTurn: 3, // a turn went by without a photo
};
const SURE = 2; // above this, ask for a check

const list = (ranks) => sorted([...ranks].flatMap(([card, copies]) => Array(copies).fill(card)));
const cardsIn = (corners) => list(countRanks(corners));
/** Exact cards, surest reading first. */
const codesIn = (corners) => [...new Set([...corners].sort((a, b) => b.score - a.score).map((c) => c.code))];
const seen = (cards) => cards.filter((c) => c < 20);

/** Takes what it can of `cards` out of `from`, and ignores the rest. */
function without(from, cards) {
  const left = [...from];
  for (const card of cards) if (left.includes(card)) left.splice(left.indexOf(card), 1);
  return left;
}

/**
 * Splits a photo into rows of overlapping cards, such as a held hand. The far
 * corner of a row's top card shows too, and belongs with its row.
 */
function rows(corners) {
  const found = group(corners, (a, b) => within(2.5, a, b)).sort((a, b) => b.length - a.length);
  for (let i = 0; i < found.length; i++) {
    for (let j = found.length - 1; j > i; j--) {
      const echo = found[j].every((far) => found[i].some((near) => near.code === far.code && within(10, near, far)));
      if (echo) found[i].push(...found.splice(j, 1)[0]);
    }
  }
  return found;
}

/** Every way to take some of `cards` out. Empty if there are far too many to be two plays. */
function parts(cards) {
  let out = [[]];
  for (const [card, copies] of count(cards)) {
    out = out.flatMap((taken) => Array.from({ length: copies + 1 }, (_, n) => [...taken, ...Array(n).fill(card)]));
    if (out.length > 3000) return [];
  }
  return out;
}

/**
 * What the other players may have done, as [{ plays, cost }], before checking the
 * rules. `table` is the corners of the new cards on the table.
 */
function stories(seats, table, extraJokers) {
  const one = (play, cost) => (play.length ? seats.map((seat, i) => ({
    plays: seats.map((_, j) => (i === j ? play : [])),
    cost: cost + (seat === 'landlord' ? 0 : COST.notLandlord),
  })) : []);
  const two = (a, b, cost) => (seats.length === 2 && a.length && b.length ? [{ plays: [a, b], cost }] : []);

  const cards = cardsIn(table);
  const passes = { plays: seats.map(() => []), cost: cards.length * COST.dropCard };
  const out = [passes, ...one(cards, 0)];

  const piles = group(table, (a, b) => a.code === b.code || within(7, a, b)).map(cardsIn);
  if (piles.length === 2) out.push(...two(piles[0], piles[1], 0), ...two(piles[1], piles[0], 0));
  const some = parts(cards);
  for (const taken of some) {
    out.push(...two(taken, subtract(cards, taken), COST.mixedPlays));
    out.push(...one(taken, (cards.length - taken.length) * COST.dropCard));
  }
  for (const card of new Set(cards)) {
    out.push(...one([...cards, card], COST.missedCard));
    if (piles.length === 2) {
      const [a, b] = piles.map((pile) => (pile.includes(card) ? [...pile, card] : pile));
      out.push(...two(a, b, COST.missedCard), ...two(b, a, COST.missedCard));
      for (const [c, d] of [[without(piles[0], [card]), piles[1]], [piles[0], without(piles[1], [card])]]) {
        if (c.length + d.length < cards.length) out.push(...two(c, d, COST.dropCard), ...two(d, c, COST.dropCard));
      }
    }
  }
  for (const joker of extraJokers) {
    out.push(...one([joker], COST.joker + cards.length * COST.dropCard));
    out.push(...two(cards, [joker], COST.joker), ...two([joker], cards, COST.joker));
  }
  if (cards.includes(11)) {
    const others = without(cards, [11]);
    for (const joker of extraJokers) {
      out.push(...one([...others, joker], COST.jokerAsJack));
      out.push(...two(others, [joker], COST.jokerAsJack), ...two([joker], others, COST.jokerAsJack));
    }
  }
  if (extraJokers.length === 2) out.push(...one([20, 30], COST.joker + cards.length * COST.dropCard), ...two(cards, [20, 30], COST.joker));
  return out.filter(({ plays }) => plays.every((cards) => !cards.length || moveType(sorted(cards)).type !== 'wrong'))
    .map(({ plays, cost }) => ({ plays: plays.map(sorted), cost, uses: [...count(plays.flat())] }));
}

const storyCache = new Map();
function storiesFor(seats, table, jokers) {
  const key = `${seats}|${jokers}|${table.map((c) => `${c.code}${c.x}${c.y}`)}`;
  if (!storyCache.has(key)) storyCache.set(key, stories(seats, table, jokers));
  return storyCache.get(key);
}

/** The stories that the rules allow after `history`, each with the game going on. */
function readOthers({ role, hand, history }, table, freely = false) {
  const view = derive({ role, hand, history });
  const seats = [];
  for (let i = history.length; SEATS[i % 3] !== role; i++) seats.push(SEATS[i % 3]);
  if (!seats.length) return [{ plays: [], cost: 0 }];
  const room = count(view.unseen);
  const jokers = [20, 30].filter((c) => room.has(c));
  const start = freely ? [[], []] : [history.at(-2) ?? [], history.at(-1) ?? []];

  return storiesFor(seats, table, jokers).filter(({ plays, uses }) => {
    if (uses.some(([card, copies]) => copies > (room.get(card) ?? 0))) return false;
    let [older, newer] = start;
    return plays.every((cards, i) => {
      const toBeat = newer.length ? newer : older;
      [older, newer] = [newer, cards];
      if (!cards.length) return freely || toBeat.length > 0;
      // It's my turn again, so nobody has gone out.
      return cards.length < view.left[seats[i]] && isLegalPlay(cards, toBeat);
    });
  });
}

/** The cards shown in my hand, less any jack that is really the J of a joker I hold. */
function lessJokers(shown, holding) {
  const jacks = (cards) => cards.filter((c) => c === 11).length;
  const extra = Math.min(jacks(shown) - jacks(holding), holding.filter((c) => c >= 20).length);
  return extra > 0 ? without(shown, Array(extra).fill(11)) : shown;
}

/** How badly the cards shown fit the hand I should be holding. */
function handCost(holding, showing) {
  const [should, shown] = [seen(holding), lessJokers(showing, holding)];
  return without(should, shown).length * COST.handMissing + without(shown, should).length * COST.handExtra;
}

/** Drops repeats and long shots, best first, with the best one costing nothing. */
function shortlist(games) {
  const best = new Map();
  for (const game of games) {
    const key = JSON.stringify(game.history);
    if (!best.has(key) || best.get(key).cost > game.cost) best.set(key, game);
  }
  const ranked = [...best.values()].sort((a, b) => a.cost - b.cost).slice(0, KEEP);
  return ranked.filter((g) => g.cost <= ranked[0].cost + 6);
}

/** What decides the next move: my cards and the play to beat. */
const position = ({ role, hand }, history) => {
  const view = derive({ role, hand, history });
  return `${view.mine}|${view.toBeat}`;
};

function settle(player, games) {
  const ranked = shortlist(games);
  if (!ranked.length) return null;
  const [first] = ranked;
  const mine = position(player, first.history);
  const rival = ranked.find((g) => position(player, g.history) !== mine);
  return {
    history: first.history,
    unsure: first.step > SURE || Boolean(rival && rival.cost - first.cost < 0.5),
    games: ranked.map((g) => ({ history: g.history, cost: g.cost - first.cost })),
  };
}

/** The first photo: the longest row is my hand, and anything else is on the table. */
export function readHand(role, corners) {
  const [hand = [], ...rest] = rows(corners);
  // The landlord plays first, so there is nothing to beat yet: it's all my hand.
  const mine = role === 'landlord' ? corners : hand;
  return { hand: cardsIn(mine), codes: codesIn(mine), table: role === 'landlord' ? [] : rest.flat() };
}

/**
 * The exact cards that fit the hand I confirmed. Anything over was misread, such as
 * the J of a joker, and someone else may hold that card.
 */
export function codesFor(hand, codes) {
  const room = count(hand);
  return codes.filter((code) => {
    const left = room.get(cardOf(code)) ?? 0;
    room.set(cardOf(code), left - 1);
    return left > 0;
  });
}

/** What was played before my first turn. Null if the table is empty or makes no sense. */
export function readOpening({ role, hand }, table) {
  if (role !== 'landlord' && !table.length) return null; // the landlord has to open with something
  return settle({ role, hand }, readOthers({ role, hand, history: [] }, table)
    .map(({ plays, cost }) => ({ history: plays, cost, step: cost })));
}

/** Which rows are my hand and which are cards I just played, in every likely way. */
function layouts(corners, held) {
  const all = rows(corners);
  const share = (row) => row.filter((c) => held.has(c.code)).length / row.length;
  const mine = all.filter((row) => share(row) > 0.5).slice(0, 4);
  if (!mine.length) return [{ hand: null, played: [], split: 0 }, ...all.map((row) => ({ hand: row, played: [], split: 0 }))];
  const out = [{ hand: null, played: mine.flat(), split: 0 }];
  for (let mask = 1; mask < 2 ** mine.length; mask++) {
    const hand = mine.filter((_, i) => mask & (1 << i));
    out.push({ hand: hand.flat(), played: mine.filter((_, i) => !(mask & (1 << i))).flat(), split: hand.length - 1, certain: true });
  }
  return out;
}

/**
 * Reads the photo for my next turn.
 *
 * `player` is { role, hand } with the hand I was dealt. `games` are the possible
 * games so far, all at my turn. `codes` are the exact cards I was last seen holding,
 * `known` the ones already on the table, and `advised` the move I was given.
 *
 * Returns the best new `history`, the possible `games`, and `unsure` if it needs a
 * check. `same` means it's still the same turn. Null means nothing fits.
 */
export function readTurn(player, { games, codes, known, advised }, corners) {
  const held = new Set(codes);
  const old = new Set(known);
  const advisedKey = sorted(advised ?? []).join();
  const plans = layouts(corners, held).map(({ hand, played, split, certain }) => ({
    hand, split, certain, shown: hand && cardsIn(hand), played: seen(cardsIn(played)),
  }));

  const cache = new Map();
  const movesFor = (view) => {
    const key = `${view.mine}|${view.toBeat}`;
    if (!cache.has(key)) {
      const found = [];
      for (const move of legalMoves(view.mine, view.toBeat)) {
        if (move.length === view.mine.length) continue; // I'd have won
        const left = subtract(view.mine, move);
        for (const plan of plans) {
          let cost = move.join() === advisedKey ? 0 : COST.otherMove;
          cost += plan.hand ? handCost(left, plan.shown) : 2;
          cost += without(plan.played, move).length * COST.handExtra + plan.split * COST.splitHand;
          found.push({ move, plan, cost });
        }
      }
      found.sort((a, b) => a.cost - b.cost);
      cache.set(key, found.slice(0, 12).filter((f) => f.cost <= found[0].cost + 3));
    }
    return cache.get(key);
  };

  /** Corners on the table that are new, once my own cards are taken out. */
  const newOnTable = (plan, mine, move) => {
    const left = subtract(mine, move) ?? [];
    const shouldHold = count(left);
    const showing = countRanks(plan.hand ?? []);
    // A table card lying close to my hand gets grouped with it. It gives itself away:
    // I never held that exact card, and the hand has one too many of its rank.
    const joker = (c) => cardOf(c.code) === 11 && left.some((card) => card >= 20);
    const stray = (c) => !held.has(c.code) && !joker(c) && (showing.get(cardOf(c.code)) ?? 0) > (shouldHold.get(cardOf(c.code)) ?? 0);
    const inHand = new Set((plan.hand ?? []).filter((c) => !stray(c)));
    return { inHand, table: corners.filter((c) => !inHand.has(c) && !old.has(c.code) && !held.has(c.code)) };
  };

  storyCache.clear();
  const next = [];
  const extend = (game, view, move, plan, moveCost, freely) => {
    const { inHand, table } = newOnTable(plan, view.mine, move);
    const history = [...game.history, sorted(move)];
    const options = [{ cards: table, cost: 0 }];
    const unread = without(move, plan.played);
    const mistaken = table.filter((c) => unread.includes(cardOf(c.code)));
    if (mistaken.length) options.push({ cards: table.filter((c) => !mistaken.includes(c)), cost: COST.mineMisread });
    for (const option of options) {
      for (const { plays, cost } of readOthers({ ...player, history }, option.cards, freely)) {
        const step = moveCost + option.cost + cost;
        next.push({ history: [...history, ...plays], cost: game.cost + step, step, move, inHand, table });
      }
    }
  };

  const [clearest] = plans.filter((p) => p.hand).sort((a, b) => b.shown.length - a.shown.length);
  /** Undoes a move I was thought to have made, if those cards are still in my hand. */
  const takenBack = (game) => {
    const holding = derive({ ...player, history: game.history }).mine;
    const extra = clearest?.certain ? without(lessJokers(clearest.shown, holding), holding) : [];
    for (let i = game.history.length - 3; extra.length && i >= 0; i -= 3) {
      const rest = subtract(game.history[i], extra);
      if (rest) return [{ history: game.history.map((cards, j) => (j === i ? rest : cards)), cost: game.cost + COST.takeBack }];
    }
    return [];
  };

  for (const game of [...games, ...takenBack(games[0])]) {
    const view = derive({ ...player, history: game.history });
    // Nothing gone from my hand and nothing new on the table: it's the same turn again.
    for (const plan of plans.filter((p) => p.hand && !p.played.length)) {
      const { table } = newOnTable(plan, view.mine, []);
      const cost = COST.sameTurn + handCost(view.mine, plan.shown) + plan.split * COST.splitHand + table.length * COST.dropCard;
      if (cost < 2) next.push({ same: true, cost: game.cost + cost, history: game.history });
    }
    for (const { move, plan, cost } of movesFor(view)) extend(game, view, move, plan, cost, false);
    // A turn went by without a photo: whatever left my hand is gone, whoever's rules it breaks.
    const gone = clearest && without(view.mine, [...clearest.shown, 20, 30]);
    if (gone && gone.length && gone.length < view.mine.length) {
      const strangers = without(lessJokers(clearest.shown, view.mine), view.mine).length;
      extend(game, view, gone, clearest, COST.missedTurn + strangers, true);
    }
  }
  if (!next.length) return null;

  next.sort((a, b) => a.cost - b.cost);
  if (next[0].same) return { same: true, history: next[0].history, games, codes, known, unsure: false };
  const result = settle(player, next.filter((g) => !g.same));
  const { move, inHand, table } = next[0];
  // Only cards I was dealt: this leaves out the J of a joker.
  const dealt = new Set(player.hand);
  const visible = new Set(codesIn([...inHand]).filter((code) => dealt.has(cardOf(code))));
  const gone = codes.filter((code) => !visible.has(code) && move.includes(cardOf(code)));
  return {
    ...result,
    codes: [...new Set([...codes.filter((code) => !gone.includes(code)), ...visible])],
    known: [...new Set([...known, ...gone, ...codesIn(table)])].filter((code) => !visible.has(code)),
  };
}
