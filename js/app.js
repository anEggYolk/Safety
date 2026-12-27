import { RANKS, copiesOf, count, describe, label, sorted, subtract } from './rules.js';
import { SEATS, derive, handSize, problemWith, problemWithHand } from './game.js';
import { Tally } from './vision.js';
import { centreSquare, openCamera, wholePicture } from './camera.js';
import * as computer from './computer.js';
import * as glasses from './glasses.js';

const app = document.getElementById('app');
const SAVE_KEY = 'landlord-coach';
const FRESH = { screen: 'setup', role: 'landlord', hand: [], history: [], seen: [] };

// What survives a reload: the screen, my seat, my hand, the plays, and which
// exact cards the camera has already accounted for.
let state = restore() ?? { ...FRESH };
// What doesn't: cards being entered, the engine's answer, the live scan.
let tray = [];
let trayCodes = [];
let choosing = false; // entering my own play by hand instead of taking a suggestion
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

/** Starts the live camera, or takes one photo where there is none. */
const scanButton = (purpose, text, style) => (liveCamera
  ? `<button class="${style}" data-act="scan-${purpose}">${text}</button>`
  : photoButton(purpose, text, style, 'capture="environment"'));

const photoButton = (purpose, text, style, extra = '') =>
  `<label class="${style} file">${text}<input type="file" accept="image/*" ${extra} data-purpose="${purpose}"></label>`;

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
      ${scanButton('hand', 'Scan my hand', 'primary')}
      <button class="quiet" data-act="type-hand">Type it in</button>
    </div>
    ${glassesPanel()}
    <p class="fine">Play with people who know you’re using this. Against anyone who doesn’t, it’s cheating.</p>`;
}

function handScreen() {
  const need = handSize(state.role);
  const problem = problemWithHand(state.role, tray);
  const jokers = tray.some((c) => c >= 20) || tray.length >= need ? '' : '<p class="tip">The camera can’t read jokers. If you hold one, tap it below.</p>';
  return `<header class="bar"><button class="quiet" data-act="home">Back</button><h1>Your hand</h1><output>${tray.length} of ${need}</output></header>
    ${jokers}${keypad((rank) => (tray.length >= need ? count(tray).get(rank) ?? 0 : copiesOf(rank)))}
    <div class="actions sticky">
      <button class="primary" data-act="start" ${problem ? 'disabled' : ''}>${problem ?? 'Start playing'}</button>
      ${scanButton('hand', 'Scan again', 'quiet')}
    </div>`;
}

function seatStrip(view) {
  return `<ol class="strip">${SEATS.map((seat) => `<li class="${view.turn === seat && !view.winner ? 'now' : ''}">
    <span>${nameOf(seat)}</span><b>${view.left[seat]}</b></li>`).join('')}</ol>`;
}

function lastPlayLine(view) {
  if (!view.history.length) return '';
  const seat = SEATS[(view.history.length - 1) % 3];
  const beat = view.toBeat.length
    ? `<p class="beat">To beat ${cardRow(view.toBeat)}</p>`
    : '<p class="beat">Everyone passed, so any play is allowed.</p>';
  const passed = view.history.at(-1).length ? '' : `<p class="hint">${nameOf(seat)} passed.</p>`;
  return passed + beat;
}

function adviceBlock() {
  if (advice.error) {
    return `<p class="problem" role="alert">${escape(advice.error)}</p><button class="primary" data-act="retry">Try again</button>`;
  }
  if (!advice.ranked) return loadBar(state.role, 'Working out the best move');
  const [best, ...rest] = advice.ranked;
  const sent = glasses.message(advice.ranked);
  const status = glasses.status();
  const caption = { on: { sending: 'Sending to your phone', sent: 'Sent to your phone for your glasses', failed: 'Couldn’t send this to your phone' }[delivery] ?? '' }[status]
    ?? 'What your glasses would show. Alerts are off.';
  return `<section class="best" aria-live="polite">
      <p class="call">${best.cards.length ? 'Play' : 'Pass'}</p>
      ${best.cards.length ? cardRow(best.cards) : ''}
      <p class="odds"><b>${percent(best.win)}</b> estimated chance to win</p>
    </section>
    <button class="primary" data-act="take" data-index="0">${best.cards.length ? 'I played this' : 'I passed'}</button>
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
    <button class="quiet" data-act="undo" ${state.history.length ? '' : 'disabled'}>Undo</button></header>${seatStrip(view)}`;
  if (view.winner) {
    const won = view.winner === state.role || (view.winner !== 'landlord' && state.role !== 'landlord');
    return `${head}<section class="best"><p class="call">${won ? 'You won' : 'You lost'}</p>
      <p class="odds">${nameOf(view.winner)} went out first.</p></section>
      <button class="primary" data-act="new-game">New game</button>`;
  }
  const mine = view.turn === view.role;
  if (mine && !choosing) return `${head}<h1>Your turn</h1>${lastPlayLine(view)}${adviceBlock()}`;

  const available = count(mine ? view.mine : view.unseen);
  const canPass = view.toBeat.length > 0;
  return `${head}<h1>${mine ? 'What did you play?' : `${nameOf(view.turn)}: what did they play?`}</h1>${lastPlayLine(view)}
    ${note ? `<p class="problem" role="alert">${escape(note)}</p>` : ''}
    ${keypad((rank) => available.get(rank) ?? 0)}
    <div class="actions sticky">
      ${tray.length || !canPass
        ? `<button class="primary" data-act="enter" ${tray.length ? '' : 'disabled'}>${tray.length ? `Played ${escape(describe(tray))}` : 'Pick the cards'}</button>`
        : '<button class="primary" data-act="pass">Passed</button>'}
      ${mine ? '<button class="quiet" data-act="unchoose">Back</button>' : scanButton('table', 'Scan', 'quiet')}
    </div>`;
}

function scanScreen() {
  const hand = scan.purpose === 'hand';
  const hint = hand ? 'Fan the cards so every corner shows, and fill the picture.' : 'Show the cards they just put down. Ones already played are ignored.';
  return `<header class="bar"><button class="quiet" data-act="scan-cancel">Cancel</button><h1>${hand ? 'Scan your hand' : 'Scan their play'}</h1></header>
    <div class="finder"><video playsinline muted></video><div class="marks"></div>
      <div class="wait">${loadBar('detector', scan.live ? 'Getting the card reader' : 'Reading the cards')}</div></div>
    <p class="hint">${hint}</p>
    <p class="hint saved" role="status" hidden></p>
    <div class="found" aria-live="polite"></div>
    <div class="actions sticky">
      <button class="primary" data-act="scan-use" disabled>Looking for cards</button>
      ${scan.live ? `<button class="quiet" data-act="scan-clear">Start over</button>${photoButton(scan.purpose, 'Use a photo', 'quiet')}`
        : photoButton(scan.purpose, 'Take another', 'quiet', liveCamera ? '' : 'capture="environment"')}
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
    notify(glasses.message(ranked));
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

function play(cards, codes = []) {
  const view = derive(state);
  const problem = problemWith(view, cards);
  if (problem) { note = problem; render(); return; }
  if (view.turn === view.role) glasses.clear().catch(() => {});
  state.history = [...state.history, sorted(cards)];
  state.seen = [...new Set([...state.seen, ...codes])];
  resetEntry();
  save();
  render();
  scrollTo(0, 0);
}

function resetEntry() {
  tray = [];
  trayCodes = [];
  choosing = false;
  note = '';
}

// ---- Scanning ---------------------------------------------------------------------

async function startScan(purpose) {
  const current = { purpose, tally: null, stop: () => {}, live: true, open: true };
  scan = current;
  clearTally();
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

function clearTally(needed = 2) {
  scan.tally = new Tally({ ignore: scan.purpose === 'table' ? state.seen : [], needed });
}

function endScan() {
  scan.open = false;
  scan.stop();
  scan = null;
}

function showScanProblem(error) {
  const wait = app.querySelector('.wait');
  wait.hidden = false;
  wait.innerHTML = `<p class="problem" role="alert">Couldn’t read the cards. ${escape(error.message)}</p>`;
}

function showScan(corners) {
  app.querySelector('.wait').hidden = true;
  app.querySelector('.marks').innerHTML = corners.map((c) => {
    const style = `left:${c.x * 100}%;top:${c.y * 100}%;width:${c.w * 100}%;height:${c.h * 100}%`;
    return `<i class="${scan.tally.ignore.has(c.code) ? 'known' : ''}" style="${style}"></i>`;
  }).join('');
  const { cards } = scan.tally;
  app.querySelector('.found').innerHTML = cards.map((c) => cardFace(c)).join('');
  const button = app.querySelector('[data-act="scan-use"]');
  button.disabled = cards.length === 0;
  const need = scan.purpose === 'hand' ? ` of ${handSize(state.role)}` : '';
  button.textContent = cards.length ? `Use ${cards.length}${need} cards` : 'Looking for cards';
}

async function readPhoto(file, purpose) {
  if (scan) endScan(); // stops the live camera: the photo is the only source now
  else if (purpose === 'hand') resetEntry();
  const current = { purpose, tally: null, stop: () => {}, live: false, open: true };
  scan = current;
  clearTally(1);
  render();
  if (computer.linked) {
    computer.savePicture(file, purpose).then(() => 'Saved on your computer.', (error) => `Not saved on your computer. ${error.message}`)
      .then((text) => {
        const line = scan === current && app.querySelector('.saved');
        if (line) { line.textContent = text; line.hidden = false; }
      });
  }
  try {
    const image = await wholePicture(file);
    const preview = document.createElement('canvas');
    preview.width = image.width;
    preview.height = image.height;
    preview.getContext('2d').drawImage(image, 0, 0);
    if (scan !== current) return;
    app.querySelector('video').replaceWith(preview);
    const corners = await ask('read', { image, photo: true }, [image]);
    if (scan !== current) return;
    current.tally.add(corners);
    showScan(corners);
    if (!current.tally.cards.length) showScanProblem(new Error('No new cards found. Get closer, with the corners in view.'));
  } catch (error) {
    if (scan === current) showScanProblem(error);
  }
}

function useScan() {
  const { purpose, tally } = scan;
  const { cards, codes } = tally;
  endScan();
  if (purpose === 'hand') {
    tray = cards;
    trayCodes = codes;
    state.screen = 'hand';
  } else {
    // Never offer more of a rank than can still be out there.
    const room = count(derive(state).unseen);
    tray = [];
    for (const card of cards) if ((count(tray).get(card) ?? 0) < (room.get(card) ?? 0)) tray.push(card);
    trayCodes = codes;
  }
  render();
}

// ---- Buttons ------------------------------------------------------------------------

const actions = {
  'scan-hand': () => { resetEntry(); startScan('hand'); },
  'type-hand': () => { resetEntry(); state.screen = 'hand'; render(); },
  'scan-table': () => { note = ''; startScan('table'); },
  'scan-use': useScan,
  'scan-cancel': () => { endScan(); render(); },
  'scan-clear': () => { clearTally(scan.tally.needed); showScan([]); },
  home: () => { resetEntry(); state.screen = 'setup'; render(); },
  add: ({ card }) => { tray.push(Number(card)); note = ''; render(); },
  drop: ({ card }) => { tray = subtract(tray, [Number(card)]); note = ''; render(); },
  start: () => {
    state = { ...state, screen: 'play', hand: sorted(tray), history: [], seen: trayCodes };
    advice = { key: null };
    delivery = null;
    resetEntry();
    save();
    keepAwake();
    render();
    ask('load', { name: state.role }).catch(() => {}); // ready before my first turn; advise() reports failures
  },
  take: ({ index }) => play(advice.ranked[index].cards),
  choose: () => { choosing = true; render(); },
  unchoose: () => { resetEntry(); render(); },
  enter: () => play(tray, trayCodes),
  pass: () => play([]),
  retry: () => { advice = { key: null }; render(); },
  undo: () => { state.history = state.history.slice(0, -1); resetEntry(); save(); render(); },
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
    if (advice.ranked && state.screen === 'play') notify(glasses.message(advice.ranked));
  },
  'unlink-glasses': () => { glasses.turnOff(); delivery = null; render(); },
  'test-glasses': () => { notify({ title: 'PLAY 7 7 7 + 4', body: 'Win 72% · or 5 5 (68%)' }); render(); },
  resend: () => { notify(glasses.message(advice.ranked)); render(); },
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
