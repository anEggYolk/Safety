// The trained models are listed in models.json, pinned to one version each.
// Run through landlord.py, they come from that computer, which has already
// checked them. On a website they come from Hugging Face, are checked here, and
// are then kept in the browser for offline use.
const fromComputer = new URL(self.location.href).searchParams.has('computer');
const listing = fetch(new URL('../models.json', import.meta.url)).then((r) => r.json());

const CACHE = 'models-v1';

async function sha256(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function fetchModel(name, onProgress = () => {}) {
  const { url: origin, bytes, sha256: expected } = (await listing)[name];
  const url = fromComputer ? new URL(`../models/${name}.onnx`, import.meta.url).href : origin;
  // Private windows can refuse storage, and plain-http pages don't have it at all.
  const cache = fromComputer ? null : await caches.open(CACHE).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return hit.arrayBuffer();

  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  const data = new Uint8Array(bytes);
  let received = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > bytes) throw new Error('Download was not the expected file');
    data.set(value, received);
    received += value.length;
    onProgress(received / bytes);
  }
  if (received !== bytes) throw new Error('Download was cut short');
  if (!fromComputer && await sha256(data.buffer) !== expected) throw new Error('Download was not the expected file');
  await cache?.put(url, new Response(data.buffer)).catch(() => {}); // full storage only costs a re-download
  return data.buffer;
}
