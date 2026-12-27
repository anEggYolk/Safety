// Runs on the computer's own page, next to the QR code. It reads the phone's photos
// here, because this page can use every processor core and the phone's can't.
import { wholePicture } from './camera.js';

const line = document.getElementById('reader');
const worker = new Worker(new URL('./worker.js?computer', import.meta.url), { type: 'module' });

const ask = (type, payload, transfer = []) => new Promise((resolve, reject) => {
  worker.onmessage = ({ data }) => {
    if (data.progress) return;
    data.error ? reject(new Error(data.error)) : resolve(data.result);
  };
  worker.onerror = () => reject(new Error('The card reader could not start.'));
  worker.postMessage({ id: 1, type, payload }, transfer);
});

async function read(photo) {
  const { image, picture } = await wholePicture(photo);
  return ask('read', { image, picture }, [image]);
}

async function run() {
  await ask('load', { name: 'detector' });
  line.textContent = 'Ready to read your photos.';
  for (;;) {
    try {
      const response = await fetch('photo', { headers: { 'X-Reader': '1' } });
      if (response.status === 204) continue;
      if (!response.ok) throw new Error(await response.text());
      const started = performance.now();
      const corners = await read(await response.blob()).catch(() => null); // null: the phone tries it instead
      await fetch(`cards?name=${encodeURIComponent(response.headers.get('X-Photo'))}`, {
        method: 'POST', body: JSON.stringify(corners), headers: { 'X-Reader': '1' },
      });
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      line.textContent = corners ? `Read the last photo in ${seconds} seconds.` : 'Couldn’t open the last photo, so your phone is reading it.';
    } catch {
      line.textContent = 'landlord.py has stopped. Run it again, then reload this page.';
      await new Promise((done) => { setTimeout(done, 3000); });
    }
  }
}

run().catch((error) => { line.textContent = `Your phone will read the photos, which is slower. ${error.message}`; });
