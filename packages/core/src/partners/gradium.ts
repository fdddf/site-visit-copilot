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

/**
 * Lets a phone connect to live speech-to-text itself. The token works once and expires within seconds, so the API key
 * stays on the server.
 */
export async function liveSpeechUrl(): Promise<string> {
  const res = await fetch(`${base()}/api-keys/token`, { headers: headers("application/json"), signal: AbortSignal.timeout(10_000) });
  const { token } = (await res.json().catch(() => ({}))) as { token?: string };
  if (!res.ok || !token) throw new Error(`Gradium token failed (${res.status})`);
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
