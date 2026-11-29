import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { z, ZodError } from "zod";
import {
  answerItems, clickhouseConfigured, gradiumConfigured, hasRuleLookup, imageSlots, labReport, lookupRules, synthesizeWav, tavilyConfigured,
  type Checklist, type RuleSource,
} from "@svc/core";
import {
  createPairingCode, deviceActor, login, logout, pairDevice, PAIRING_MINUTES, RateLimit, SESSION_HOURS, sessionActor, type Actor,
} from "./auth.js";
import type { Db } from "./db.js";
import { exportVisit } from "./export.js";
import type { Storage } from "./storage.js";
import { imageType, parseAnswer, parseChecklist, parseTranscript } from "./validate.js";
import { DomainError, nextSteps, type AssetRow, type NextStep, type Visits } from "./visits.js";

const MB = 1024 * 1024;
const COOKIE = "svc_session";
type Env = { Variables: { actor: Actor } };
const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);

/** Read aloud in the customer's home, so it names open photos and questions, never hazards or costs. */
export function spokenSteps(analysed: boolean, steps: NextStep[]): string {
  if (!analysed) return "This visit has not been checked yet.";
  if (!steps.length) return "Everything is covered. You can finish the visit.";
  const names = (filter: (s: NextStep) => boolean) => [...new Set(steps.filter(filter).map((s) => s.title.replace(/\s*\(.*?\)/g, "")))].slice(0, 5).join(", ");
  const missing = names((s) => s.kind === "photo" && !s.retake);
  const retake = names((s) => s.kind === "photo" && s.retake);
  const ask = names((s) => s.kind === "question");
  return [missing && `Photos still missing: ${missing}.`, retake && `Please retake: ${retake}.`, ask && `Please ask about: ${ask}.`].filter(Boolean).join(" ");
}

export function createApp(deps: {
  db: Db; storage: Storage; visits: Visits; defaultChecklist: () => Promise<Checklist | undefined>;
  evalFile: string; webDir: string; secureCookies: boolean; trustProxy: boolean; eventPollMs?: number;
}) {
  const { db, storage, visits } = deps;
  const app = new Hono<Env>();
  const loginLimit = new RateLimit(10, 10 * 60_000);
  const pairLimit = new RateLimit(10, 10 * 60_000);
  const rules = new Map<string, RuleSource[]>();

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"], imgSrc: ["'self'", "blob:", "data:"], mediaSrc: ["'self'", "blob:"], styleSrc: ["'self'", "'unsafe-inline'"],
        objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"],
      },
    }),
  );
  app.onError((err, c) => {
    if (err instanceof DomainError) return c.json({ error: err.message, ...err.data }, err.status);
    if (err instanceof HTTPException) return err.res ? err.getResponse() : c.json({ error: err.message }, err.status);
    if (err instanceof ZodError) return c.json({ error: `Invalid input: ${err.issues[0]?.path.join(".")} ${err.issues[0]?.message}` }, 400);
    console.error(err);
    return c.json({ error: "Something went wrong on the server. Please try again." }, 500);
  });

  const bad = (message: string): never => {
    throw new HTTPException(400, { message });
  };
  const body = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => schema.parse(await c.req.json().catch(() => bad("Invalid JSON")));
  const id = (c: Context, name = "id") => {
    const parsed = uuid.safeParse(c.req.param(name));
    if (!parsed.success) throw new DomainError(404, "Not found");
    return parsed.data;
  };
  /** Behind Cloud Run, the last X-Forwarded-For entry is set by Google; earlier ones can be forged by the client. */
  const clientIp = (c: Context) => (deps.trustProxy && c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim()) || "local";

  // Not /healthz: Google's front end answers that path itself on Cloud Run.
  app.get("/api/health", async (c) => {
    await db.query("SELECT 1");
    return c.text("ok");
  });

  // ---- Signing in. Planners get a cookie, phones a bearer token.
  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    // Cookies are sent automatically, so changes also need a header other sites can't send.
    const bearer = c.req.header("authorization")?.startsWith("Bearer ");
    if (c.req.method !== "GET" && !bearer && c.req.header("x-requested-with") !== "svc") return c.json({ error: "Missing request header" }, 403);
    await next();
  });

  app.post("/api/login", bodyLimit({ maxSize: 4096 }), async (c) => {
    const input = await body(c, z.object({ email: z.string().max(200), password: z.string().max(200) }));
    if (!loginLimit.allow(`ip:${clientIp(c)}`) || !loginLimit.allow(`email:${input.email.trim().toLowerCase()}`))
      return c.json({ error: "Too many attempts. Please wait ten minutes." }, 429);
    const session = await login(db, input.email, input.password);
    if (!session) return c.json({ error: "Email or password is wrong" }, 401);
    setCookie(c, COOKIE, session.token, { httpOnly: true, sameSite: "Strict", secure: deps.secureCookies, path: "/", maxAge: SESSION_HOURS * 3600 });
    return c.json({ name: session.actor.name, role: session.actor.role });
  });

  app.post("/api/logout", async (c) => {
    const token = getCookie(c, COOKIE);
    if (token) await logout(db, token);
    deleteCookie(c, COOKIE, { path: "/" });
    return c.body(null, 204);
  });

  app.post("/api/field/pair", bodyLimit({ maxSize: 4096 }), async (c) => {
    if (!pairLimit.allow(clientIp(c))) return c.json({ error: "Too many attempts. Please wait ten minutes." }, 429);
    const input = await body(c, z.object({ code: z.string().max(20), deviceName: text(80) }));
    const paired = await pairDevice(db, input.code, input.deviceName);
    if (!paired) return c.json({ error: "This code is wrong or has expired. Ask your office for a new one." }, 401);
    return c.json({ token: paired.token, name: paired.actor.name });
  });

  app.use("/api/field/*", async (c, next) => {
    const token = c.req.header("authorization")?.match(/^Bearer (.+)$/)?.[1];
    const actor = token ? await deviceActor(db, token) : undefined;
    if (!actor) return c.json({ error: "This phone is no longer connected" }, 401);
    c.set("actor", actor);
    await next();
  });

  // ---- Shared
  async function upload(c: Context<Env>, visitId: string) {
    const q = z
      .object({
        kind: z.enum(["photo", "voice"]), name: text(120), capturedAt: z.iso.datetime({ offset: true }),
        slot: z.string().max(100).optional(), task: uuid.optional(),
      })
      .parse(c.req.query());
    const sha256 = z.string().regex(/^[0-9a-f]{64}$/i, "A SHA-256 checksum is required").parse(c.req.header("x-content-sha256"));
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const { asset, created } = await visits.addAsset(c.get("actor"), visitId, {
      id: id(c, "assetId"), kind: q.kind, name: q.name, bytes, sha256, capturedAt: q.capturedAt, hintPartId: q.slot, taskId: q.task,
    });
    return c.json({ id: asset.id, label: asset.label }, created ? 201 : 200);
  }
  async function content(c: Context<Env>) {
    const visit = await visits.get(c.get("actor"), id(c));
    const asset = (await visits.assets(visit.id)).find((a) => a.id === c.req.param("assetId") || a.label === c.req.param("assetId"));
    if (!asset || asset.kind === "transcript") return c.notFound();
    const bytes = await storage.get(asset.storage_key);
    // Stored files never change, so the browser may keep them. "private" keeps them out of shared caches.
    return c.body(bytes, 200, {
      "Content-Type": asset.kind === "photo" ? (imageType(bytes)?.mime ?? "application/octet-stream") : "audio/wav", "Cache-Control": "private, max-age=3600, immutable",
    });
  }
  const assetView = (a: AssetRow) => ({
    id: a.id, kind: a.kind, label: a.label, name: a.name, capturedAt: a.captured_at, slot: a.hint_part_id, taskId: a.task_id,
    check: a.check_result, transcript: a.kind === "voice" ? (a.transcript?.segments.map((s) => s.text).join(" ") ?? null) : undefined,
  });

  // ---- Field app
  const fieldView = async (actor: Actor, visitId: string) => {
    const visit = await visits.get(actor, visitId);
    const [assets, tasks, jobs] = await Promise.all([visits.assets(visit.id), visits.tasks(visit.id), visits.jobs(visit.id)]);
    const analysis = jobs.find((j) => j.kind === "analyse");
    const hidden = new Set(visit.result?.stage3.slots.filter((s) => s.status === "not_applicable").map((s) => s.partId));
    const failed = visit.result && [...visit.result.stage3.items, ...visit.result.stage3.slots].some((x) => x.status === "stage_error");
    return {
      id: visit.id, customer: visit.customer_name, address: visit.address, scheduledAt: visit.scheduled_at, status: visit.status,
      shots: imageSlots(visit.checklist).filter((s) => !hidden.has(s.partId)).map((s) => ({
        id: s.partId, section: s.segmentName, title: s.partTitle || s.itemTitle, help: s.description, required: s.required,
        covered:
          assets.some((a) => a.check_result?.fits?.includes(s.partId)) || visit.result?.stage3.slots.find((x) => x.partId === s.partId)?.status === "filled",
      })),
      tasks: tasks.filter((t) => t.status === "open").map((t) => ({ id: t.id, kind: t.kind, slot: t.part_id, title: t.title, instructions: t.instructions })),
      assets: assets.filter((a) => a.kind !== "transcript").map(assetView),
      check: {
        running: analysis?.status === "queued" || analysis?.status === "running",
        progress: analysis?.progress ?? "",
        // Only a result that includes the newest photos and recordings may say "you can leave".
        current: visit.result !== null && visit.result_version === visit.version,
        failed: Boolean(failed) || analysis?.status === "failed",
        steps: nextSteps(visit),
      },
    };
  };
  app.get("/api/field/visits", async (c) => {
    const list = await visits.list(c.get("actor"));
    return c.json({ name: c.get("actor").name, visits: await Promise.all(list.map((v) => fieldView(c.get("actor"), v.id))) });
  });
  app.get("/api/field/visits/:id", async (c) => c.json(await fieldView(c.get("actor"), id(c))));
  app.put("/api/field/visits/:id/assets/:assetId", bodyLimit({ maxSize: 25 * MB }), (c) => upload(c, id(c)));
  app.get("/api/field/visits/:id/assets/:assetId", content);
  app.post("/api/field/visits/:id/check", async (c) => {
    await visits.check(c.get("actor"), id(c));
    return c.json(await fieldView(c.get("actor"), id(c)));
  });
  app.post("/api/field/visits/:id/submit", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const { assetIds } = await body(c, z.object({ assetIds: z.array(uuid).max(500) }));
    await visits.submit(c.get("actor"), id(c), assetIds);
    return c.json(await fieldView(c.get("actor"), id(c)));
  });
  app.post("/api/field/visits/:id/tasks/:taskId/skip", bodyLimit({ maxSize: 4096 }), async (c) => {
    const { reason } = await body(c, z.object({ reason: text(500) }));
    await visits.skipTask(c.get("actor"), id(c), id(c, "taskId"), reason);
    return c.json(await fieldView(c.get("actor"), id(c)));
  });
  app.get("/api/field/visits/:id/steps.wav", async (c) => {
    const visit = await visits.get(c.get("actor"), id(c));
    if (!gradiumConfigured()) throw new HTTPException(503, { message: "Speech is not set up" });
    const current = visit.result !== null && visit.result_version === visit.version;
    const audio = await synthesizeWav(spokenSteps(current, nextSteps(visit))).catch((err: unknown) => {
      console.error(err);
      throw new HTTPException(502, { message: "The steps could not be read aloud" });
    });
    return c.body(audio, 200, { "Content-Type": "audio/wav" });
  });

  // ---- Planner workspace: everything below needs a session
  app.use("/api/*", async (c, next) => {
    if (c.req.path.startsWith("/api/field/")) return next();
    const token = getCookie(c, COOKIE);
    const actor = token ? await sessionActor(db, token) : undefined;
    if (!actor || actor.role === "field") return c.json({ error: "Please sign in" }, 401);
    c.set("actor", actor);
    await next();
  });

  app.get("/api/me", (c) => {
    const { name, role } = c.get("actor");
    return c.json({ name, role, features: { speech: gradiumConfigured(), traces: clickhouseConfigured(), rules: tavilyConfigured() } });
  });

  app.get("/api/events", (c) => {
    const { orgId } = c.get("actor");
    return streamSSE(c, async (stream) => {
      const resume = Number(c.req.header("last-event-id"));
      let last = Number.isSafeInteger(resume) && resume > 0 ? resume
        : (await db.query<{ id: number }>("SELECT COALESCE(max(id), 0)::bigint AS id FROM events WHERE org_id = $1", [orgId]))[0]!.id;
      let quiet = 0;
      // Reading from the table (not memory) also works when another instance made the change.
      while (!stream.aborted && !stream.closed) {
        const events = await db.query<{ id: number; visit_id: string | null; type: string }>(
          "SELECT id, visit_id, type FROM events WHERE org_id = $1 AND id > $2 ORDER BY id LIMIT 100", [orgId, last],
        );
        for (const e of events) {
          last = e.id;
          await stream.writeSSE({ id: String(e.id), event: "change", data: JSON.stringify({ visitId: e.visit_id, type: e.type }) });
        }
        quiet = events.length ? 0 : quiet + 1;
        if (quiet === 20) {
          await stream.writeSSE({ event: "ping", data: "" });
          quiet = 0;
        }
        await stream.sleep(deps.eventPollMs ?? 1000);
      }
    });
  });

  app.get("/api/team", async (c) => {
    const { orgId } = c.get("actor");
    const [people, devices] = await Promise.all([
      db.query("SELECT id, name, role FROM users WHERE org_id = $1 ORDER BY name", [orgId]),
      db.query(
        `SELECT d.id, d.user_id AS "userId", d.name, d.last_seen_at AS "lastSeenAt" FROM devices d JOIN users u ON u.id = d.user_id
         WHERE u.org_id = $1 AND d.revoked_at IS NULL ORDER BY d.created_at`, [orgId],
      ),
    ]);
    return c.json({ people, devices });
  });
  app.post("/api/team", bodyLimit({ maxSize: 4096 }), async (c) => {
    const { name } = await body(c, z.object({ name: text(80) }));
    const [user] = await db.query<{ id: string }>("INSERT INTO users (org_id, name, role) VALUES ($1, $2, 'field') RETURNING id", [c.get("actor").orgId, name]);
    return c.json(user, 201);
  });
  app.post("/api/team/:id/pairing-code", async (c) => {
    const [user] = await db.query<{ id: string }>("SELECT id FROM users WHERE id = $1 AND org_id = $2 AND role = 'field'", [id(c), c.get("actor").orgId]);
    if (!user) throw new DomainError(404, "Field worker not found");
    return c.json({ code: await createPairingCode(db, user.id), minutes: PAIRING_MINUTES });
  });
  app.delete("/api/devices/:id", async (c) => {
    await db.query(
      "UPDATE devices d SET revoked_at = now() FROM users u WHERE u.id = d.user_id AND d.id = $1 AND u.org_id = $2 AND d.revoked_at IS NULL", [id(c), c.get("actor").orgId],
    );
    return c.body(null, 204);
  });

  app.get("/api/visits", async (c) => {
    const actor = c.get("actor");
    const counts = new Map(
      (await db.query<{ visit_id: string; photos: number; notes: number; tasks: number }>(
        `SELECT v.id AS visit_id,
           (SELECT count(*)::int FROM assets a WHERE a.visit_id = v.id AND a.kind = 'photo') AS photos,
           (SELECT count(*)::int FROM assets a WHERE a.visit_id = v.id AND a.kind <> 'photo') AS notes,
           (SELECT count(*)::int FROM tasks t WHERE t.visit_id = v.id AND t.status = 'open') AS tasks
         FROM visits v WHERE v.org_id = $1`, [actor.orgId],
      )).map((r) => [r.visit_id, r]),
    );
    return c.json(
      (await visits.list(actor)).map((v) => {
        const n = counts.get(v.id);
        const items = v.result?.stage3.items ?? [];
        return {
          id: v.id, customer: v.customer_name, address: v.address, scheduledAt: v.scheduled_at, updatedAt: v.updated_at, status: v.status,
          assignee: v.assignee_name, photos: n?.photos ?? 0, conversations: n?.notes ?? 0, openTasks: n?.tasks ?? 0,
          filled: items.filter((i) => i.status === "filled").length, total: items.filter((i) => i.status !== "not_applicable").length,
          conflicts: items.filter((i) => i.status === "conflict").length, open: nextSteps(v).length,
          highRisks: v.result?.stage3.flags.filter((f) => f.level === "high").length ?? 0,
        };
      }),
    );
  });

  app.post("/api/visits", bodyLimit({ maxSize: 5 * MB }), async (c) => {
    const input = await body(c, z.object({
      customer: text(120), address: z.string().trim().max(200).default(""), scheduledAt: z.iso.datetime({ offset: true }),
      assigneeId: uuid.nullable().default(null), checklist: z.unknown().optional(),
    }));
    const checklist = input.checklist === undefined || input.checklist === null ? await deps.defaultChecklist() : parseChecklist(input.checklist);
    if (!checklist) return bad("Add a checklist file: no default checklist is set up");
    const visitId = await visits.create(c.get("actor"), {
      checklist, customerName: input.customer, address: input.address, scheduledAt: input.scheduledAt, assigneeId: input.assigneeId,
    });
    return c.json({ id: visitId }, 201);
  });

  const plannerView = async (actor: Actor, visitId: string) => {
    const visit = await visits.get(actor, visitId);
    const [assets, tasks, jobs, activity] = await Promise.all([visits.assets(visit.id), visits.tasks(visit.id), visits.jobs(visit.id), visits.activity(visit.id)]);
    const analysis = jobs.find((j) => j.kind === "analyse");
    return {
      id: visit.id, customer: visit.customer_name, address: visit.address, scheduledAt: visit.scheduled_at, status: visit.status,
      assignee: visit.assignee_id && { id: visit.assignee_id, name: visit.assignee_name },
      checklist: visit.checklist, assets: assets.map(assetView), tasks, activity, steps: nextSteps(visit),
      result: visit.result && {
        stage1: visit.result.stage1, segments: visit.result.segments, stage3: visit.result.stage3,
        summary: visit.result.conversations.map((x) => x.summary).filter(Boolean),
      },
      analysis: {
        running: analysis?.status === "queued" || analysis?.status === "running", progress: analysis?.progress ?? "",
        failed: analysis?.status === "failed", current: visit.result_version === visit.version,
        transcriptionFailed: jobs.some((j) => j.kind === "transcribe" && j.status === "failed"),
      },
    };
  };
  app.get("/api/visits/:id", async (c) => c.json(await plannerView(c.get("actor"), id(c))));
  const action = (path: string, fn: (c: Context<Env>, actor: Actor, visitId: string) => Promise<void>) =>
    app.post(`/api/visits/:id/${path}`, bodyLimit({ maxSize: 5 * MB }), async (c) => {
      await fn(c, c.get("actor"), id(c));
      return c.json(await plannerView(c.get("actor"), id(c)));
    });

  action("analyse", (_, actor, visitId) => visits.check(actor, visitId));
  action("assign", async (c, actor, visitId) => visits.assign(actor, visitId, (await body(c, z.object({ assigneeId: uuid.nullable() }))).assigneeId));
  action("details", async (c, actor, visitId) => {
    const v = await body(c, z.object({ customer: text(120), address: z.string().trim().max(200), scheduledAt: z.iso.datetime({ offset: true }) }));
    await visits.updateDetails(actor, visitId, { customerName: v.customer, address: v.address, scheduledAt: v.scheduledAt });
  });
  action("approve", async (c, actor, visitId) => visits.approve(actor, visitId, (await body(c, z.object({ acceptOpen: z.boolean() }))).acceptOpen));
  action("reopen", (_, actor, visitId) => visits.reopen(actor, visitId));
  action("send-back", async (c, actor, visitId) => {
    const { tasks } = await body(c, z.object({
      tasks: z.array(z.object({ kind: z.enum(["photo", "question"]), targetId: z.string().max(100), instructions: z.string().trim().max(500) })).min(1).max(30),
    }));
    await visits.sendBack(actor, visitId, tasks);
  });
  action("transcript", async (c, actor, visitId) => {
    const input = await body(c, z.object({ id: uuid, name: text(120), transcript: z.unknown() }));
    const transcript = parseTranscript(input.transcript);
    await visits.addAsset(actor, visitId, {
      id: input.id, kind: "transcript", name: input.name, transcript, bytes: new TextEncoder().encode(JSON.stringify(transcript)), capturedAt: new Date().toISOString(),
    });
  });

  app.put("/api/visits/:id/answers/:itemId", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const actor = c.get("actor");
    const visit = await visits.get(actor, id(c));
    const itemId = c.req.param("itemId");
    const input = await body(c, z.unknown());
    if (!answerItems(visit.checklist).some((i) => i.itemId === itemId)) throw new DomainError(404, "Question not found");
    let value;
    try {
      value = parseAnswer(visit.checklist, itemId, input);
    } catch (err) {
      if (err instanceof ZodError) throw err;
      return bad(err instanceof Error ? err.message : "Invalid answer");
    }
    await visits.setAnswer(actor, visit.id, itemId, value);
    return c.json(await plannerView(actor, visit.id));
  });
  app.delete("/api/visits/:id/answers/:itemId", async (c) => {
    await visits.setAnswer(c.get("actor"), id(c), c.req.param("itemId"), undefined);
    return c.json(await plannerView(c.get("actor"), id(c)));
  });
  app.put("/api/visits/:id/assets/:assetId", bodyLimit({ maxSize: 25 * MB }), (c) => upload(c, id(c)));
  app.get("/api/visits/:id/assets/:assetId", content);

  app.get("/api/visits/:id/export", async (c) => {
    const visit = await visits.get(c.get("actor"), id(c));
    if (visit.status !== "approved") throw new DomainError(409, "Approve the visit before exporting it");
    return c.json(exportVisit(visit, await visits.assets(visit.id)), 200, { "Content-Disposition": `attachment; filename="visit-${visit.id}.json"` });
  });

  app.get("/api/rules/:type", async (c) => {
    const type = c.req.param("type");
    if (!hasRuleLookup(type)) return c.notFound();
    if (!tavilyConfigured()) throw new HTTPException(503, { message: "Rule lookup is not set up" });
    let found = rules.get(type);
    if (!found) {
      found = await lookupRules(type).catch((err: unknown) => {
        console.error(err);
        throw new HTTPException(502, { message: "The rule lookup failed" });
      });
      rules.set(type, found);
    }
    return c.json(found);
  });

  app.get("/api/lab", async (c) => {
    const evalReport: unknown = await readFile(deps.evalFile, "utf8").then(JSON.parse).catch(() => null);
    if (!clickhouseConfigured()) return c.json({ evalReport, clickhouse: null });
    try {
      return c.json({ evalReport, clickhouse: await labReport() });
    } catch (err) {
      console.error(err);
      return c.json({ evalReport, clickhouse: null, clickhouseError: "ClickHouse could not be reached" });
    }
  });

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  app.use("*", serveStatic({ root: deps.webDir }));
  app.get("*", async (c) => {
    const html = await readFile(resolve(deps.webDir, "index.html"), "utf8").catch(() => undefined);
    return html ? c.html(html) : c.text("The web app is not built yet. Run `pnpm build`.", 503);
  });
  return app;
}
