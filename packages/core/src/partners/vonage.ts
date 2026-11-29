/** Vonage Verify v2: sends a one-time code by SMS and checks it. Vonage creates the code, so we never see or store it. */
const BASE = "https://api.nexmo.com/v2/verify";
export const vonageConfigured = () => Boolean(process.env.VONAGE_API_KEY && process.env.VONAGE_API_SECRET);

async function call(method: string, path: string, body?: object) {
  const auth = Buffer.from(`${process.env.VONAGE_API_KEY}:${process.env.VONAGE_API_SECRET}`).toString("base64");
  const res = await fetch(`${BASE}${path}`, {
    method, headers: { Authorization: `Basic ${auth}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { request_id?: string; status?: string; title?: string };
  return { status: res.status, json };
}

export type CodeResult = "ok" | "wrong" | "expired";
export interface SmsVerifier {
  /** Returns the id of the verification. `phone` is in E.164 format without "+". */
  start(phone: string): Promise<string>;
  check(id: string, code: string): Promise<CodeResult>;
  cancel(id: string): Promise<void>;
}

export const vonage: SmsVerifier = {
  async start(phone) {
    const { status, json } = await call("POST", "/", {
      brand: "Site Visit", code_length: 6, channel_timeout: 300, workflow: [{ channel: "sms", to: phone }],
    });
    // The title explains the problem ("Conflict", "Unauthorized") without repeating the phone number.
    if (status !== 202 || !json.request_id) throw new Error(`Vonage Verify failed (${status} ${json.title ?? ""})`);
    return json.request_id;
  },
  async check(id, code) {
    const { status, json } = await call("POST", `/${encodeURIComponent(id)}`, { code });
    if (status === 200 && json.status === "completed") return "ok";
    if (status === 400) return "wrong";
    if (status === 404 || status === 409 || status === 410) return "expired";
    throw new Error(`Vonage Verify check failed (${status} ${json.title ?? ""})`);
  },
  async cancel(id) {
    await call("DELETE", `/${encodeURIComponent(id)}`);
  },
};
