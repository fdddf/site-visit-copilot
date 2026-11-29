import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { promisify } from "node:util";
import type { Db, Sql } from "./db.js";

export type Role = "admin" | "planner" | "field" | "customer" | "integration";
/** Customers and integrations have no user account: userId is empty. A customer only ever acts on one request. */
export type Actor = { userId: string; orgId: string; name: string; role: Role; deviceId?: string; requestId?: string };

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number, options: ScryptOptions) => Promise<Buffer>;
/** OWASP's recommended strength. 128 MB per check is why sign-in attempts are limited. */
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
/** Hashes from before that. They still work and are replaced at the next sign-in. */
const OLD_COST = { N: 2 ** 14, r: 8, p: 1 };
let running: Promise<unknown> = Promise.resolve();
/** One at a time, so many attempts at once can't use up the server's memory. */
function derive(password: string, salt: Buffer, cost: ScryptOptions): Promise<Buffer> {
  const next = running.then(() => scryptAsync(password, salt, 64, cost));
  running = next.catch(() => undefined);
  return next;
}
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `v2.${salt.toString("base64url")}.${(await derive(password, salt, COST)).toString("base64url")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const isOld = !stored.startsWith("v2.");
  const [salt = "", hash = ""] = (isOld ? stored : stored.slice(3)).split(".");
  const expected = Buffer.from(hash, "base64url");
  const actual = await derive(password, Buffer.from(salt, "base64url"), isOld ? OLD_COST : COST);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// Checked when the email is unknown, so response times don't reveal which emails exist.
const decoy = hashPassword(newToken());
const ACTOR = `u.id AS "userId", u.org_id AS "orgId", u.name, u.role`;

export const SESSION_HOURS = 12;

/** Step one: the password. If the user has a phone number, signing in needs a second step. */
export async function checkLogin(db: Db, email: string, password: string): Promise<{ actor: Actor; phone: string | null } | undefined> {
  const [user] = await db.query<Actor & { hash: string; phone: string | null }>(
    `SELECT ${ACTOR}, u.phone, u.password_hash AS hash FROM users u WHERE u.email = $1 AND u.password_hash IS NOT NULL AND u.role <> 'field'`,
    [email.trim().toLowerCase()],
  );
  const ok = await verifyPassword(password, user?.hash ?? (await decoy));
  if (!user || !ok) return undefined;
  if (!user.hash.startsWith("v2.")) await db.query("UPDATE users SET password_hash = $2 WHERE id = $1 AND password_hash = $3", [user.userId, await hashPassword(password), user.hash]);
  const { hash: _, phone, ...actor } = user;
  return { actor, phone };
}

export async function createSession(db: Db, userId: string): Promise<{ token: string; actor: Actor }> {
  const token = newToken();
  await db.query("DELETE FROM sessions WHERE expires_at < now()");
  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))", [
    hashToken(token), userId, SESSION_HOURS,
  ]);
  return { token, actor: (await sessionActor(db, token))! };
}

export async function checkPassword(db: Db, userId: string, password: string): Promise<boolean> {
  const [user] = await db.query<{ hash: string | null }>("SELECT password_hash AS hash FROM users WHERE id = $1", [userId]);
  return verifyPassword(password, user?.hash ?? (await decoy));
}

/** For when the phone is lost or text messages don't arrive. Each code works once. */
export async function createRecoveryCodes(sql: Sql, userId: string): Promise<string[]> {
  const codes = Array.from({ length: 6 }, () => Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(""));
  await sql.query("UPDATE users SET recovery_hashes = $2 WHERE id = $1", [userId, JSON.stringify(codes.map(hashToken))]);
  return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
}
export async function useRecoveryCode(db: Db, userId: string, code: string): Promise<boolean> {
  const hash = hashToken(normalizeCode(code));
  // Removing the code and checking it is one statement.
  return (await db.query("UPDATE users SET recovery_hashes = recovery_hashes - $2::text WHERE id = $1 AND recovery_hashes ? $2::text RETURNING id", [userId, hash])).length > 0;
}

export const logout = (db: Db, token: string) => db.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);

export async function sessionActor(db: Db, token: string): Promise<Actor | undefined> {
  return (
    await db.query<Actor>(`SELECT ${ACTOR} FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`, [hashToken(token)])
  )[0];
}

// No 0/O or 1/I. 32^12 combinations (too many to guess even from the stored hash), valid for 10 minutes, usable once, behind a rate limit.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const PAIRING_MINUTES = 10;
export const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** A new code replaces the worker's earlier ones. */
export async function createPairingCode(sql: Sql, userId: string): Promise<string> {
  const code = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  await sql.query("DELETE FROM pairing_codes WHERE user_id = $1 OR expires_at < now()", [userId]);
  await sql.query("INSERT INTO pairing_codes (code_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))", [
    hashToken(code), userId, PAIRING_MINUTES,
  ]);
  return code.match(/.{4}/g)!.join("-");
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
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.until < now) this.hits.delete(k);
      // Still full of active entries: drop the oldest, so memory stays limited.
      for (const k of this.hits.keys()) {
        if (this.hits.size <= 10_000) break;
        this.hits.delete(k);
      }
    }
    const hit = this.hits.get(key);
    if (!hit || hit.until < now) {
      this.hits.set(key, { n: 1, until: now + this.windowMs });
      return true;
    }
    return ++hit.n <= this.max;
  }
}
