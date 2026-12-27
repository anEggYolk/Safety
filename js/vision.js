// Reads playing cards out of a picture. The detector boxes the printed corner of
// each card, so overlapping cards are fine as long as the corners show.
export const SIZE = 640;
const SUITS = 'CDHS';
const FACES = ['10', '2', '3', '4', '5', '6', '7', '8', '9', 'A', 'J', 'K', 'Q'];
export const CODES = FACES.flatMap((f) => [...SUITS].map((s) => f + s)); // the model's class order

const VALUES = { A: 14, J: 11, Q: 12, K: 13, 2: 17 };
export const cardOf = (code) => VALUES[code.slice(0, -1)] ?? Number(code.slice(0, -1));

/** RGBA pixels of a SIZE x SIZE image to the planar 0-1 floats the model takes. */
export function toInput(rgba) {
  const n = SIZE * SIZE;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = rgba[i * 4] / 255;
    out[i + n] = rgba[i * 4 + 1] / 255;
    out[i + 2 * n] = rgba[i * 4 + 2] / 255;
  }
  return out;
}

function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

/** Raw model output [4 + 52, anchors] to corner boxes, as fractions of the image. */
export function toCorners(output, anchors, threshold = 0.35) {
  const found = [];
  for (let i = 0; i < anchors; i++) {
    let best = 0;
    let score = threshold;
    for (let c = 0; c < CODES.length; c++) {
      const s = output[(4 + c) * anchors + i];
      if (s > score) { score = s; best = c + 1; }
    }
    if (!best) continue;
    const [cx, cy, w, h] = [0, 1, 2, 3].map((k) => output[k * anchors + i] / SIZE);
    found.push({ code: CODES[best - 1], score, x: cx - w / 2, y: cy - h / 2, w, h });
  }
  found.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const box of found) if (kept.every((k) => overlap(k, box) < 0.5)) kept.push(box);
  return kept;
}

/**
 * The square worth a second, closer look: small corners get misread, so when the
 * cards fill only part of the picture it pays to zoom in. Null if they fill it.
 */
export function closeUp(corners) {
  if (!corners.length) return null;
  const [left, top] = [Math.min(...corners.map((c) => c.x)), Math.min(...corners.map((c) => c.y))];
  const [right, bottom] = [Math.max(...corners.map((c) => c.x + c.w)), Math.max(...corners.map((c) => c.y + c.h))];
  const sizes = corners.map((c) => Math.max(c.w, c.h)).sort((a, b) => a - b);
  const size = sizes[sizes.length >> 1];
  // Leave room for a missed card at either end, and go no closer than the width
  // of a fanned hand (about 14 corners), since the first look may miss most of it.
  const side = Math.max(Math.max(right - left, bottom - top) * 1.1 + size * 2, size * 14);
  if (side > 0.85) return null;
  const place = (from, to) => Math.min(1 - side, Math.max(0, (from + to - side) / 2));
  return { x: place(left, right), y: place(top, bottom), side };
}

/**
 * How many cards of each rank one picture shows. Ranks are read far more
 * reliably than suits, so two cards can come back with the same code. Corners of
 * one card sit well apart; same-code corners side by side are separate cards.
 */
export function countRanks(corners) {
  const groups = new Map(); // rank -> code -> boxes, strongest reading first
  for (const corner of [...corners].sort((a, b) => b.score - a.score)) {
    const card = cardOf(corner.code);
    if (!groups.has(card)) groups.set(card, new Map());
    const codes = groups.get(card);
    codes.set(corner.code, [...(codes.get(corner.code) ?? []), corner]);
  }
  const ranks = new Map();
  for (const [card, codes] of groups) {
    const counted = [];
    let copies = 0;
    for (const boxes of codes.values()) {
      // A shaky suit far from a firm one is most likely the same card's other corner.
      const echo = counted.length && boxes[0].score < 0.5
        && boxes.every((box) => counted.every((other) => !within(4, box, other)));
      if (echo) continue;
      copies += largestCluster(boxes);
      counted.push(...boxes);
    }
    ranks.set(card, Math.min(4, copies));
  }
  return ranks;
}

/** Whether two corners are closer than `times` the size of the bigger one. */
const within = (times, a, b) => Math.hypot(a.x - b.x, a.y - b.y) < times * Math.max(a.w, a.h, b.w, b.h);

function largestCluster(boxes) {
  const left = new Set(boxes);
  let largest = 0;
  for (const start of boxes) {
    if (!left.delete(start)) continue;
    const cluster = [start];
    for (const box of cluster) for (const other of left) if (within(2, box, other)) { left.delete(other); cluster.push(other); }
    largest = Math.max(largest, cluster.length);
  }
  return largest;
}

/**
 * Adds up what several camera frames saw. A card counts once two frames agree,
 * which drops one-frame misreads and lets glare on one corner clear in the next.
 * `ignore` lists exact cards already accounted for, such as old plays on the table.
 */
export class Tally {
  constructor({ ignore = [], needed = 2 } = {}) {
    this.ignore = new Set(ignore);
    this.needed = needed;
    this.frames = [];
    this.codeVotes = new Map();
  }

  add(corners) {
    const fresh = corners.filter((c) => !this.ignore.has(c.code));
    this.frames.push(countRanks(fresh));
    for (const code of new Set(fresh.map((c) => c.code))) this.codeVotes.set(code, (this.codeVotes.get(code) ?? 0) + 1);
  }

  get codes() {
    return [...this.codeVotes].filter(([, votes]) => votes >= this.needed).map(([code]) => code);
  }

  get cards() {
    const out = [];
    for (const card of new Set(this.frames.flatMap((f) => [...f.keys()]))) {
      const counts = this.frames.map((f) => f.get(card) ?? 0).sort((a, b) => b - a);
      out.push(...Array(counts[this.needed - 1] ?? 0).fill(card));
    }
    return out.sort((a, b) => a - b);
  }
}
