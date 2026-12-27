// Runs both models off the main thread so the camera and buttons stay responsive.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { fetchModel } from './models.js';
import { legalMoves } from './rules.js';
import { encode } from './features.js';
import { SIZE, closeUp, group, merge, tilesFor, toCorners, toInput, uncut, within } from './vision.js';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
// Threads need cross-origin isolation, which sw.js switches on after the first load.
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

const sessions = new Map();
function session(name) {
  if (!sessions.has(name)) {
    const loading = fetchModel(name, (done) => postMessage({ progress: { name, done } }))
      .then((buffer) => ort.InferenceSession.create(buffer, { executionProviders: ['wasm'] }));
    loading.catch(() => sessions.delete(name)); // let the next try start over
    sessions.set(name, loading);
  }
  return sessions.get(name);
}

const canvas = new OffscreenCanvas(SIZE, SIZE);
const context = canvas.getContext('2d', { willReadFrequently: true });
context.imageSmoothingQuality = 'high';

/** Finds card corners in one square of the picture; positions are for the whole picture. */
async function look(image, { x, y, side }) {
  const model = await session('detector');
  context.drawImage(image, x * image.width, y * image.height, side * image.width, side * image.height, 0, 0, SIZE, SIZE);
  const { data } = context.getImageData(0, 0, SIZE, SIZE);
  const input = new ort.Tensor('float32', toInput(data), [1, 3, SIZE, SIZE]);
  const result = (await model.run({ [model.inputNames[0]]: input }))[model.outputNames[0]];
  return toCorners(result.data, result.dims[2])
    .map((c) => ({ ...c, x: x + c.x * side, y: y + c.y * side, w: c.w * side, h: c.h * side }));
}

/** Looks closer at what was found, and again for as long as that turns up more. */
async function zoom(image, corners, tries) {
  for (; tries > 0; tries--) {
    const area = closeUp(corners);
    const closer = area && await look(image, area);
    if (!closer || closer.length < corners.length) break;
    if (closer.length === corners.length) return closer;
    corners = closer;
  }
  return corners;
}

const handlers = {
  load: async ({ name }) => { await session(name); },

  /**
   * Finds the cards in a camera frame, or in a photo if `picture` says which part of
   * the square holds it. Photos are searched piece by piece as well, then each group
   * of cards gets a closer look.
   */
  async read({ image, picture = null }) {
    let corners = await look(image, { x: 0, y: 0, side: 1 });
    if (!picture) corners = await zoom(image, corners, 1);
    else {
      const looks = [corners];
      for (const tile of tilesFor(corners, picture)) looks.push(uncut(await look(image, tile), tile));
      const rows = group(merge(...looks), (a, b) => within(4, a, b)).sort((a, b) => b.length - a.length);
      const read = [];
      for (const row of rows.slice(0, 5)) read.push(await zoom(image, row, 1));
      corners = merge(...read, ...rows.slice(5));
    }
    image.close();
    return corners;
  },

  /** Rates every legal move, best first. `win` is the model's estimate from 0 to 1. */
  async rate({ view }) {
    const model = await session(view.role);
    const moves = legalMoves(view.mine, view.toBeat);
    const { x, z, width } = encode(view, moves);
    const { values } = await model.run({
      x: new ort.Tensor('float32', x, [moves.length, width]),
      z: new ort.Tensor('float32', z, [moves.length, 5, 162]),
    });
    return moves
      .map((cards, i) => ({ cards, win: Math.min(1, Math.max(0, (values.data[i] + 1) / 2)) }))
      .sort((a, b) => b.win - a.win);
  },
};

onmessage = async ({ data: { id, type, payload } }) => {
  try {
    postMessage({ id, result: await handlers[type](payload) });
  } catch (error) {
    postMessage({ id, error: error.message });
  }
};
