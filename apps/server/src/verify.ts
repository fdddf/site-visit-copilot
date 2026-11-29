import { randomBytes } from "node:crypto";
import type { SmsVerifier } from "@svc/core";
import { hashToken } from "./auth.js";
import type { Db } from "./db.js";
import { DomainError } from "./errors.js";

export type Purpose = "login" | "enable" | "disable" | "customer";
type Row = { used_at?: string | null; id: string; phone: string; provider_id: string | null; attempts: number; subject_id: string; purpose: Purpose };

const MINUTES = 5;
const MAX_ATTEMPTS = 3; // Vonage allows three as well
const RESEND_SECONDS = 60; // Vonage only lets us cancel a running verification after 30 seconds
// Codes that were used successfully count less: signing in several times a day is normal.
const MAX_UNUSED_PER_HOUR = 5;
const MAX_PER_HOUR = 15;

/** "+49 170 1234567" or "0049…" → "491701234567". The country code is required: guessing one could text a stranger. */
export function parsePhone(input: string): string {
  const compact = input.replace(/[\s()./-]/g, "");
  const digits = compact.startsWith("+") ? compact.slice(1) : compact.startsWith("00") ? compact.slice(2) : "";
  if (!/^[1-9]\d{7,14}$/.test(digits)) throw new DomainError(400, "Enter the phone number with its country code, for example +49 170 1234567");
  return digits;
}
export const maskPhone = (phone: string) => `•••• ${phone.slice(-3)}`;

/** Text-message codes for signing in and for customers. Limits are stored in the database, so a restart doesn't reset them. */
export class Verifications {
  constructor(private db: Db, private sms: SmsVerifier | undefined) {}
  get available() {
    return this.sms !== undefined;
  }

  /**
   * Sends a code and returns a secret that only the caller's browser knows: the code alone is useless without it.
   * `sent: false` means the message failed. Signing in can then continue with a recovery code.
   */
  async start(purpose: Purpose, subjectId: string, phone: string): Promise<{ challenge: string; sent: boolean }> {
    const challenge = randomBytes(32).toString("base64url");
    // The slot is reserved before the message is sent, so parallel requests can't send more than allowed.
    const { id, previous } = await this.db.tx(async (sql) => {
      await sql.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`verify:${phone}`]);
      const recent = await sql.query<Row & { age: number }>(
        `SELECT *, extract(epoch FROM now() - created_at)::float8 AS age FROM verifications
         WHERE phone = $1 AND created_at > now() - interval '1 hour' ORDER BY created_at DESC`, [phone],
      );
      const last = recent[0]?.used_at ? undefined : recent[0];
      if (recent.length >= MAX_PER_HOUR || recent.filter((r) => !r.used_at).length >= MAX_UNUSED_PER_HOUR)
        throw new DomainError(429, "Too many codes were sent to this number. Please wait an hour.");
      const wait = Math.ceil(RESEND_SECONDS - (last?.age ?? RESEND_SECONDS));
      if (wait > 0) throw new DomainError(429, `A code was just sent. You can ask for a new one in ${wait} seconds.`, { wait });
      await sql.query("UPDATE verifications SET expires_at = now() WHERE subject_id = $1 AND purpose = $2 AND used_at IS NULL", [subjectId, purpose]);
      const [row] = await sql.query<{ id: string }>(
        "INSERT INTO verifications (secret_hash, purpose, subject_id, phone, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5)) RETURNING id",
        [hashToken(challenge), purpose, subjectId, phone, MINUTES],
      );
      return { id: row!.id, previous: last?.provider_id };
    });
    if (!this.sms) return { challenge, sent: false };
    try {
      // Only one verification per number can run at a time.
      if (previous) await this.sms.cancel(previous).catch(() => undefined);
      const providerId = await this.sms.start(phone);
      await this.db.query("UPDATE verifications SET provider_id = $2 WHERE id = $1", [id, providerId]);
      return { challenge, sent: true };
    } catch (err) {
      console.error("[verify]", err instanceof Error ? err.message : err);
      return { challenge, sent: false };
    }
  }

  /** Uses up one attempt before anything is checked. Returns what the challenge was for. */
  async attempt(challenge: string, purposes: Purpose[]): Promise<Row> {
    const [row] = await this.db.query<Row>(
      `UPDATE verifications SET attempts = attempts + 1
       WHERE secret_hash = $1 AND used_at IS NULL AND expires_at > now() AND attempts < $2 AND purpose IN (SELECT jsonb_array_elements_text($3::jsonb))
       RETURNING id, phone, provider_id, attempts, subject_id, purpose`,
      [hashToken(challenge), MAX_ATTEMPTS, JSON.stringify(purposes)],
    );
    if (!row) throw new DomainError(401, "This code has expired. Please ask for a new one.", { expired: true });
    return row;
  }

  async checkCode(row: Row, code: string): Promise<void> {
    if (!this.sms || !row.provider_id) throw new DomainError(503, "Text messages aren't available right now");
    const result = await this.sms.check(row.provider_id, code.replace(/\s/g, "")).catch((err: unknown) => {
      console.error("[verify]", err instanceof Error ? err.message : err);
      throw new DomainError(503, "The code couldn't be checked. Please try again.");
    });
    if (result === "expired" || (result === "wrong" && row.attempts >= MAX_ATTEMPTS)) throw new DomainError(401, "This code has expired. Please ask for a new one.", { expired: true });
    if (result === "wrong") throw new DomainError(401, "That code is wrong. Please check it and try again.");
    await this.finish(row);
  }

  /** A challenge works once, even if two requests arrive together. */
  async finish(row: Row): Promise<void> {
    const used = await this.db.query("UPDATE verifications SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id", [row.id]);
    if (!used.length) throw new DomainError(401, "This code has already been used", { expired: true });
  }
}
