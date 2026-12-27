// RayNeo iO glasses have no public developer kit, but they do show phone
// notifications. So the glasses screen is a notification: a short title with the
// move, and one line of detail. The glasses decide the font and layout.
//
// A plain-http page can't raise notifications itself, so when the app comes from
// landlord.py the computer sends them through the ntfy app. On an https website
// the browser does it.
import { describe } from './rules.js';
import * as computer from './computer.js';

const LINKED_KEY = 'landlord-coach-glasses';

/** The move, what it has to beat (so a misread photo stands out), and the runner-up. */
export function message(ranked, toBeat = [], unsure = false) {
  const [best, next] = ranked;
  const percent = (m) => `${Math.round(m.win * 100)}%`;
  const title = best.cards.length ? `PLAY ${describe(best.cards)}` : 'PASS';
  const parts = [toBeat.length ? `${best.cards.length ? 'Beats' : 'On'} ${describe(toBeat)}` : 'You lead', `win ${percent(best)}`];
  if (unsure) parts.unshift('Check phone');
  else if (next) parts.push(`or ${describe(next.cards)} (${percent(next)})`);
  return { title, body: parts.join(' · ') };
}

/** Android's ntfy app opens from a link; on an iPhone the topic has to be typed in. */
export const opensNtfy = !/iPhone|iPad/.test(navigator.userAgent);

/** 'on', 'off' (can be turned on), 'denied' or 'unsupported'. */
export function status() {
  if (computer.linked) {
    try { return localStorage.getItem(LINKED_KEY) ? 'on' : 'off'; } catch { return 'off'; }
  }
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
  return { granted: 'on', default: 'off', denied: 'denied' }[Notification.permission];
}

export async function turnOn() {
  if (!computer.linked) return Notification.requestPermission();
  const address = await computer.alertAddress;
  if (!address) throw new Error('The computer did not answer. Is landlord.py still running?');
  localStorage.setItem(LINKED_KEY, '1');
  if (opensNtfy) location.href = `ntfy://${address.server}/${address.topic}?display=Landlord+coach`;
}

export function turnOff() {
  localStorage.removeItem(LINKED_KEY);
}

const registration = () => (status() === 'on' && !computer.linked ? navigator.serviceWorker.ready : null);

/** Takes the last move down once it is played, where the browser can. */
export async function clear() {
  const worker = await registration();
  for (const shown of (await worker?.getNotifications()) ?? []) shown.close();
}

export async function send({ title, body }) {
  if (status() !== 'on') return;
  if (computer.linked) {
    await computer.sendAlert({ title, body });
    return;
  }
  await clear();
  // A fresh tag each time: reusing one updates the old alert quietly, and the
  // glasses may not show an update as new.
  await (await registration()).showNotification(title, { body, tag: `move-${Date.now()}`, icon: 'icons/icon-192.png' });
}
