import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { basicAuth } from "hono/basic-auth";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { ZodError } from "zod";
import {
  clickhouseConfigured, gradiumConfigured, hasRuleLookup, imageSlots, labReport, lookupRules, synthesizeWav, tavilyConfigured, transcribeWav,
  type Checklist, type RuleSource,
} from "@svc/core";
import type { Runner } from "./runner.js";
import type { Visit, VisitStore } from "./store.js";
import { imageType, isWav, parseAnswer, parseChecklist, parseTranscript } from "./validate.js";

const MB = 1024 * 1024;
const MAX_PHOTOS = 80;

/** Neutral on purpose: read aloud in the customer's home, so it names missing photos, never hazards or costs. */
export function readinessText(visit: Visit): string {
  if (!visit.result) return "This visit has not been analysed yet.";
  const titles = new Map(imageSlots(visit.checklist).map((s) => [s.partId, s.partTitle.replace(/\s*\(.*?\)/g, "")]));
  const open = (status: string) =>
    [...new Set(visit.result!.stage3.slots.filter((s) => s.required && s.status === status).map((s) => titles.get(s.partId)!))].slice(0, 6);
  const missing = open("missing");
  const retake = open("needs_human");
  if (visit.result.stage3.slots.some((s) => s.status === "stage_error")) return "Some photos could not be checked yet. Please run the check again.";
  if (!missing.length && !retake.length) return "All required photos are there.";
  return [
    missing.length ? `These photos are still missing: ${missing.join(", ")}.` : "",
    retake.length ? `Please retake: ${retake.join(", ")}.` : "",
  ].filter(Boolean).join(" ");
}

export function createApp(deps: {
  store: VisitStore;
  runner: Runner;
  uploadDir: string;
  defaultChecklist: () => Promise<Checklist>;
  resetFixture: (fixtureId: string) => Promise<Visit>;
  evalFile: string;
  webDir: string;
  password?: string;
}) {
  const { store, runner } = deps;
  const app = new Hono();
  const rules = new Map<string, RuleSource[]>();

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"], imgSrc: ["'self'", "blob:", "data:"], mediaSrc: ["'self'", "blob:"], styleSrc: ["'self'", "'unsafe-inline'"],
        objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"],
      },
      permissionsPolicy: { microphone: ["self"], camera: ["self"] },
    }),
  );
  // Visits contain personal data. Without a password the app only answers on this machine. Checking the Host
  // header also covers tunnels, which connect from localhost, and DNS rebinding.
  if (deps.password) app.use(basicAuth({ username: "planner", password: deps.password }));
  else
    app.use(async (c, next) => {
      const host = new URL(c.req.url).hostname;
      const forwarded = c.req.header("x-forwarded-for") ?? c.req.header("cf-connecting-ip");
      if (forwarded || !["localhost", "127.0.0.1", "[::1]"].includes(host)) return c.text("Set APP_PASSWORD to use this app from another device.", 403);
      await next();
    });
  // A custom header can't be sent cross-site without CORS, which this app never grants: CSRF protection.
  app.use("/api/*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.header("x-requested-with") !== "svc") return c.json({ error: "Missing request header" }, 403);
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      const res = err.getResponse();
      return err.res ? res : c.json({ error: err.message }, err.status);
    }
    if (err instanceof ZodError) return c.json({ error: `Invalid file or input: ${err.issues[0]?.path.join(".")} ${err.issues[0]?.message}` }, 400);
    console.error(err);
    return c.json({ error: "Something went wrong on the server. Details are in its log." }, 500);
  });

  const bad = (message: string): never => {
    throw new HTTPException(400, { message });
  };
  /** Keeps "too large" from bodyLimit as it is; anything else is a broken upload. */
  const badForm = (err: unknown): never => {
    if (err instanceof Error && err.name === "BodyLimitError") throw err;
    return bad("The upload could not be read");
  };
  const find = (id: string): Visit => {
    const visit = store.get(id);
    if (!visit) throw new HTTPException(404, { message: "Visit not found" });
    return visit;
  };
  const attempt = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof ZodError || err instanceof HTTPException) throw err;
      return bad(err instanceof Error ? err.message : "Invalid input");
    }
  };
  const readJson = async (file: File, label: string): Promise<unknown> => {
    const text = await file.text();
    return attempt(() => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error(`${label} is not valid JSON`);
      }
    });
  };
  const view = (v: Visit) => ({
    id: v.id,
    title: v.title,
    isDemo: Boolean(v.fixtureId),
    checklist: v.checklist,
    photos: v.photos.map(({ photoId, name, addedLater }) => ({ photoId, name, addedLater })),
    sources: v.sources.map(({ sourceId, name, kind }) => ({ sourceId, name, kind })),
    result: v.result && {
      stage1: v.result.stage1, segments: v.result.segments, stage3: v.result.stage3,
      summary: v.result.conversations.map((x) => x.summary).filter(Boolean),
    },
    run: runner.state(v.id),
  });
  async function savePhotos(files: File[]) {
    const checked = await Promise.all(
      files.map(async (f) => {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const type = imageType(bytes);
        return type ? { bytes, type, name: f.name.slice(0, 120) } : bad(`${f.name.slice(0, 80)} is not a JPEG, PNG or WebP photo`);
      }),
    );
    await mkdir(deps.uploadDir, { recursive: true });
    return Promise.all(
      checked.map(async ({ bytes, type, name }) => {
        const path = join(deps.uploadDir, `${randomUUID()}${type.ext}`);
        await writeFile(path, bytes);
        return { path, name };
      }),
    );
  }
  const addPhotos = (v: Visit, files: Array<{ path: string; name: string }>, addedLater: boolean) => {
    for (const f of files) v.photos.push({ ...f, addedLater, photoId: `photo_${String(v.photos.length + 1).padStart(3, "0")}` });
  };
  const formFiles = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((f): f is File => f instanceof File && f.size > 0);

  app.get("/api/config", (c) => c.json({ gradium: gradiumConfigured(), clickhouse: clickhouseConfigured(), tavily: tavilyConfigured() }));

  app.get("/api/visits", (c) => c.json(store.list().map((v) => ({ id: v.id, title: v.title, analysed: Boolean(v.result) }))));

  app.post("/api/visits", bodyLimit({ maxSize: 200 * MB }), async (c) => {
    const form = await c.req.parseBody({ all: true }).catch(badForm);
    const photos = formFiles(form.photos);
    const [transcriptFile] = formFiles(form.transcript);
    const [checklistFile] = formFiles(form.checklist);
    if (!photos.length && !transcriptFile) bad("Add photos, a transcript, or both");
    if (photos.length > MAX_PHOTOS) bad(`At most ${MAX_PHOTOS} photos per visit`);
    const visit: Visit = {
      id: randomUUID(),
      title: (typeof form.title === "string" && form.title.trim().slice(0, 120)) || "New visit",
      checklist: checklistFile ? await readJson(checklistFile, "The checklist").then((j) => attempt(() => parseChecklist(j))) : await deps.defaultChecklist(),
      photos: [],
      sources: transcriptFile
        ? [{ sourceId: "t1", kind: "transcript", name: transcriptFile.name.slice(0, 120), transcript: parseTranscript(await readJson(transcriptFile, "The transcript")) }]
        : [],
      locks: {},
    };
    addPhotos(visit, await savePhotos(photos), false);
    store.save(visit);
    runner.start(visit.id);
    return c.json({ id: visit.id }, 201);
  });

  app.get("/api/visits/:id", (c) => c.json(view(find(c.req.param("id")))));

  app.post("/api/visits/:id/run", (c) => {
    const { id } = find(c.req.param("id"));
    runner.start(id);
    return c.json(view(find(id)));
  });

  app.post("/api/visits/:id/reset", async (c) => {
    const { id, fixtureId } = find(c.req.param("id"));
    if (!fixtureId) return bad("Only demo visits can be reset");
    if (runner.state(id).running) throw new HTTPException(409, { message: "Wait until the analysis has finished" });
    store.save(await deps.resetFixture(fixtureId));
    return c.json(view(find(id)));
  });

  app.put("/api/visits/:id/items/:itemId", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const { id, checklist } = find(c.req.param("id"));
    const itemId = c.req.param("itemId");
    const json: unknown = await c.req.json().catch(() => bad("Invalid JSON"));
    const value = attempt(() => parseAnswer(checklist, itemId, json));
    store.update(id, (v) => {
      // "Seen" is what the planner's screen was based on, not photos that are still being analysed.
      const analysed = v.result ? [...v.result.stage1.map((p) => p.photoId), ...v.result.conversations.map((x) => x.sourceId)] : [];
      v.locks[itemId] = { value, seen: analysed };
    });
    runner.start(id);
    return c.json(view(find(id)));
  });

  app.delete("/api/visits/:id/items/:itemId", (c) => {
    const { id } = find(c.req.param("id"));
    store.update(id, (v) => {
      delete v.locks[c.req.param("itemId")];
    });
    runner.start(id);
    return c.json(view(find(id)));
  });

  app.post("/api/visits/:id/photos", bodyLimit({ maxSize: 100 * MB }), async (c) => {
    const { id, photos } = find(c.req.param("id"));
    const files = formFiles((await c.req.parseBody({ all: true }).catch(badForm)).photos);
    if (!files.length) bad("No photos received");
    if (photos.length + files.length > MAX_PHOTOS) bad(`At most ${MAX_PHOTOS} photos per visit`);
    const saved = await savePhotos(files);
    store.update(id, (v) => addPhotos(v, saved, true));
    runner.start(id);
    return c.json(view(find(id)));
  });

  app.get("/api/visits/:id/photos/:photoId", async (c) => {
    const photo = find(c.req.param("id")).photos.find((p) => p.photoId === c.req.param("photoId"));
    if (!photo) return c.notFound();
    const bytes = new Uint8Array(await readFile(photo.path));
    return c.body(bytes, 200, { "Content-Type": imageType(bytes)?.mime ?? "application/octet-stream" });
  });

  app.post("/api/visits/:id/notes", bodyLimit({ maxSize: 15 * MB }), async (c) => {
    const { id } = find(c.req.param("id"));
    if (!gradiumConfigured()) throw new HTTPException(503, { message: "Voice notes need GRADIUM_API_KEY" });
    const wav = new Uint8Array(await c.req.arrayBuffer());
    if (!isWav(wav)) bad("The recording is not a WAV file");
    const spoken = await transcribeWav(wav).catch((err: unknown) => {
      console.error(err);
      throw new HTTPException(502, { message: "The voice note could not be transcribed. Please try again." });
    });
    // The service streams short pieces. Join them into sentences, so quotes and citations stay readable.
    const segments: Array<{ timeSeconds: number; speaker: string; text: string }> = [];
    for (const s of spoken) {
      const last = segments.at(-1);
      if (last && !/[.!?]$/.test(last.text)) last.text += ` ${s.text}`;
      else segments.push({ timeSeconds: s.startSeconds, speaker: "Consultant", text: s.text });
    }
    if (!segments.length) throw new HTTPException(422, { message: "No speech was recognised" });
    store.update(id, (v) => {
      const n = v.sources.filter((s) => s.kind === "voice_note").length + 1;
      const meetingName = "Voice note recorded on site by the consultant, who is the only speaker";
      v.sources.push({ sourceId: `note${n}`, kind: "voice_note", name: `Voice note ${n}`, transcript: { meetingName, segments } });
    });
    runner.start(id);
    return c.json({ text: segments.map((s) => s.text).join(" ") });
  });

  app.get("/api/visits/:id/readiness", (c) => c.json({ text: readinessText(find(c.req.param("id"))) }));

  app.get("/api/visits/:id/readiness.wav", async (c) => {
    const text = readinessText(find(c.req.param("id")));
    if (!gradiumConfigured()) throw new HTTPException(503, { message: "Spoken checks need GRADIUM_API_KEY" });
    const audio = await synthesizeWav(text).catch((err: unknown) => {
      console.error(err);
      throw new HTTPException(502, { message: "The text could not be spoken" });
    });
    return c.body(audio, 200, { "Content-Type": "audio/wav" });
  });

  app.get("/api/rules/:type", async (c) => {
    const type = c.req.param("type");
    if (!hasRuleLookup(type)) return c.notFound();
    if (!tavilyConfigured()) throw new HTTPException(503, { message: "Rule lookup needs TAVILY_API_KEY" });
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
      return c.json({ evalReport, clickhouse: null, clickhouseError: "ClickHouse could not be reached. Details are in the server log." });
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
