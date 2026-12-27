// The game is stored as who I am, the hand I was dealt and every play so far.
// Everything else is worked out from that, so undo is just dropping the last play.
import { FULL_DECK, count, sorted, subtract, isLegalPlay, moveType } from './rules.js';

export const SEATS = ['landlord', 'landlord_down', 'landlord_up']; // playing order
export const handSize = (seat) => (seat === 'landlord' ? 20 : 17);

export function derive({ role, hand, history }) {
  const played = { landlord: [], landlord_down: [], landlord_up: [] };
  const lastPlay = { landlord: [], landlord_down: [], landlord_up: [] };
  let bombs = 0;
  history.forEach((cards, i) => {
    const seat = SEATS[i % 3];
    played[seat].push(...cards);
    lastPlay[seat] = cards;
    if (['bomb', 'rocket'].includes(moveType(cards).type)) bombs++;
  });
  const left = Object.fromEntries(SEATS.map((s) => [s, handSize(s) - played[s].length]));
  const mine = subtract(hand, played[role]);
  const others = SEATS.filter((s) => s !== role);
  const unseen = subtract(subtract(FULL_DECK, hand), others.flatMap((s) => played[s]));
  const previous = history.at(-1) ?? [];
  const toBeat = previous.length ? previous : history.at(-2) ?? [];
  const winner = SEATS.find((s) => left[s] === 0) ?? null;
  return { role, history, played, lastPlay, left, bombs, mine, unseen, toBeat, winner, turn: SEATS[history.length % 3] };
}

/** Why a play can't be entered, in words for the player, or null when it is fine. */
export function problemWith(view, cards) {
  const mine = view.turn === view.role;
  if (cards.length === 0) return view.toBeat.length ? null : 'They are leading, so they have to play something.';
  if (cards.length > view.left[view.turn]) return `They only have ${view.left[view.turn]} left.`;
  if (!subtract(mine ? view.mine : view.unseen, cards)) return 'Those cards are already accounted for.';
  if (isLegalPlay(cards, view.toBeat)) return null;
  return moveType(cards).type === 'wrong'
    ? 'That is not a valid combination.'
    : 'That does not beat the last play.';
}

/** Checks a dealt hand before play starts. */
export function problemWithHand(role, hand) {
  const need = handSize(role);
  if (hand.length !== need) {
    const gap = need - hand.length;
    return gap > 0 ? `${gap} more to add` : `${-gap} too many`;
  }
  return [...count(sorted(hand))].some(([r, c]) => c > (r >= 20 ? 1 : 4)) ? 'Too many of one rank' : null;
}
