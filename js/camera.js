// Feeds square camera frames to the card reader until told to stop.
export async function openCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera access here.');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  video.srcObject = stream;
  await video.play();
  return () => stream.getTracks().forEach((track) => track.stop());
}

/** The centre square of a video or picture: the same part the viewfinder shows. */
export function centreSquare(source) {
  const width = source.videoWidth ?? source.width;
  const height = source.videoHeight ?? source.height;
  const side = Math.min(width, height);
  return createImageBitmap(source, (width - side) / 2, (height - side) / 2, side, side);
}

/** A chosen photo, shrunk to fit a square with nothing cut off, and where in that square it lies. */
export async function wholePicture(file) {
  const photo = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const side = Math.min(3000, Math.max(photo.width, photo.height));
  const scale = side / Math.max(photo.width, photo.height);
  const canvas = new OffscreenCanvas(side, side);
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.fillStyle = '#727272';
  context.fillRect(0, 0, side, side);
  const [w, h] = [photo.width * scale, photo.height * scale];
  context.drawImage(photo, (side - w) / 2, (side - h) / 2, w, h);
  const picture = { x: (side - w) / 2 / side, y: (side - h) / 2 / side, w: w / side, h: h / side };
  return { image: await createImageBitmap(canvas), picture };
}
