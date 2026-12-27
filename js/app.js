import { RANKS, copiesOf, count, describe, label, sorted, subtract } from './rules.js';
import { SEATS, derive, handSize, problemWith, problemWithHand } from './game.js';
import { codesFor, readHand, readOpening, readTurn } from './turn.js';
import { Tally } from './vision.js';
import { centreSquare, openCamera, wholePicture } from './camera.js';
import * as computer from './computer.js';
import * as glasses from './glasses.js';

const app = document.getElementById('app');
const SAVE_KEY = 'landlord-coach';
const FRESH = {
  screen: 'setup',
  role: 'landlord',
  hand: [], // as dealt
  history: [], // every play so far
  games: null, // other ways the plays may have gone, from the photos
  codes: [], // the exact cards the camera last saw me holding
  known: [], // the exact cards it has seen on the table
  unsure: false, // the last photo needs a check
  past: [], // earlier versions, for undo
};

// This much survives a reload.
let state = restore() ?? { ...FRESH };
// What doesn't: cards being entered, the engine's answer, the live scan.
let tray = [];
let trayCodes = [];
let opening = []; // what lay on the table in the photo of my hand
let choosing = false; // entering my own play by hand instead of taking a suggestion
let guesses = []; // when fixing a round: what the photo said, to start from
let advice = { key: null, ranked: null, error: null };
let scan = null;
let note = '';
let progress = {};
let delivery = null; // how the last glasses alert went: sending, sent or failed
let alertAddress = null;

// Browsers only give https pages the live camera. From landlord.py the page is
// plain http, so scanning opens the phone's own camera app instead.
const liveCamera = Boolean(navigator.mediaDevices?.getUserMedia);

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVE_KEY));
    if (!saved || !SEATS.includes(saved.role)) return null;
    if (saved.screen === 'play') derive(saved);
    return { ...FRESH, ...saved };
  } catch { return null; }
}

function save() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch { /* private window: play on without saving */ }
}

// ---- Models, off the main thread -------------------------------------------

const worker = new Worker(new URL(`./worker.js${computer.linked ? '?computer' : ''}`, import.meta.url), { type: 'module' });
const waiting = new Map();
let nextId = 1;

worker.onmessage = ({ data }) => {
  if (data.progress) {
    progress[data.progress.name] = data.progress.done;
    for (const bar of document.querySelectorAll(`[data-progress="${data.progress.name}"]`)) bar.value = data.progress.done;
    return;
  }
  const { resolve, reject } = waiting.get(data.id);
  waiting.delete(data.id);
  data.error ? reject(new Error(data.error)) : resolve(data.result);
};
worker.onerror = () => {
  for (const { reject } of waiting.values()) reject(new Error('The models could not start in this browser.'));
  waiting.clear();
};

const ask = (type, payload, transfer = []) => new Promise((resolve, reject) => {
  const id = nextId++;
  waiting.set(id, { resolve, reject });
  worker.postMessage({ id, type, payload }, transfer);
});

// ---- Words and small pieces -------------------------------------------------

const SEAT_NAMES = {
  landlord: { landlord: 'You', landlord_down: 'Next player', landlord_up: 'Third player' },
  landlord_down: { landlord: 'Landlord', landlord_down: 'You', landlord_up: 'Your partner' },
  landlord_up: { landlord: 'Landlord', landlord_down: 'Your partner', landlord_up: 'You' },
};
const nameOf = (seat) => SEAT_NAMES[state.role][seat];

const escape = (text) => String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const percent = (win) => `${Math.round(win * 100)}%`;

function cardFace(card, extra = '') {
  const joker = card >= 20;
  const text = joker ? `<small>${card === 30 ? 'Big' : 'Small'}</small>Joker` : label(card);
  return `<span class="card${joker ? ' joker' : ''}${card === 30 ? ' big' : ''}" ${extra}>${text}</span>`;
}

const cardRow = (cards) => `<span class="row" aria-label="${escape(describe(cards))}">${sorted(cards).map((c) => cardFace(c, 'aria-hidden="true"')).join('')}</span>`;

const loadBar = (name, what) => `<label class="loading">${what}
  <progress max="1" value="${progress[name] ?? 0}" data-progress="${name}"></progress></label>`;

// Any photo is taken on my turn. This opens the phone's own camera app.
const photoButton = (text, style, purpose = 'turn') =>
  `<label class="${style} file">${text}<input type="file" accept="image/*" capture="environment" data-purpose="${purpose}"></label>`;

/** Cards picked so far, plus one key per rank. `limit(rank)` is how many could still exist. */
function keypad(limit) {
  const picked = count(tray);
  const keys = RANKS.map((rank) => {
    const used = picked.get(rank) ?? 0;
    const max = limit(rank);
    return `<button class="key${rank >= 20 ? ' joker' : ''}${rank === 30 ? ' big' : ''}" data-act="add" data-card="${rank}"
      ${used >= max ? 'disabled' : ''} aria-label="${label(rank)}, ${used} picked, ${max} possible">
      ${rank >= 20 ? `<small>${rank === 30 ? 'Big' : 'Small'}</small>Joker` : label(rank)}
      <span class="pips" aria-hidden="true">${'<i class="on"></i>'.repeat(used)}${'<i></i>'.repeat(Math.max(0, max - used))}</span>
    </button>`;
  }).join('');
  const chosen = sorted(tray).map((card) =>
    `<button class="card${card >= 20 ? ' joker' : ''}${card === 30 ? ' big' : ''}" data-act="drop" data-card="${card}" aria-label="Remove ${label(card)}">${card >= 20 ? '<small>' + (card === 30 ? 'Big' : 'Small') + '</small>Joker' : label(card)}</button>`).join('');
  return `<div class="tray${tray.length > 9 ? ' many' : ''}" aria-live="polite">${chosen || '<span class="hint">Tap the cards below. Tap one up here to take it back.</span>'}</div>
    <div class="keys">${keys}</div>`;
}

// ---- Screens ------------------------------------------------------------------

function glassesPanel() {
  const status = glasses.status();
  const panel = (body) => `<section class="glasses-setup"><h2>Glasses</h2>${body}</section>`;
  const app = computer.linked ? 'ntfy' : 'Chrome';
  if (status === 'on') {
    const result = { sending: 'Sending…', sent: 'Test sent.', failed: 'The test could not be sent. Check the computer’s internet connection.' }[delivery];
    return panel(`<p>Alerts are on. If they reach your phone but not your glasses, allow ${app} in the RayNeo app’s notification settings.</p>
      <div class="actions"><button class="quiet" data-act="test-glasses">Send a test</button>
      ${computer.linked ? '<button class="quiet" data-act="unlink-glasses">Link again</button>' : ''}</div>
      ${result ? `<p role="status">${result}</p>` : ''}`);
  }
  if (computer.linked) {
    const topic = alertAddress ? `<code>${escape(alertAddress.topic)}</code>` : '';
    const link = glasses.opensNtfy
      ? '<li>Tap the button. It opens ntfy and subscribes you.</li>'
      : `<li>In ntfy, tap + and enter this topic: ${topic}</li><li>Come back here and tap the button.</li>`;
    return panel(`<p>Your glasses show your phone’s notifications, so each best move is sent as one.</p>
      <ol><li>Install the free <a href="https://ntfy.sh" target="_blank" rel="noopener">ntfy app</a> and allow its notifications.</li>${link}</ol>
      <button class="quiet" data-act="allow-glasses">Link my glasses</button>
      ${note ? `<p class="problem" role="alert">${escape(note)}</p>` : ''}
      <p class="fine">Moves travel through ntfy.sh, a free public service, under a random name that’s hard to guess.</p>`);
  }
  return panel({
    off: `<p>Your glasses show your phone’s notifications, so each best move is sent as one.</p>
      <button class="quiet" data-act="allow-glasses">Turn on glasses alerts</button>`,
    denied: '<p>Notifications are blocked for this page. Allow them in your browser’s site settings, then reload.</p>',
    unsupported: '<p>This browser can’t send notifications. On an iPhone, add this page to your Home Screen and open it from there.</p>',
  }[status]);
}

function setupScreen() {
  const seats = [
    ['landlord', 'Landlord', '20 cards, plays first'],
    ['landlord_down', 'Plays after the landlord', '17 cards'],
    ['landlord_up', 'Plays before the landlord', '17 cards'],
  ];
  return `<header class="masthead"><h1>Landlord<br>coach</h1></header>
    <fieldset class="seats"><legend>Your seat, once bidding is done</legend>
      ${seats.map(([id, name, detail]) => `<label class="seat"><input type="radio" name="role" value="${id}" ${state.role === id ? 'checked' : ''}>
        <b>${name}</b><span>${detail}</span></label>`).join('')}
    </fieldset>
    <div class="actions">
      ${photoButton('Take a photo of my hand', 'primary')}
      ${liveCamera ? '<button class="quiet" data-act="scan-hand">Use live camera</button>' : ''}
      <button class="quiet" data-act="type-hand">Type it in</button>
    </div>
    <p class="hint">Take it when it’s your first turn, with any cards already played in the picture too.</p>
    ${glassesPanel()}
    <p class="fine">Play with people who know you’re using this. Against anyone who doesn’t, it’s cheating.</p>`;
}

function handScreen() {
  const need = handSize(state.role);
  const problem = problemWithHand(state.role, tray);
  const jokers = `<p class="tip">${tray.length >= need ? 'Check these against your hand. ' : ''}The camera can’t read jokers, and may show one as a J. If you hold one, ${tray.length >= need ? 'tap the extra card to take it out, then add the joker' : 'tap it below'}.</p>`;
  return `<header class="bar"><button class="quiet" data-act="home">Back</button><h1>Your hand</h1><output>${tray.length} of ${need}</output></header>
    ${note ? `<p class="problem" role="alert">${escape(note)}</p>` : ''}${jokers}${keypad((rank) => (tray.length >= need ? count(tray).get(rank) ?? 0 : copiesOf(rank)))}
    <div class="actions sticky">
      <button class="primary" data-act="start" ${problem ? 'disabled' : ''}>${problem ?? 'Start playing'}</button>
      ${photoButton('Take another photo', 'quiet')}
    </div>`;
}

function seatStrip(view) {
  return `<ol class="strip">${SEATS.map((seat) => `<li class="${view.turn === seat && !view.winner ? 'now' : ''}">
    <span>${nameOf(seat)}</span><b>${view.left[seat]}</b></li>`).join('')}</ol>`;
}

const toBeatLine = (view) => (view.toBeat.length
  ? `<p class="beat">To beat ${cardRow(view.toBeat)}</p>`
  : `<p class="beat">${view.history.length ? 'Everyone passed, so any play is allowed.' : 'You lead, so any play is allowed.'}</p>`);

/** What happened since my last turn, with ways to put it right. */
function roundLine(view) {
  const from = Math.max(0, view.history.length - (state.history.length >= 3 ? 3 : 2));
  const plays = view.history.slice(from).map((cards, i) =>
    `<li><span>${nameOf(SEATS[(from + i) % 3])}</span>${cards.length ? cardRow(cards) : '<em>Passed</em>'}</li>`).join('');
  return `<section class="round ${state.unsure ? 'unsure' : ''}">
    ${state.unsure ? '<p class="problem" role="alert">Not sure about this one. Check it before you play.</p>' : ''}
    ${note ? `<p class="problem" role="alert">${escape(note)}</p>` : ''}
    <ol>${plays}</ol>
    ${view.unseen.some((c) => c >= 20) ? '<p class="hint">If someone played a joker, tap Fix. The camera can’t see those.</p>' : ''}
    <div class="actions">${swapped() ? `<button class="quiet" data-act="swap">${swapText(view)}</button>` : ''}
      <button class="quiet" data-act="fix">Fix</button>${state.past.length ? photoButton('Retake', 'quiet', 'retake') : ''}</div></section>`;
}

/** The last round with its one play credited to the other player, if the rules allow it. */
function swapped() {
  const [a, b] = state.history.slice(-2);
  if (state.history.length < 2 || SEATS[state.history.length % 3] !== state.role || Boolean(a.length) === Boolean(b.length)) return null;
  let history = state.history.slice(0, -2);
  for (const cards of [b, a]) {
    const view = derive({ ...state, history });
    if (problemWith(view, cards) || cards.length === view.left[view.turn]) return null;
    history = [...history, cards];
  }
  return history;
}
const swapText = (view) => {
  const n = view.history.length;
  return `It was ${nameOf(SEATS[(view.history.at(-1).length ? n - 2 : n - 1) % 3]).toLowerCase()}`;
};

function adviceBlock() {
  if (advice.error) {
    return `<p class="problem" role="alert">${escape(advice.error)}</p><button class="primary" data-act="retry">Try again</button>`;
  }
  if (!advice.ranked) return loadBar(state.role, 'Working out the best move');
  const [best, ...rest] = advice.ranked;
  const sent = alertText();
  const status = glasses.status();
  const caption = { on: { sending: 'Sending to your phone', sent: 'Sent to your phone for your glasses', failed: 'Couldn’t send this to your phone' }[delivery] ?? '' }[status]
    ?? 'What your glasses would show. Alerts are off.';
  return `<section class="best" aria-live="polite">
      <p class="call">${best.cards.length ? 'Play' : 'Pass'}</p>
      ${best.cards.length ? cardRow(best.cards) : ''}
      <p class="odds"><b>${percent(best.win)}</b> estimated chance to win</p>
    </section>
    ${rest.length ? `<h2>Or</h2><div class="others">${rest.slice(0, 3).map((m, i) =>
      `<button data-act="take" data-index="${i + 1}"><span>${escape(describe(m.cards))}</span><b>${percent(m.win)}</b></button>`).join('')}
      <button data-act="choose"><span>I played something else</span></button></div>` : ''}
    <figure class="lens"><div><b>${escape(sent.title)}</b><span>${escape(sent.body)}</span></div>
      <figcaption role="status">${caption}
      ${status === 'on' ? '<button data-act="resend">Send again</button>' : ''}${status === 'off' && !computer.linked ? '<button data-act="allow-glasses">Turn on</button>' : ''}</figcaption></figure>`;
}

function playScreen() {
  const view = derive(state);
  const head = `<header class="bar"><button class="quiet" data-act="new-game">New game</button>
    <button class="quiet" data-act="undo" ${state.past.length ? '' : 'disabled'}>Undo</button></header>${seatStrip(view)}`;
  if (view.winner) {
    const won = view.winner === state.role || (view.winner !== 'landlord' && state.role !== 'landlord');
    return `${head}<section class="best"><p class="call">${won ? 'You won' : 'You lost'}</p>
      <p class="odds">${nameOf(view.winner)} went out first.</p></section>
      <button class="primary" data-act="new-game">New game</button>`;
  }
  const mine = view.turn === view.role;
  if (mine && !choosing) {
    return `${head}<h1>Your turn</h1>${toBeatLine(view)}${adviceBlock()}${view.history.length ? roundLine(view) : ''}
      <div class="actions sticky">${photoButton('Photo on my next turn', 'primary')}
        <button class="quiet" data-act="take" data-index="0" ${advice.ranked ? '' : 'disabled'}>Enter plays by hand</button></div>`;
  }

  const available = count(mine ? view.mine : view.unseen);
  const canPass = view.toBeat.length > 0;
  return `${head}<h1>${mine ? 'What did you play?' : `${nameOf(view.turn)}: what did they play?`}</h1>${view.history.length ? toBeatLine(view) : ''}
    ${note ? `<p class="problem" role="alert">${escape(note)}</p>` : ''}
    ${keypad((rank) => available.get(rank) ?? 0)}
    <div class="actions sticky">
      ${tray.length || !canPass
        ? `<button class="primary" data-act="enter" ${tray.length ? '' : 'disabled'}>${tray.length ? `Played ${escape(describe(tray))}` : 'Pick the cards'}</button>`
        : '<button class="primary" data-act="pass">Passed</button>'}
      ${mine ? '<button class="quiet" data-act="unchoose">Back</button>' : photoButton('Photo on my turn', 'quiet')}
    </div>`;
}

function scanScreen() {
  return `<header class="bar"><button class="quiet" data-act="scan-cancel">Cancel</button><h1>${scan.live ? 'Scan your hand' : 'Reading your photo'}</h1></header>
    <div class="finder"><video playsinline muted></video><div class="marks"></div>
      <div class="wait">${loadBar('detector', scan.live ? 'Getting the card reader' : 'Reading the cards')}</div></div>
    ${scan.live ? '<p class="hint">Fan the cards so every corner shows, and fill the picture.</p>' : ''}
    <div class="found" aria-live="polite"></div>
    <div class="actions sticky">
      ${scan.live ? '<button class="primary" data-act="scan-use" disabled>Looking for cards</button><button class="quiet" data-act="scan-clear">Start over</button>' : ''}
      ${photoButton(scan.live ? 'Use a photo' : 'Take another', 'quiet', scan.purpose)}
    </div>`;
}

function render() {
  const focused = document.activeElement?.dataset ?? {};
  const screens = { setup: setupScreen, hand: handScreen, play: playScreen, scan: scanScreen };
  app.className = scan ? 'scan' : state.screen;
  app.innerHTML = screens[scan ? 'scan' : state.screen]();
  if (focused.act) {
    const match = Object.entries(focused).map(([k, v]) => `[data-${k}="${v}"]`).join('');
    app.querySelector(match)?.focus({ preventScroll: true });
  }
  if (!scan && state.screen === 'play') advise();
}

// ---- Best move ------------------------------------------------------------------

/** The best move as the glasses show it, with what it beats so a misread stands out. */
const alertText = () => glasses.message(advice.ranked, derive(state).toBeat, state.unsure);

async function advise() {
  const view = derive(state);
  if (view.winner || view.turn !== view.role) return;
  const key = JSON.stringify([state.role, state.hand, state.history]);
  if (advice.key === key) return;
  advice = { key, ranked: null, error: null };
  try {
    const ranked = await ask('rate', { view });
    if (advice.key !== key) return; // an undo or a new game overtook this answer
    advice.ranked = ranked;
    notify(alertText());
  } catch (error) {
    if (advice.key !== key) return;
    advice.error = `Couldn’t work out a move. ${error.message}`;
  }
  render();
}

/** Sends an alert if they are on, and shows how it went. */
async function notify(message) {
  if (glasses.status() !== 'on') return;
  delivery = 'sending';
  try {
    await glasses.send(message);
    delivery = 'sent';
  } catch { delivery = 'failed'; }
  if (!scan) render();
}

/** Moves the game on, keeping the version before it for undo. */
function advance(change) {
  const { history, codes, known } = state;
  state = { ...state, games: null, unsure: false, past: [...state.past, { history, codes, known }].slice(-60), ...change };
}

function play(cards) {
  const view = derive(state);
  const problem = problemWith(view, cards);
  if (problem) { note = problem; render(); return; }
  if (view.turn === view.role) glasses.clear().catch(() => {});
  advance({ history: [...state.history, sorted(cards)] });
  resetEntry();
  if (guesses.length) tray = [...guesses.shift()];
  save();
  render();
  scrollTo(0, 0);
}

function resetEntry() {
  tray = [];
  choosing = false;
  note = '';
}

/** Starts play with the hand in the tray. */
function startGame() {
  const player = { role: state.role, hand: sorted(tray) };
  const start = readOpening(player, opening);
  const table = opening.map((c) => c.code);
  state = {
    ...FRESH, ...player, screen: 'play', codes: codesFor(player.hand, trayCodes), known: [...new Set(table)],
    history: start?.history ?? [], games: start?.games ?? null, unsure: start?.unsure ?? false,
  };
  advice = { key: null };
  delivery = null;
  guesses = [];
  resetEntry();
  save();
  keepAwake();
  render();
  scrollTo(0, 0);
  ask('load', { name: state.role }).catch(() => {}); // ready before my first turn; advise() reports failures
}

// ---- Scanning ---------------------------------------------------------------------

/** Reads my hand from the live camera, frame by frame. */
async function startScan() {
  const current = { purpose: 'turn', tally: new Tally(), stop: () => {}, live: true, open: true };
  scan = current;
  render();
  const video = app.querySelector('video');
  try {
    const stop = await openCamera(video);
    if (!current.open) return stop();
    current.stop = stop;
  } catch (error) {
    if (!current.open) return;
    const why = error.name === 'NotAllowedError' ? 'Camera access is blocked. Allow it in your browser’s site settings, or use a photo.'
      : `No camera to use. ${error.message} You can use a photo instead.`;
    app.querySelector('.wait').innerHTML = `<p class="problem" role="alert">${escape(why)}</p>`;
    return;
  }
  while (current.open) {
    try {
      const image = await centreSquare(video);
      const corners = await ask('read', { image }, [image]);
      if (!current.open) return;
      current.tally.add(corners);
      showScan(corners);
    } catch (error) {
      if (!current.open) return;
      current.stop();
      showScanProblem(error);
      return;
    }
  }
}

function endScan() {
  scan.open = false;
  scan.stop();
  scan = null;
}

function showScanProblem(error) {
  const wait = app.querySelector('.wait');
  wait.hidden = false;
  wait.innerHTML = `<p class="problem" role="alert">${escape(error.message)}</p>`;
}

function showMarks(corners) {
  app.querySelector('.marks').innerHTML = corners.map((c) =>
    `<i style="left:${c.x * 100}%;top:${c.y * 100}%;width:${c.w * 100}%;height:${c.h * 100}%"></i>`).join('');
}

function showScan(corners) {
  app.querySelector('.wait').hidden = true;
  showMarks(corners);
  const { cards } = scan.tally;
  app.querySelector('.found').innerHTML = cards.map((c) => cardFace(c)).join('');
  const button = app.querySelector('[data-act="scan-use"]');
  button.disabled = cards.length === 0;
  button.textContent = cards.length ? `Use ${cards.length} of ${handSize(state.role)} cards` : 'Looking for cards';
}

/**
 * Reads a photo and goes straight on to the next move. `retake` replaces the last
 * photo instead of adding a turn.
 */
async function readPhoto(file, purpose) {
  if (scan) endScan(); // stops the live camera: the photo is the only source now
  const current = { purpose, stop: () => {}, live: false, open: true };
  scan = current;
  note = '';
  render();
  try {
    const { image, picture } = await wholePicture(file);
    const preview = document.createElement('canvas');
    preview.width = image.width;
    preview.height = image.height;
    preview.getContext('2d').drawImage(image, 0, 0);
    if (scan !== current) return;
    app.querySelector('video').replaceWith(preview);
    let corners = null;
    if (computer.linked) {
      corners = await computer.readPicture(file).catch((error) => {
        note = `That photo wasn’t saved on your computer. ${error.message}`;
        return null;
      });
      if (scan !== current) return;
      if (!corners) app.querySelector('.wait').insertAdjacentHTML('beforeend', '<p class="hint">Your phone is reading this one, which is slower. Keep the page with the QR code open on your computer.</p>');
    }
    corners ??= await ask('read', { image, picture }, [image]);
    if (scan !== current) return;
    showMarks(corners);
    if (!corners.length) throw new Error('No cards found. Get closer, with the corners in view.');
    state.screen === 'play' ? usePhoto(corners, purpose) : useHand(corners);
  } catch (error) {
    if (scan !== current) return;
    showScanProblem(error);
    if (state.screen === 'play') notify({ title: 'TAKE ANOTHER PHOTO', body: error.message });
  }
}

/** The first photo. All later advice rests on this hand, so it gets one check by eye. */
function useHand(corners) {
  const { hand, codes, table } = readHand(state.role, corners);
  endScan();
  resetEntry();
  tray = hand;
  trayCodes = codes;
  opening = table;
  const need = handSize(state.role);
  state.screen = 'hand';
  if (hand.length < need) note = `The photo shows ${hand.length} of your ${need} cards. Add the rest below, or take another.`;
  if (hand.length > need) note = `The photo shows ${hand.length} cards, but you should have ${need}. Take out the wrong ones.`;
  render();
}

/** Every later photo: works out the round since my last turn. */
function usePhoto(corners, purpose) {
  const base = purpose === 'retake' && state.past.length
    ? { ...state, ...state.past.at(-1), games: null, past: state.past.slice(0, -1) } : state;
  // If some plays were entered by hand, start from my last turn all the same.
  let turn = base.history.length;
  while (turn > 0 && SEATS[turn % 3] !== base.role) turn--;
  const atMyTurn = turn === base.history.length;
  const mine = SEATS[turn % 3] === base.role;
  if (!mine) { // the photo of my hand didn't show what was played before me
    const table = corners.filter((c) => !base.codes.includes(c.code));
    const start = readOpening({ role: base.role, hand: base.hand }, table);
    if (!start) throw new Error('Can’t see what was played before you. Get those cards in the picture too, or enter them by hand.');
    showRound(base, { ...start, codes: base.codes, known: [...new Set(table.map((c) => c.code))] });
    return;
  }
  const advised = atMyTurn ? (purpose === 'retake' ? state.history[turn] : advice.ranked?.[0].cards) : base.history[turn];
  const read = readTurn({ role: base.role, hand: base.hand }, {
    games: (atMyTurn && base.games) || [{ history: base.history.slice(0, turn), cost: 0 }],
    codes: base.codes,
    known: base.known,
    advised: advised ?? [],
  }, corners);
  if (!read) throw new Error('This photo doesn’t fit the game so far. Take another, or cancel and enter the plays by hand.');
  if (read.same && atMyTurn) {
    endScan();
    note = 'Nothing has changed since your last photo, so it’s still the same turn.';
    if (purpose !== 'retake') notify(alertText());
    render();
    return;
  }
  showRound(base, read);
}

/** Moves on to my turn with what a photo showed. */
function showRound(base, { history, games, codes, known, unsure }) {
  const unsaved = note;
  endScan();
  resetEntry();
  note = unsaved;
  guesses = [];
  state = base;
  advance({ history, games, codes, known, unsure });
  save();
  render();
  scrollTo(0, 0);
}

function useScan() {
  const { cards, codes } = scan.tally;
  endScan();
  resetEntry();
  tray = cards;
  trayCodes = codes;
  opening = [];
  state.screen = 'hand';
  render();
}

// ---- Buttons ------------------------------------------------------------------------

const actions = {
  'scan-hand': startScan,
  'type-hand': () => { resetEntry(); trayCodes = []; opening = []; state.screen = 'hand'; render(); },
  'scan-use': useScan,
  'scan-cancel': () => { endScan(); render(); },
  'scan-clear': () => { scan.tally = new Tally(); showScan([]); },
  home: () => { resetEntry(); state.screen = 'setup'; render(); },
  add: ({ card }) => { tray.push(Number(card)); note = ''; render(); },
  drop: ({ card }) => { tray = subtract(tray, [Number(card)]); note = ''; render(); },
  start: startGame,
  take: ({ index }) => play(advice.ranked[index].cards),
  choose: () => { choosing = true; render(); },
  unchoose: () => { resetEntry(); guesses = []; render(); },
  swap: () => { advance({ history: swapped() }); resetEntry(); save(); render(); },
  /** Steps back to my last turn and goes through the round by hand, starting from what the photo said. */
  fix: () => {
    let turn = state.history.length - 1;
    while (turn > 0 && SEATS[turn % 3] !== state.role) turn--;
    const plays = state.history.slice(turn);
    advance({ history: state.history.slice(0, turn) });
    resetEntry();
    [tray, ...guesses] = [[...plays[0]], ...plays.slice(1)];
    choosing = SEATS[turn % 3] === state.role;
    render();
    scrollTo(0, 0);
  },
  enter: () => play(tray),
  pass: () => play([]),
  retry: () => { advice = { key: null }; render(); },
  undo: () => {
    state = { ...state, games: null, unsure: false, ...state.past.at(-1), past: state.past.slice(0, -1) };
    guesses = [];
    resetEntry();
    save();
    render();
  },
  'new-game': () => {
    if (!derive(state).winner && state.history.length && !confirm('Drop this game and start a new one?')) return;
    glasses.clear().catch(() => {});
    state = { ...FRESH, role: state.role };
    resetEntry();
    save();
    render();
  },
  'allow-glasses': async () => {
    note = '';
    try { await glasses.turnOn(); } catch (error) { note = error.message; }
    render();
    if (advice.ranked && state.screen === 'play') notify(alertText());
  },
  'unlink-glasses': () => { glasses.turnOff(); delivery = null; render(); },
  'test-glasses': () => { notify({ title: 'PLAY 7 7 7 + 4', body: 'Beats 5 5 5 + 3 · win 72%' }); render(); },
  resend: () => { notify(alertText()); render(); },
};

app.addEventListener('click', (event) => {
  const button = event.target.closest('[data-act]');
  if (button) actions[button.dataset.act](button.dataset);
});
app.addEventListener('change', ({ target }) => {
  if (target.name === 'role') { state.role = target.value; save(); }
  if (target.type === 'file' && target.files[0]) readPhoto(target.files[0], target.dataset.purpose);
});

// ---- Start ----------------------------------------------------------------------------

async function keepAwake() {
  try { await navigator.wakeLock?.request('screen'); } catch { /* low battery can refuse; not essential */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.screen === 'play') keepAwake();
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => {
    // One reload lets the service worker switch on multi-core mode. Only on the
    // first screen, so it never interrupts anything.
    const tried = sessionStorage.getItem('isolated');
    if (!crossOriginIsolated && !tried && state.screen === 'setup' && !scan) {
      sessionStorage.setItem('isolated', '1');
      location.reload();
    }
  }).catch(() => {});
}
computer.alertAddress.then((address) => { alertAddress = address; if (address && state.screen === 'setup' && !scan) render(); });
if (state.screen === 'play') keepAwake();
if (state.screen === 'hand') state.screen = 'setup'; // a half-entered hand isn't kept
render();
