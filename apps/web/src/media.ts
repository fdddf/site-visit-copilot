const MAX_EDGE = 2048;

/** Shrinks a photo before upload. Re-encoding also strips EXIF data, including the GPS position of the home. */
export async function preparePhoto(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(`${file.name} can't be read as a photo in this browser`);
  });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.88));
  if (!blob) throw new Error(`${file.name} could not be prepared for upload`);
  return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
}

export async function photosForm(files: Iterable<File>, form = new FormData()): Promise<FormData> {
  // One at a time: decoding 40 phone photos at once can exhaust a phone's memory.
  for (const file of files) form.append("photos", await preparePhoto(file));
  return form;
}

const SAMPLE_RATE = 24_000;

/** Browsers record WebM or MP4, the speech API takes WAV: decode, mix to mono, write 16-bit PCM. */
async function toWav(recording: Blob): Promise<Blob> {
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(await recording.arrayBuffer()).finally(() => void ctx.close());
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * SAMPLE_RATE), SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);

  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (at: number, s: string) => [...s].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Blob([view], { type: "audio/wav" });
}

export type Recording = { stop: () => void; wav: Promise<Blob> };

/** Records until stop() is called, or for at most 60 seconds. */
export async function record(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {
    throw new Error("Allow microphone access to record a voice note");
  });
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);
  const stop = () => recorder.state !== "inactive" && recorder.stop();
  const timer = setTimeout(stop, 60_000);
  const wav = new Promise<Blob>((done, fail) => {
    recorder.onstop = () => {
      clearTimeout(timer);
      stream.getTracks().forEach((t) => t.stop());
      toWav(new Blob(chunks, { type: recorder.mimeType })).then(done, () => fail(new Error("The recording could not be read")));
    };
  });
  recorder.start();
  return { stop, wav };
}
