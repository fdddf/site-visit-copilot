import { createHmac, randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { json, type Db, type Sql } from "./db.js";
import { DomainError } from "./errors.js";
import { exportVisit } from "./export.js";
import type { AssetRow, VisitRow } from "./visits.js";

const MAX_ATTEMPTS = 8;
export const newWebhookSecret = () => `whsec_${randomBytes(24).toString("base64")}`;

/** Standard Webhooks (standardwebhooks.com): receivers can check signatures with existing libraries. */
export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const)
  blocked.addSubnet(net, bits, "ipv4");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const tunnels = new BlockList();
for (const [net, bits] of [["2002::", 16], ["2001::", 32]] as const) tunnels.addSubnet(net, bits, "ipv6");

/** Only public addresses: a webhook must never reach our own network or the cloud's metadata service. */
export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) return !blocked.check(ip, "ipv4");
  return isIP(ip) === 6 && publicV6.check(ip, "ipv6") && !tunnels.check(ip, "ipv6");
}

export function parseWebhookUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new DomainError(400, "Enter a complete address that starts with https://");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) throw new DomainError(400, "The address must start with https:// and can't contain a login or port");
  if (isIP(host) ? !isPublicAddress(host) : !host.includes(".")) throw new DomainError(400, "The address must be reachable from the internet");
  return url.href;
}

// Checks the address the connection really uses. Checking before connecting could be bypassed by changing DNS in between.
const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) return callback(new Error("Address not allowed"), "", 4);
    if (options.all) return callback(null, addresses as never);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export type Send = (url: string, headers: Record<string, string>, body: string) => Promise<number>;

/** Doesn't follow redirects, and ignores the response body. */
const send: Send = (url, headers, body) =>
  new Promise((resolve, reject) => {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !isPublicAddress(host)) return reject(new Error("Address not allowed")); // no lookup happens for plain addresses
    const req = httpsRequest(url, { method: "POST", lookup: safeLookup, headers: { ...headers, "Content-Length": Buffer.byteLength(body) }, signal: AbortSignal.timeout(10_000) }, (res) => {
      res.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(body);
  });

/** Called in the transaction that approves the visit. Customer contact details aren't part of the export. */
export async function queueWebhooks(sql: Sql, visit: VisitRow, assets: AssetRow[]): Promise<void> {
  const hooks = await sql.query<{ id: string }>("SELECT id FROM webhooks WHERE org_id = $1 AND deleted_at IS NULL", [visit.org_id]);
  if (!hooks.length) return;
  const payload = { type: "visit.approved", timestamp: new Date().toISOString(), data: exportVisit(visit, assets) };
  for (const hook of hooks)
    await sql.query("INSERT INTO webhook_deliveries (webhook_id, visit_id, type, payload) VALUES ($1, $2, $3, $4)", [hook.id, visit.id, payload.type, json(payload)]);
}

/** Sends one due message. Returns false if there was none. */
export async function deliverWebhook(db: Db, sender: Send = send): Promise<boolean> {
  // The next attempt is scheduled before sending, so a crash leads to a retry, never to a lost message.
  const [due] = await db.query<{ id: string; webhook_id: string; payload: unknown; attempts: number; url: string; secret: string; deleted_at: string | null }>(
    `UPDATE webhook_deliveries d SET attempts = d.attempts + 1, run_after = now() + make_interval(secs => (30 * power(2, d.attempts))::int)
     FROM webhooks w WHERE w.id = d.webhook_id AND d.id = (
       SELECT id FROM webhook_deliveries WHERE status = 'pending' AND run_after <= now() ORDER BY run_after LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING d.id, d.webhook_id, d.payload, d.attempts, w.url, w.secret, w.deleted_at`,
  );
  if (!due) return false;
  let result = "The address was removed";
  let ok = false;
  if (!due.deleted_at) {
    const body = JSON.stringify(due.payload);
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      const status = await sender(due.url, {
        "Content-Type": "application/json", "User-Agent": "site-visit-copilot", "webhook-id": due.id, "webhook-timestamp": String(timestamp),
        "webhook-signature": sign(due.secret, due.id, timestamp, body),
      }, body);
      ok = status >= 200 && status < 300;
      result = `Answered with ${status}`;
    } catch (err) {
      result = err instanceof Error && err.message === "Address not allowed" ? err.message : "Could not be reached";
    }
  }
  const status = ok ? "delivered" : due.deleted_at || due.attempts >= MAX_ATTEMPTS ? "failed" : "pending";
  await db.query("UPDATE webhook_deliveries SET status = $2, last_result = $3 WHERE id = $1", [due.id, status, result]);
  return true;
}
