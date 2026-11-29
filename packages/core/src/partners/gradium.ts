import { get as httpsGet } from "node:https";

/** Gradium voice API over plain REST (docs.gradium.ai). Keys stay on the server. */
const base = () => (process.env.GRADIUM_BASE_URL || "https://eu.api.gradium.ai/api").replace(/\/$/, "");
export const gradiumConfigured = () => Boolean(process.env.GRADIUM_API_KEY);

function headers(contentType: string) {
  const key = process.env.GRADIUM_API_KEY;
  if (!key) throw new Error("GRADIUM_API_KEY is not set");
  return { "x-api-key": key, "Content-Type": contentType };
}

export type SpokenSegment = { startSeconds: number; text: string };

/** The speech-to-text response is NDJSON: text messages with a start time, or an error that ends the stream. */
export function parseAsrStream(body: string): SpokenSegment[] {
  const out: SpokenSegment[] = [];
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line) as { type: string; text?: string; start_s?: number; message?: string };
    if (msg.type === "error") throw new Error(`Gradium speech-to-text: ${msg.message ?? "unknown error"}`);
    if (msg.type === "text" && msg.text?.trim()) out.push({ startSeconds: msg.start_s ?? 0, text: msg.text.trim() });
  }
  return out;
}

/** Transcribe a complete WAV recording. */
export async function transcribeWav(wav: Uint8Array<ArrayBuffer>, language = process.env.GRADIUM_LANGUAGE || "en"): Promise<SpokenSegment[]> {
  const query = new URLSearchParams({ input_format: "wav", json_config: JSON.stringify({ language }) });
  const res = await fetch(`${base()}/speech/asr?${query}`, {
    method: "POST", headers: headers("audio/wav"), body: wav, signal: AbortSignal.timeout(90_000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Gradium speech-to-text failed (${res.status}): ${body.slice(0, 200)}`);
  return parseAsrStream(body);
}

/** fetch() shares connections, so when one hangs, every retry hangs with it. This opens a new one each time. */
function getFresh(url: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpsGet(url, { agent: false, headers, signal: AbortSignal.timeout(5000) }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (part: string) => (text += part));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}

/** Usually takes 0.1 seconds, but a request can hang. Someone is already talking, so start another one and use the first answer. */
export async function firstOf<T>(attempts: number, delayMs: number, run: () => Promise<T>): Promise<T> {
  let isDone = false;
  const tries = Array.from({ length: attempts }, async (_, i) => {
    if (i) await new Promise((r) => setTimeout(r, i * delayMs));
    if (isDone) throw new Error("Not needed any more");
    return run();
  });
  try {
    return await Promise.any(tries);
  } catch (err) {
    throw err instanceof AggregateError ? err.errors[0] : err;
  } finally {
    isDone = true;
  }
}

/**
 * Lets a phone connect to live speech-to-text itself. The token works once and expires within seconds, so the API key
 * stays on the server.
 */
export async function liveSpeechUrl(): Promise<string> {
  const token = await firstOf(3, 1500, async () => {
    const { status, text } = await getFresh(`${base()}/api-keys/token`, headers("application/json"));
    const token = status === 200 ? (JSON.parse(text) as { token?: string }).token : undefined;
    if (!token) throw new Error(`Gradium token failed (${status})`);
    return token;
  });
  return `${base().replace(/^http/, "ws")}/speech/asr?token=${encodeURIComponent(token)}`;
}

/** Speak a short text. Returns WAV bytes. */
export async function synthesizeWav(text: string, voiceId = process.env.GRADIUM_VOICE_ID || "So1JQqkLvBzUhTIP"): Promise<ArrayBuffer> {
  const res = await fetch(`${base()}/speech/tts`, {
    method: "POST",
    headers: headers("application/json"),
    body: JSON.stringify({ text, voice_id: voiceId, output_format: "wav", only_audio: true }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Gradium text-to-speech failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return res.arrayBuffer();
}
