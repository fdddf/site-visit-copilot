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
  answerItems, clickhouseConfigured, gradiumConfigured, hasRuleLookup, imageSlots, isDocumentPhoto, labReport, liveSpeechUrl, lookupRules, tavilyConfigured,
  type Checklist, type RuleSource, type SmsVerifier, type StageModels,
} from "@svc/core";
import {
  checkLogin, checkPassword, createPairingCode, createRecoveryCodes, createSession, deviceActor, hashToken, logout, pairDevice, PAIRING_MINUTES, RateLimit,
  SESSION_HOURS, sessionActor, useRecoveryCode, type Actor,
} from "./auth.js";
import { CUSTOMER_SESSION_MINUTES, Customers } from "./customers.js";
import type { Db } from "./db.js";
import { exportVisit } from "./export.js";
import { createMcp, visitDetails, visitSummary } from "./mcp.js";
import { Speech, speechKey, spokenCheck, spokenShot, spokenSteps } from "./speech.js";
import type { Storage } from "./storage.js";
import { createApiToken, integration, type Integration, requireScope, SCOPES } from "./tokens.js";
import { audioType, documentType, imageType, parseAnswer, parseChecklist, parseTranscript } from "./validate.js";
import { maskPhone, parsePhone, Verifications } from "./verify.js";
import { DomainError, nextSteps, type AssetRow, type Visits } from "./visits.js";
import { newWebhookSecret, parseWebhookUrl } from "./webhooks.js";

const MB = 1024 * 1024;
const COOKIE = "svc_session";
const CUSTOMER_COOKIE = "svc_customer";
type Env = { Variables: { actor: Actor; integration: Integration } };
const uuid = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);

export function createApp(deps: {
  db: Db; storage: Storage; visits: Visits; defaultChecklist: () => Promise<Checklist | undefined>;
  evalFile: string; webDir: string; secureCookies: boolean; trustProxy: boolean; eventPollMs?: number;
  models: StageModels; sms?: SmsVerifier;
  /** Replaced in tests. */
  speech?: Speech; isDocument?: typeof isDocumentPhoto; liveUrl?: typeof liveSpeechUrl;
}) {
  const { db, storage, visits } = deps;
  const app = new Hono<Env>();
  const loginLimit = new RateLimit(10, 10 * 60_000);
  const pairLimit = new RateLimit(10, 10 * 60_000);
  const customerLimit = new RateLimit(60, 10 * 60_000);
  const speechLimit = new RateLimit(120, 10 * 60_000);
  // Generous for a real visit, but stops one account or lost phone from running up model costs.
  const uploadLimit = new RateLimit(300, 10 * 60_000);
  const analysisLimit = new RateLimit(40, 10 * 60_000);
  const limited = (limit: RateLimit, key: string) => {
    if (!limit.allow(key)) throw new DomainError(429, "Too many requests. Please wait a few minutes.");
  };
  const rules = new Map<string, RuleSource[]>();
  const verifications = new Verifications(db, deps.sms);
  const customers = new Customers(db, visits, verifications);
  const speech = deps.speech ?? new Speech(storage);
  const speaks = () => deps.speech !== undefined || gradiumConfigured();
  const mcp = createMcp(visits);

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"], imgSrc: ["'self'", "blob:", "data:"], mediaSrc: ["'self'", "blob:"], styleSrc: ["'self'"], scriptSrc: ["'self'"], connectSrc: ["'self'"], fontSrc: ["'self'"],
        workerSrc: ["'none'"], frameSrc: ["'none'"], formAction: ["'self'"],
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
    const user = await checkLogin(db, input.email, input.password);
    if (!user) return c.json({ error: "Email or password is wrong" }, 401);
    if (user.phone) {
      const { challenge, sent } = await verifications.start("login", user.actor.userId, user.phone);
      return c.json({ challenge, sent, phone: maskPhone(user.phone) });
    }
    return signIn(c, user.actor.userId);
  });
  const signIn = async (c: Context, userId: string) => {
    const session = await createSession(db, userId);
    setCookie(c, COOKIE, session.token, { httpOnly: true, sameSite: "Strict", secure: deps.secureCookies, path: "/", maxAge: SESSION_HOURS * 3600 });
    return c.json({ name: session.actor.name, role: session.actor.role });
  };
  const codeInput = z.object({ challenge: z.string().max(100), code: z.string().trim().min(4).max(20) });
  app.post("/api/login/code", bodyLimit({ maxSize: 4096 }), async (c) => {
    const { challenge, code } = await body(c, codeInput);
    if (!loginLimit.allow(`code:${clientIp(c)}`)) return c.json({ error: "Too many attempts. Please wait ten minutes." }, 429);
    const row = await verifications.attempt(challenge, ["login"]);
    // Recovery codes are longer than text-message codes and contain letters.
    if (/[a-z]/i.test(code) || code.replace(/\W/g, "").length > 6) {
      if (!(await useRecoveryCode(db, row.subject_id, code))) throw new DomainError(401, "That recovery code is wrong or was already used");
      await verifications.finish(row);
    } else await verifications.checkCode(row, code);
    return signIn(c, row.subject_id);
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

  // ---- Customers: a link with a secret token, then a code sent to their phone
  app.use("/api/customer/*", async (c, next) => {
    if (!customerLimit.allow(clientIp(c))) return c.json({ error: "Too many requests. Please wait a few minutes." }, 429);
    await next();
  });
  const linkInput = z.object({ token: z.string().min(20).max(100) });
  app.post("/api/customer/open", bodyLimit({ maxSize: 4096 }), async (c) => c.json(await customers.open((await body(c, linkInput)).token)));
  app.post("/api/customer/code", bodyLimit({ maxSize: 4096 }), async (c) => c.json(await customers.sendCode((await body(c, linkInput)).token)));
  app.post("/api/customer/verify", bodyLimit({ maxSize: 4096 }), async (c) => {
    const { token, challenge, code } = await body(c, linkInput.extend(codeInput.shape));
    const session = await customers.verify(token, challenge, code);
    setCookie(c, CUSTOMER_COOKIE, session, {
      httpOnly: true, sameSite: "Strict", secure: deps.secureCookies, path: "/api/customer", maxAge: CUSTOMER_SESSION_MINUTES * 60,
    });
    return c.json(await customers.view((await customers.session(session)).request));
  });
  const customer = (c: Context) => customers.session(getCookie(c, CUSTOMER_COOKIE));
  app.get("/api/customer/request", async (c) => c.json(await customers.view((await customer(c)).request)));
  app.put("/api/customer/tasks/:id/photo", bodyLimit({ maxSize: 25 * MB }), async (c) => {
    const { request, actor } = await customer(c);
    const task = (await visits.tasks(request.visit_id)).find((t) => t.id === id(c) && t.request_id === request.id && t.kind === "photo");
    if (!task) throw new DomainError(404, "This photo isn't needed any more");
    await visits.addAsset(actor, request.visit_id, {
      id: uuid.parse(c.req.query("upload")), kind: "photo", name: "Photo from the customer", bytes: new Uint8Array(await c.req.arrayBuffer()),
      capturedAt: new Date().toISOString(), hintPartId: task.part_id, taskId: task.id,
    });
    return c.json(await customers.view(request));
  });
  app.post("/api/customer/tasks/:id/answer", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    const { request, actor } = await customer(c);
    const input = await body(c, z.object({ upload: uuid, text: text(2000) }));
    await customers.answer(request, actor, id(c), input.upload, input.text);
    return c.json(await customers.view(request));
  });
  app.post("/api/customer/finish", async (c) => {
    const { request, actor } = await customer(c);
    await customers.finish(request, actor);
    deleteCookie(c, CUSTOMER_COOKIE, { path: "/api/customer" });
    return c.body(null, 204);
  });

  // ---- Business systems (REST) and AI assistants (MCP), each with its own token
  app.use("/api/v1/*", async (c, next) => {
    c.set("integration", await integration(db, c.req.header("authorization")));
    await next();
  });
  const visitIdOf = (c: Context<Env>) => {
    requireScope(c.get("integration"), "visits:read");
    return id(c);
  };
  app.get("/api/v1/visits", async (c) => {
    const access = c.get("integration");
    requireScope(access, "visits:read");
    const externalId = c.req.query("externalId");
    return c.json((await visits.list(access.actor)).filter((v) => !externalId || v.external_id === externalId).map(visitSummary));
  });
  app.post("/api/v1/visits", bodyLimit({ maxSize: 5 * MB }), async (c) => {
    const access = c.get("integration");
    requireScope(access, "visits:create");
    limited(uploadLimit, access.tokenId);
    const input = await body(c, newVisit.extend({ externalId: text(100) }).omit({ assigneeId: true }));
    const { id: visitId, created } = await visits.create(access.actor, {
      checklist: await checklistFor(input.checklist), customerName: input.customer, address: input.address, scheduledAt: input.scheduledAt,
      assigneeId: null, externalId: input.externalId,
    });
    return c.json({ id: visitId, externalId: input.externalId, created }, created ? 201 : 200);
  });
  app.get("/api/v1/visits/:id", async (c) => c.json(visitDetails(await visits.get(c.get("integration").actor, visitIdOf(c)))));
  app.get("/api/v1/visits/:id/export", async (c) => {
    const visit = await visits.get(c.get("integration").actor, visitIdOf(c));
    if (visit.status !== "approved") throw new DomainError(409, "This visit hasn't been approved yet");
    return c.json(exportVisit(visit, await visits.assets(visit.id)));
  });
  app.get("/api/v1/visits/:id/photos/:assetId", async (c) => {
    const visit = await visits.get(c.get("integration").actor, visitIdOf(c));
    if (visit.status !== "approved") throw new DomainError(409, "This visit hasn't been approved yet");
    const asset = (await visits.assets(visit.id)).find((a) => a.kind === "photo" && a.id === c.req.param("assetId"));
    if (!asset) throw new DomainError(404, "Photo not found");
    return c.body(await storage.get(asset.storage_key), 200, { "Content-Type": asset.mime });
  });
  app.all("/api/v1/*", (c) => c.json({ error: "Not found" }, 404));

  app.all("/mcp", async (c) => {
    // Required by the MCP specification: another website must not reach this through someone's browser.
    const origin = c.req.header("origin");
    if (origin && origin.replace(/^https?:\/\//, "") !== c.req.header("host")) return c.json({ error: "Origin not allowed" }, 403);
    const access = await integration(db, c.req.header("authorization")).catch(() => undefined);
    if (!access) return c.json({ error: "The API token is missing, wrong or revoked" }, 401, { "WWW-Authenticate": "Bearer" });
    limited(uploadLimit, access.tokenId);
    return mcp(c.req.raw, access);
  });

  // ---- Shared
  const newVisit = z.object({
    customer: text(120), address: z.string().trim().max(200).default(""), scheduledAt: z.iso.datetime({ offset: true }),
    assigneeId: uuid.nullable().default(null), checklist: z.unknown().optional(),
  });
  const checklistFor = async (input: unknown): Promise<Checklist> => {
    if (input === undefined || input === null) return (await deps.defaultChecklist()) ?? bad("Add a checklist file: no default checklist is set up");
    try {
      return parseChecklist(input);
    } catch (err) {
      if (err instanceof ZodError) throw err;
      return bad(err instanceof Error ? err.message : "Invalid checklist");
    }
  };
  async function upload(c: Context<Env>, visitId: string) {
    limited(uploadLimit, c.get("actor").userId);
    const q = z
      .object({
        kind: z.enum(["photo", "voice", "conversation", "document"]), name: text(120), capturedAt: z.iso.datetime({ offset: true }),
        slot: z.string().max(100).optional(), task: uuid.optional(),
        consentAt: z.iso.datetime({ offset: true }).optional(),
      })
      .parse(c.req.query());
    const sha256 = z.string().regex(/^[0-9a-f]{64}$/i, "A SHA-256 checksum is required").parse(c.req.header("x-content-sha256"));
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const { asset, created } = await visits.addAsset(c.get("actor"), visitId, {
      id: id(c, "assetId"), kind: q.kind, name: q.name, bytes, sha256, capturedAt: q.capturedAt, hintPartId: q.slot, taskId: q.task, consentAt: q.consentAt,
    });
    return c.json({ id: asset.id, label: asset.label }, created ? 201 : 200);
  }
  async function content(c: Context<Env>) {
    const visit = await visits.get(c.get("actor"), id(c));
    const asset = (await visits.assets(visit.id)).find((a) => a.id === c.req.param("assetId") || a.label === c.req.param("assetId"));
    if (!asset || asset.kind === "transcript") return c.notFound();
    const bytes = await storage.get(asset.storage_key);
    // Photos never change, so the browser may keep them. "private" keeps them out of shared caches.
    // Recordings and documents can be deleted, so they aren't kept.
    const headers = { "Content-Type": asset.mime, "Cache-Control": asset.kind === "photo" ? "private, max-age=3600, immutable" : "no-store", "Accept-Ranges": "bytes" };
    // Players ask for part of a file to jump to a quote.
    const range = c.req.header("range")?.match(/^bytes=(\d+)-(\d*)$/);
    if (!range) return c.body(bytes, 200, headers);
    const start = Number(range[1]);
    const end = Math.min(range[2] ? Number(range[2]) : bytes.length - 1, bytes.length - 1);
    if (start > end) return c.body(null, 416, { "Content-Range": `bytes */${bytes.length}` });
    return c.body(bytes.slice(start, end + 1), 206, { ...headers, "Content-Range": `bytes ${start}-${end}/${bytes.length}` });
  }
  /** What was said, with the speakers' roles once the visit has been analysed. */
  async function transcript(c: Context<Env>) {
    const visit = await visits.get(c.get("actor"), id(c));
    const asset = (await visits.assets(visit.id)).find((a) => a.id === c.req.param("assetId"));
    if (!asset?.transcript) throw new DomainError(404, "There is no text for this file yet");
    const roles = new Map(visit.result?.conversations.find((x) => x.sourceId === asset.label)?.speakers.map((s) => [s.speaker, s.role]));
    return c.json({ segments: asset.transcript.segments.map((s) => ({ ...s, role: roles.get(s.speaker) ?? null })) });
  }
  const assetView = (a: AssetRow) => ({
    id: a.id, kind: a.kind, label: a.label, name: a.name, capturedAt: a.captured_at, slot: a.hint_part_id, taskId: a.task_id,
    check: a.check_result, mime: a.mime, consent: a.consent ?? undefined, fromCustomer: a.name.startsWith("Customer's") || a.name === "Photo from the customer" || undefined,
    // Only what the uploader needs to see. The planner gets whole conversations with the result.
    transcript: a.kind === "voice" || a.kind === "document" ? (a.transcript?.segments.map((s) => s.text).join(" ") ?? null) : undefined,
    read: a.kind === "photo" ? undefined : a.transcript !== null,
    speakers: a.kind === "conversation" && a.transcript ? new Set(a.transcript.segments.map((s) => s.speaker)).size : undefined,
  });

  // ---- Field app
  const fieldView = async (actor: Actor, visitId: string) => {
    const visit = await visits.get(actor, visitId);
    const [assets, tasks, jobs, deleted] = await Promise.all([visits.assets(visit.id), visits.tasks(visit.id), visits.jobs(visit.id), visits.deletedAssets(visit.id)]);
    const analysis = jobs.find((j) => j.kind === "analyse");
    const hidden = new Set(visit.result?.stage3.slots.filter((s) => s.status === "not_applicable").map((s) => s.partId));
    const failed = visit.result && [...visit.result.stage3.items, ...visit.result.stage3.slots].some((x) => x.status === "stage_error");
    return {
      id: visit.id, customer: visit.customer_name, address: visit.address, scheduledAt: visit.scheduled_at, status: visit.status,
      shots: imageSlots(visit.checklist).filter((s) => !hidden.has(s.partId)).map((s) => ({
        id: s.partId, section: s.segmentName, title: s.partTitle || s.itemTitle, help: s.help, required: s.required,
        speech: speaks() ? speechKey(spokenShot(s)) : null,
        covered:
          assets.some((a) => a.check_result?.fits?.includes(s.partId)) || visit.result?.stage3.slots.find((x) => x.partId === s.partId)?.status === "filled",
      })),
      tasks: tasks.filter((t) => t.status === "open" && !t.request_id).map((t) => ({ id: t.id, kind: t.kind, slot: t.part_id, title: t.title, instructions: t.instructions })),
      assets: assets.filter((a) => a.kind !== "transcript").map((a) => ({ ...assetView(a), mine: a.created_by === actor.userId })), deleted,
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
  app.get("/api/field/visits/:id/assets/:assetId/transcript", transcript);
  // For the live text while recording. Each connection needs a new link.
  app.post("/api/field/live", async (c) => {
    if (!deps.liveUrl && !gradiumConfigured()) throw new HTTPException(503, { message: "Live text is not set up" });
    if (!speechLimit.allow(`live:${c.get("actor").userId}`)) throw new HTTPException(429, { message: "Too many requests" });
    const url = await (deps.liveUrl ?? liveSpeechUrl)().catch((err: unknown) => {
      console.error("[live]", err instanceof Error ? err.message : err);
      throw new HTTPException(502, { message: "Live text isn't available right now" });
    });
    return c.json({ url });
  });
  app.delete("/api/field/visits/:id/assets/:assetId", async (c) => {
    await visits.deleteAsset(c.get("actor"), id(c), id(c, "assetId"));
    return c.json(await fieldView(c.get("actor"), id(c)));
  });
  app.post("/api/field/visits/:id/check", async (c) => {
    limited(analysisLimit, c.get("actor").userId);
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
    const current = visit.result !== null && visit.result_version === visit.version;
    return spoken(c, () => speech.say(spokenSteps(current, nextSteps(visit))));
  });
  // The server decides what is said: a phone can't have any text read aloud.
  app.get("/api/field/visits/:id/shots/:slot/speech.wav", async (c) => {
    const visit = await visits.get(c.get("actor"), id(c));
    const slot = imageSlots(visit.checklist).find((s) => s.partId === c.req.param("slot"));
    if (!slot) throw new DomainError(404, "Unknown photo slot");
    return spoken(c, () => speech.instruction(spokenShot(slot)));
  });
  app.get("/api/field/visits/:id/assets/:assetId/speech.wav", async (c) => {
    const visit = await visits.get(c.get("actor"), id(c));
    const asset = (await visits.assets(visit.id)).find((a) => a.id === id(c, "assetId"));
    if (!asset?.check_result) throw new DomainError(404, "This photo hasn't been checked yet");
    const slot = imageSlots(visit.checklist).find((s) => s.partId === asset.hint_part_id);
    return spoken(c, () => speech.say(spokenCheck(asset.check_result!, slot)));
  });
  const spoken = async (c: Context<Env>, make: () => Promise<Uint8Array<ArrayBuffer>>) => {
    if (!speaks()) throw new HTTPException(503, { message: "Speech is not set up" });
    if (!speechLimit.allow(c.get("actor").userId)) throw new HTTPException(429, { message: "Too many requests" });
    const audio = await make().catch((err: unknown) => {
      console.error("[speech]", err);
      throw new HTTPException(502, { message: "This could not be read aloud" });
    });
    return c.body(audio, 200, { "Content-Type": "audio/wav" });
  };

  // ---- Planner workspace: everything below needs a session
  app.use("/api/*", async (c, next) => {
    if (/^\/api\/(field|customer|v1)\//.test(c.req.path)) return next();
    const token = getCookie(c, COOKIE);
    const actor = token ? await sessionActor(db, token) : undefined;
    if (!actor || actor.role === "field") return c.json({ error: "Please sign in" }, 401);
    c.set("actor", actor);
    await next();
  });

  app.get("/api/me", async (c) => {
    const { name, role, userId } = c.get("actor");
    const [user] = await db.query<{ phone: string | null; codes: number }>("SELECT phone, jsonb_array_length(recovery_hashes) AS codes FROM users WHERE id = $1", [userId]);
    return c.json({ name, role, twoStep: user?.phone ? { phone: maskPhone(user.phone), recoveryCodes: user.codes } : null, features: { speech: speaks(), sms: verifications.available, traces: clickhouseConfigured(), rules: tavilyConfigured() } });
  });

  // Turning two-step sign-in on or off needs the password and a code, so an open browser isn't enough.
  app.post("/api/me/two-step", bodyLimit({ maxSize: 4096 }), async (c) => {
    const input = await body(c, z.object({ password: z.string().max(200), phone: z.string().max(40).nullable() }));
    const { userId } = c.get("actor");
    if (!loginLimit.allow(`two-step:${userId}`)) return c.json({ error: "Too many attempts. Please wait ten minutes." }, 429);
    if (!(await checkPassword(db, userId, input.password))) return c.json({ error: "The password is wrong" }, 403);
    const [user] = await db.query<{ phone: string | null }>("SELECT phone FROM users WHERE id = $1", [userId]);
    if (input.phone !== null && user?.phone) throw new DomainError(409, "Turn two-step sign-in off before changing the number");
    if (input.phone === null && !user?.phone) throw new DomainError(409, "Two-step sign-in is already off");
    const phone = input.phone === null ? user!.phone! : parsePhone(input.phone);
    const { challenge, sent } = await verifications.start(input.phone === null ? "disable" : "enable", userId, phone);
    // Without a text message, only turning it off can continue, with a recovery code.
    if (!sent && input.phone !== null) throw new DomainError(503, "The code couldn't be sent. Check the number and try again in a minute.");
    return c.json({ challenge, sent, phone: maskPhone(phone) });
  });
  app.post("/api/me/two-step/confirm", bodyLimit({ maxSize: 4096 }), async (c) => {
    const { challenge, code } = await body(c, codeInput);
    const { userId } = c.get("actor");
    const row = await verifications.attempt(challenge, ["enable", "disable"]);
    if (row.subject_id !== userId) throw new DomainError(401, "This code has expired. Please ask for a new one.", { expired: true });
    if (row.purpose === "disable" && code.replace(/\W/g, "").length > 6) {
      if (!(await useRecoveryCode(db, userId, code))) throw new DomainError(403, "That recovery code is wrong or was already used");
      await verifications.finish(row);
    } else await verifications.checkCode(row, code);
    const session = getCookie(c, COOKIE)!;
    const recoveryCodes = await db.tx(async (sql) => {
      await sql.query("UPDATE users SET phone = $2, recovery_hashes = '[]' WHERE id = $1", [userId, row.purpose === "enable" ? row.phone : null]);
      // Other browsers signed in with only a password (or before this change) have to sign in again.
      await sql.query("DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2", [userId, hashToken(session)]);
      return row.purpose === "enable" ? createRecoveryCodes(sql, userId) : [];
    });
    return c.json({ recoveryCodes });
  });

  // Access for other systems. Only admins can hand it out.
  app.use("/api/integrations/*", async (c, next) => {
    if (c.get("actor").role !== "admin") return c.json({ error: "Only admins can manage connections" }, 403);
    await next();
  });
  app.get("/api/integrations/all", async (c) => {
    const { orgId } = c.get("actor");
    const [tokens, webhooks] = await Promise.all([
      db.query(`SELECT id, name, scopes, created_at AS "createdAt", last_used_at AS "lastUsedAt" FROM api_tokens WHERE org_id = $1 AND revoked_at IS NULL ORDER BY created_at`, [orgId]),
      db.query(
        `SELECT w.id, w.url, d.status, d.last_result AS "lastResult", d.created_at AS "lastSentAt" FROM webhooks w
         LEFT JOIN LATERAL (SELECT * FROM webhook_deliveries x WHERE x.webhook_id = w.id ORDER BY x.created_at DESC LIMIT 1) d ON true
         WHERE w.org_id = $1 AND w.deleted_at IS NULL ORDER BY w.created_at`, [orgId],
      ),
    ]);
    return c.json({ tokens, webhooks });
  });
  // Tokens and signing secrets are shown once.
  app.post("/api/integrations/tokens", bodyLimit({ maxSize: 4096 }), async (c) => {
    const input = await body(c, z.object({ name: text(60), scopes: z.array(z.enum(SCOPES)).min(1) }));
    return c.json({ token: await createApiToken(db, c.get("actor"), input.name, [...new Set(input.scopes)]) }, 201);
  });
  app.delete("/api/integrations/tokens/:id", async (c) => {
    await db.query("UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL", [id(c), c.get("actor").orgId]);
    return c.body(null, 204);
  });
  app.post("/api/integrations/webhooks", bodyLimit({ maxSize: 4096 }), async (c) => {
    const url = parseWebhookUrl((await body(c, z.object({ url: text(500) }))).url);
    const { orgId } = c.get("actor");
    const [count] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM webhooks WHERE org_id = $1 AND deleted_at IS NULL", [orgId]);
    if (count!.n >= 5) throw new DomainError(409, "You can have up to five addresses");
    const secret = newWebhookSecret();
    await db.query("INSERT INTO webhooks (org_id, url, secret) VALUES ($1, $2, $3)", [orgId, url, secret]);
    return c.json({ secret }, 201);
  });
  app.delete("/api/integrations/webhooks/:id", async (c) => {
    await db.query("UPDATE webhooks SET deleted_at = now() WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL", [id(c), c.get("actor").orgId]);
    return c.body(null, 204);
  });

  app.get("/api/events", (c) => {
    const { orgId } = c.get("actor");
    // Browsers reconnect by themselves, which checks the session again.
    const until = Date.now() + 15 * 60_000;
    return streamSSE(c, async (stream) => {
      const resume = Number(c.req.header("last-event-id"));
      let last = Number.isSafeInteger(resume) && resume > 0 ? resume
        : (await db.query<{ id: number }>("SELECT COALESCE(max(id), 0)::bigint AS id FROM events WHERE org_id = $1", [orgId]))[0]!.id;
      let quiet = 0;
      // Reading from the table (not memory) also works when another instance made the change.
      while (!stream.aborted && !stream.closed && Date.now() < until) {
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
    const input = await body(c, newVisit);
    const { id: visitId } = await visits.create(c.get("actor"), {
      checklist: await checklistFor(input.checklist), customerName: input.customer, address: input.address, scheduledAt: input.scheduledAt, assigneeId: input.assigneeId,
    });
    return c.json({ id: visitId }, 201);
  });

  const plannerView = async (actor: Actor, visitId: string) => {
    const visit = await visits.get(actor, visitId);
    const [assets, tasks, jobs, activity, request, drafts] = await Promise.all([
      visits.assets(visit.id), visits.tasks(visit.id), visits.jobs(visit.id), visits.activity(visit.id), customers.current(visit.id), visits.drafts(visit.id),
    ]);
    const analysis = jobs.find((j) => j.kind === "analyse");
    return {
      id: visit.id, customer: visit.customer_name, address: visit.address, scheduledAt: visit.scheduled_at, status: visit.status,
      assignee: visit.assignee_id && { id: visit.assignee_id, name: visit.assignee_name },
      checklist: visit.checklist, assets: assets.map(assetView), tasks, activity, steps: nextSteps(visit), customerRequest: request,
      drafts: drafts.map((d) => ({ id: d.id, createdBy: d.created_by, audience: d.audience, reason: d.reason, tasks: d.tasks })),
      result: visit.result && {
        stage1: visit.result.stage1, segments: visit.result.segments, stage3: visit.result.stage3,
        summary: visit.result.conversations.map((x) => x.summary).filter(Boolean),
      },
      analysis: {
        running: analysis?.status === "queued" || analysis?.status === "running", progress: analysis?.progress ?? "",
        failed: analysis?.status === "failed", current: visit.result_version === visit.version,
        reading: jobs.some((j) => j.kind === "transcribe" && (j.status === "queued" || j.status === "running")),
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

  const taskInputs = z.array(z.object({ kind: z.enum(["photo", "question"]), targetId: z.string().max(100), instructions: z.string().trim().max(500) })).min(1).max(30);
  action("analyse", (_, actor, visitId) => {
    limited(analysisLimit, actor.userId);
    return visits.check(actor, visitId);
  });
  action("assign", async (c, actor, visitId) => visits.assign(actor, visitId, (await body(c, z.object({ assigneeId: uuid.nullable() }))).assigneeId));
  action("details", async (c, actor, visitId) => {
    const v = await body(c, z.object({ customer: text(120), address: z.string().trim().max(200), scheduledAt: z.iso.datetime({ offset: true }) }));
    await visits.updateDetails(actor, visitId, { customerName: v.customer, address: v.address, scheduledAt: v.scheduledAt });
  });
  action("approve", async (c, actor, visitId) => visits.approve(actor, visitId, (await body(c, z.object({ acceptOpen: z.boolean() }))).acceptOpen));
  action("reopen", (_, actor, visitId) => visits.reopen(actor, visitId));
  action("send-back", async (c, actor, visitId) => {
    const { tasks, draftId } = await body(c, z.object({ tasks: taskInputs, draftId: uuid.optional() }));
    await visits.sendBack(actor, visitId, tasks, draftId);
  });
  action("draft/dismiss", async (c, actor, visitId) => visits.dismissDraft(actor, visitId, (await body(c, z.object({ draftId: uuid }))).draftId));
  action("customer/cancel", (_, actor, visitId) => customers.cancel(actor, visitId));
  // The secret is in the part after "#", which browsers never send to a server, so it can't end up in logs.
  app.post("/api/visits/:id/customer", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const input = await body(c, z.object({ phone: z.string().max(40), message: z.string().trim().max(500).default(""), tasks: taskInputs, draftId: uuid.optional() }));
    return c.json({ path: `/customer#${await customers.create(c.get("actor"), id(c), input)}` }, 201);
  });
  app.post("/api/visits/:id/customer/link", async (c) => c.json({ path: `/customer#${await customers.renewLink(c.get("actor"), id(c))}` }));

  /** Takes a file as it is. Its content decides what it becomes, not its name. */
  app.put("/api/visits/:id/materials/:assetId", bodyLimit({ maxSize: 25 * MB }), async (c) => {
    const actor = c.get("actor");
    limited(uploadLimit, actor.userId);
    const q = z.object({ name: text(200), consentAt: z.iso.datetime({ offset: true }).optional() }).parse(c.req.query());
    const visit = await visits.get(actor, id(c));
    const assetId = id(c, "assetId");
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const add = async (kind: AssetRow["kind"], extra: { transcript?: ReturnType<typeof parseTranscript>; consentAt?: string } = {}) => {
      const { asset } = await visits.addAsset(actor, visit.id, { id: assetId, kind, name: q.name, bytes, capturedAt: new Date().toISOString(), ...extra });
      return c.json({ id: asset.id, kind: asset.kind }, 201);
    };
    if (audioType(bytes)) return add("conversation", { consentAt: q.consentAt });
    const image = imageType(bytes);
    if (image) {
      if (bytes.length > 14 * MB) throw new DomainError(400, "This picture is too large. The limit is 14 MB.");
      // If this check fails, it's handled as a photo: the photo check will then say what's wrong with it.
      const isDocument = await (deps.isDocument ?? isDocumentPhoto)({ bytes, mime: image.mime }, deps.models.stage1).catch((err: unknown) => {
        console.error("[materials]", err instanceof Error ? err.message : err);
        return false;
      });
      return add(isDocument ? "document" : "photo");
    }
    // Transcripts exported from other systems.
    if (bytes[0] === 0x7b) {
      try {
        return await add("transcript", { transcript: parseTranscript(JSON.parse(new TextDecoder().decode(bytes))) });
      } catch (err) {
        if (err instanceof DomainError) throw err; // otherwise: not a transcript, so it's read as text
      }
    }
    if (documentType(bytes)) return add("document");
    return bad("This type of file isn't supported. Add photos, recordings, PDFs or text files.");
  });
  app.delete("/api/visits/:id/assets/:assetId", async (c) => {
    await visits.deleteAsset(c.get("actor"), id(c), id(c, "assetId"));
    return c.json(await plannerView(c.get("actor"), id(c)));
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
  app.get("/api/visits/:id/assets/:assetId/transcript", transcript);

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
      return c.json({ evalReport, clickhouse: await labReport((await visits.list(c.get("actor"))).map((v) => v.id)) });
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
