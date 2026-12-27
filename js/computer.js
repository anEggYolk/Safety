// Talks to landlord.py when the page was opened from its QR code. The code in the
// address (?k=...) proves this phone was the one that scanned it.
const key = new URLSearchParams(globalThis.location?.search).get('k');
export const linked = Boolean(key);

async function post(path, body, headers = {}) {
  const response = await fetch(path, { method: 'POST', body, headers: { 'X-Key': key, ...headers } });
  if (!response.ok) throw new Error((await response.text()) || `Error ${response.status}`);
  return response.json();
}

/**
 * Copies a photo to the pictures folder on the computer. Returns the corners of the
 * cards in it, or null if the computer's page isn't open to read it.
 */
export const readPicture = (file) => post('picture', file).then(({ corners }) => corners);

/** Asks the computer to send a notification to this phone. */
export const sendAlert = (message) => post('alert', JSON.stringify(message), { 'Content-Type': 'application/json' });

/** Where this phone listens for those notifications: { server, topic }. */
export const alertAddress = linked ? post('address').catch(() => null) : Promise.resolve(null);
