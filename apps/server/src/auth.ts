import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Db, Sql } from "./db.js";

export type Role = "admin" | "planner" | "field";
export type Actor = { userId: string; orgId: string; name: string; role: Role; deviceId?: string };

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}.${(await scryptAsync(password, salt, 64)).toString("base64url")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt = "", hash = ""] = stored.split(".");
  const expected = Buffer.from(hash, "base64url");
  const actual = await scryptAsync(password, Buffer.from(salt, "base64url"), 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// Checked when the email is unknown, so response times don't reveal which emails exist.
const decoy = hashPassword(newToken());
const ACTOR = `u.id AS "userId", u.org_id AS "orgId", u.name, u.role`;

export const SESSION_HOURS = 12;

export async function login(db: Db, email: string, password: string): Promise<{ token: string; actor: Actor } | undefined> {
  const [user] = await db.query<Actor & { hash: string }>(
    `SELECT ${ACTOR}, u.password_hash AS hash FROM users u WHERE u.email = $1 AND u.password_hash IS NOT NULL AND u.role <> 'field'`,
    [email.trim().toLowerCase()],
  );
  const ok = await verifyPassword(password, user?.hash ?? (await decoy));
  if (!user || !ok) return undefined;
  const token = newToken();
  await db.query("DELETE FROM sessions WHERE expires_at < now()");
  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))", [
    hashToken(token), user.userId, SESSION_HOURS,
  ]);
  const { hash: _, ...actor } = user;
  return { token, actor };
}

export const logout = (db: Db, token: string) => db.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);

export async function sessionActor(db: Db, token: string): Promise<Actor | undefined> {
  return (
    await db.query<Actor>(`SELECT ${ACTOR} FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`, [hashToken(token)])
  )[0];
}

// No 0/O or 1/I. 32^8 combinations, valid for 10 minutes, usable once, behind a rate limit.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const PAIRING_MINUTES = 10;
export const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** A new code replaces the worker's earlier ones. */
export async function createPairingCode(sql: Sql, userId: string): Promise<string> {
  const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  await sql.query("DELETE FROM pairing_codes WHERE user_id = $1 OR expires_at < now()", [userId]);
  await sql.query("INSERT INTO pairing_codes (code_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))", [
    hashToken(code), userId, PAIRING_MINUTES,
  ]);
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export async function pairDevice(db: Db, code: string, deviceName: string): Promise<{ token: string; actor: Actor } | undefined> {
  return db.tx(async (sql) => {
    // Marking the code as used and reading it is one statement, so it can't be used twice.
    const [used] = await sql.query<{ user_id: string }>(
      "UPDATE pairing_codes SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id",
      [hashToken(normalizeCode(code))],
    );
    if (!used) return undefined;
    const token = newToken();
    const [device] = await sql.query<{ id: string }>("INSERT INTO devices (user_id, name, token_hash) VALUES ($1, $2, $3) RETURNING id", [
      used.user_id, deviceName, hashToken(token),
    ]);
    const [actor] = await sql.query<Actor>(`SELECT ${ACTOR} FROM users u WHERE u.id = $1`, [used.user_id]);
    return { token, actor: { ...actor!, deviceId: device!.id } };
  });
}

export async function deviceActor(db: Db, token: string): Promise<Actor | undefined> {
  return (
    await db.query<Actor>(
      `UPDATE devices d SET last_seen_at = now() FROM users u
       WHERE u.id = d.user_id AND d.token_hash = $1 AND d.revoked_at IS NULL RETURNING ${ACTOR}, d.id AS "deviceId"`,
      [hashToken(token)],
    )
  )[0];
}

/** Fixed-window limiter for login and pairing. Kept in memory, so it applies per server process. */
export class RateLimit {
  private hits = new Map<string, { n: number; until: number }>();
  constructor(private max: number, private windowMs: number) {}
  allow(key: string, now = Date.now()): boolean {
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.until < now) this.hits.delete(k);
    const hit = this.hits.get(key);
    if (!hit || hit.until < now) {
      this.hits.set(key, { n: 1, until: now + this.windowMs });
      return true;
    }
    return ++hit.n <= this.max;
  }
}
