// Turns a game into the numbers DouZero's networks expect. Layout follows
// get_obs() in DouZero (Apache-2.0); test/parity.test.mjs checks it against the original.
import { count } from './rules.js';

const column = (card) => (card === 17 ? 12 : card - 3);

function writeCards(out, offset, cards) {
  for (const [card, copies] of count(cards)) {
    if (card === 20) out[offset + 52] = 1;
    else if (card === 30) out[offset + 53] = 1;
    else for (let i = 0; i < copies; i++) out[offset + column(card) * 4 + i] = 1;
  }
}

/** Returns one row of inputs per move: `x` is [moves, width], `z` is [moves, 5, 162]. */
export function encode(view, moves) {
  const { role, mine, unseen, toBeat, played, lastPlay, left, bombs, history } = view;
  const cards = (list) => ({ width: 54, write: (out, at) => writeCards(out, at, list) });
  const oneHot = (index, width) => ({ width, write: (out, at) => { out[at + index] = 1; } });

  let fields;
  if (role === 'landlord') {
    fields = [cards(mine), cards(unseen), cards(toBeat), cards(played.landlord_up), cards(played.landlord_down),
      oneHot(left.landlord_up - 1, 17), oneHot(left.landlord_down - 1, 17), oneHot(bombs, 15)];
  } else {
    const mate = role === 'landlord_up' ? 'landlord_down' : 'landlord_up';
    fields = [cards(mine), cards(unseen), cards(played.landlord), cards(played[mate]), cards(toBeat),
      cards(lastPlay.landlord), cards(lastPlay[mate]),
      oneHot(left.landlord - 1, 20), oneHot(left[mate] - 1, 17), oneHot(bombs, 15)];
  }
  const shared = fields.reduce((sum, f) => sum + f.width, 0);
  const width = shared + 54;
  const base = new Float32Array(shared);
  let at = 0;
  for (const f of fields) { f.write(base, at); at += f.width; }

  const x = new Float32Array(moves.length * width);
  moves.forEach((move, i) => {
    x.set(base, i * width);
    writeCards(x, i * width + shared, move);
  });

  const past = new Float32Array(15 * 54);
  const recent = history.slice(-15);
  recent.forEach((move, i) => writeCards(past, (15 - recent.length + i) * 54, move));
  const z = new Float32Array(moves.length * past.length);
  moves.forEach((_, i) => z.set(past, i * past.length));
  return { x, z, width };
}
