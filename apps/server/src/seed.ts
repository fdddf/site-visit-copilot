import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { loadVisit, visitInputs, type VisitDirs } from "@svc/core";
import { hashPassword, type Actor } from "./auth.js";
import type { Db } from "./db.js";
import type { Visits } from "./visits.js";

/** Creates the first company and admin on an empty database. There is no built-in password. */
export async function ensureAdmin(db: Db, opts: { email: string; password?: string; passwordFile: string; allowGenerated: boolean }): Promise<Actor> {
  const find = async () =>
    (await db.query<Actor>(`SELECT id AS "userId", org_id AS "orgId", name, role FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`))[0];
  const existing = await find();
  if (existing) return existing;
  let { password } = opts;
  if (!password) {
    if (!opts.allowGenerated) throw new Error("Set ADMIN_PASSWORD to create the first account");
    password = randomBytes(12).toString("base64url");
    await mkdir(".data", { recursive: true });
    await writeFile(opts.passwordFile, `${opts.email}\n${password}\n`, { mode: 0o600 });
    console.log(`First account created. Its login is in ${opts.passwordFile}`);
  }
  if (password.length < 10) throw new Error("ADMIN_PASSWORD needs at least 10 characters");
  const hash = await hashPassword(password);
  await db.tx(async (sql) => {
    await sql.query("SELECT pg_advisory_xact_lock(7243002)"); // two instances starting together
    if ((await sql.query("SELECT 1 FROM users WHERE role = 'admin'")).length) return;
    const [org] = await sql.query<{ id: string }>("INSERT INTO orgs (name) VALUES ('Demo installer') RETURNING id");
    await sql.query("INSERT INTO users (org_id, name, role, email, password_hash) VALUES ($1, 'Planning office', 'admin', $2, $3)", [
      org!.id, opts.email.trim().toLowerCase(), hash,
    ]);
  });
  return (await find())!;
}

/** Demo visits go through the same upload and submit steps as real ones, so they exercise the real workflow. */
export async function seedDemo(db: Db, visits: Visits, admin: Actor, dirs: VisitDirs): Promise<void> {
  if ((await db.query("SELECT 1 FROM visits WHERE org_id = $1 LIMIT 1", [admin.orgId])).length) return;
  if (!existsSync(dirs.dataDir)) return console.warn("No demo visits: REONIC_DATA_DIR was not found");
  const [worker] = await db.query<{ id: string }>("INSERT INTO users (org_id, name, role) VALUES ($1, 'Tom Berger', 'field') RETURNING id", [admin.orgId]);
  const field: Actor = { userId: worker!.id, orgId: admin.orgId, name: "Tom Berger", role: "field" };
  const at = (days: number, hour: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d.toISOString();
  };
  const files = (await readdir(`${dirs.fixturesDir}/visits`)).filter((f) => f.endsWith(".json")).sort();
  for (const [i, file] of files.entries()) {
    const fixture = await loadVisit(basename(file, ".json"), dirs);
    const { checklist, photos, sources } = await visitInputs(fixture, dirs);
    const scheduledAt = at(0, 8 + i * 2);
    const { id: visitId } = await visits.create(admin, {
      checklist, customerName: fixture.title.split(" — ")[0]!, address: `Musterstraße ${i * 4 + 3}, 12345 Musterstadt`, scheduledAt, assigneeId: field.userId,
    });
    for (const s of sources)
      await visits.addAsset(admin, visitId, {
        id: crypto.randomUUID(), kind: "transcript", name: s.name, transcript: s.transcript, capturedAt: scheduledAt,
        bytes: new TextEncoder().encode(JSON.stringify(s.transcript)),
      });
    const ids: string[] = [];
    for (const p of photos) {
      const id = crypto.randomUUID();
      await visits.addAsset(field, visitId, { id, kind: "photo", name: basename(p.path), bytes: new Uint8Array(await readFile(p.path)), capturedAt: scheduledAt });
      ids.push(id);
    }
    // The last visit stays with the worker, so both sides of the workflow have something to show.
    if (i < files.length - 1) await visits.submit(field, visitId, ids);
    if (i === 0)
      await visits.create(admin, { checklist, customerName: "Neumann", address: "Beispielweg 8, 12345 Musterstadt", scheduledAt: at(1, 9), assigneeId: field.userId });
  }
}
