import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadChecklist, stageModelsFromEnv, type PipelineResult, type runPipeline } from "@svc/core";
import { createApp } from "../src/app.js";
import { spokenSteps } from "../src/speech.js";
import { createPairingCode, hashPassword, RateLimit, type Actor } from "../src/auth.js";
import { openDb, type Db } from "../src/db.js";
import { exportVisit } from "../src/export.js";
import { LocalStorage } from "../src/storage.js";
import { parseAnswer, parseChecklist } from "../src/validate.js";
import { DomainError, nextSteps, photoCheck, Visits } from "../src/visits.js";
import { toTranscript, Worker } from "../src/worker.js";

const checklist = await loadChecklist(fileURLToPath(new URL("../../../fixtures/checklists/conditional.json", import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), "svc-"));
const storage = new LocalStorage(dir);
const SLOT = "tile-photo-1";
const JPEG = (n = 0) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, n]);
const WAV = new Uint8Array([...new TextEncoder().encode("RIFF0000WAVE"), ...new Array<number>(40).fill(0)]);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const now = () => new Date().toISOString();

let db: Db, visits: Visits, app: ReturnType<typeof createApp>, planner: Actor, tom: Actor, eva: Actor, stranger: Actor;
before(async () => {
  db = await openDb({});
  visits = new Visits(db, storage);
});
after(() => db.close());
beforeEach(async () => {
  await db.query("TRUNCATE orgs CASCADE");
  const org = async (name: string) => (await db.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [name]))[0]!.id;
  const hash = await hashPassword("correct horse");
  const user = async (orgId: string, name: string, role: Actor["role"]): Promise<Actor> => {
    const login = role === "field" ? [null, null] : [`${name.toLowerCase()}@example.test`, hash];
    const [u] = await db.query<{ id: string }>("INSERT INTO users (org_id, name, role, email, password_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id", [orgId, name, role, ...login]);
    return { userId: u!.id, orgId, name, role };
  };
  const a = await org("A");
  planner = await user(a, "Paula", "planner");
  tom = await user(a, "Tom", "field");
  eva = await user(a, "Eva", "field");
  stranger = await user(await org("B"), "Sam", "planner");
  app = createApp({ db, storage, visits, defaultChecklist: async () => checklist, evalFile: "none", webDir: dir, secureCookies: false, trustProxy: false, models: stageModelsFromEnv({}) });
});

const newVisit = async () => (await visits.create(planner, { checklist, customerName: "C", address: "", scheduledAt: now(), assigneeId: tom.userId })).id;
const photo = (visitId: string, o: Partial<Parameters<Visits["addAsset"]>[2]> = {}, actor = tom) =>
  visits.addAsset(actor, visitId, { id: randomUUID(), kind: "photo", name: "p.jpg", bytes: JPEG(), capturedAt: now(), ...o });
const domain = (status: number) => (e: unknown) => e instanceof DomainError && e.status === status;
const result = (over: object = {}) =>
  ({ stage1: [], conversations: [], segments: [], stage3: { items: [], slots: [], flags: [], calls: [], meta: { model: "m" }, ...over } }) as unknown as PipelineResult;
const stage1 = (async (o: { photos: Array<{ photoId: string }> }) =>
  o.photos.map((p) => ({ photoId: p.photoId, status: "ok", meta: {}, output: { caption: "c", quality: { usable: true, issues: [], note: "" }, slotMatches: [] } }))) as never;
const worker = (o: Partial<ConstructorParameters<typeof Worker>[2]> = {}) =>
  new Worker(db, storage, { models: {} as never, photoConcurrency: 1, stage1, pipeline: async () => result(), ...o });
const drain = async (w: Worker) => {
  while (await w.runOnce()) { /* run all due jobs */ }
};

test("other companies and unassigned workers can't see a visit", async () => {
  const id = await newVisit();
  assert.equal((await visits.get(tom, id)).id, id);
  await assert.rejects(visits.get(eva, id), domain(404));
  await assert.rejects(visits.get(stranger, id), domain(404));
  await assert.rejects(photo(id, {}, eva), domain(404));
  assert.equal((await visits.list(eva)).length, 0);
  await assert.rejects(visits.approve(tom, id, true), domain(403));
  await assert.rejects(visits.assign(planner, id, stranger.userId), domain(400));
  const details = { customerName: "New name", address: "Street 1", scheduledAt: now() };
  await assert.rejects(visits.updateDetails(tom, id, details), domain(403));
  await visits.updateDetails(planner, id, details);
  assert.equal((await visits.get(tom, id)).address, "Street 1");
});

test("a repeated upload is one file; damaged, reused or fake uploads are refused", async () => {
  const id = await newVisit();
  const asset = { id: randomUUID(), bytes: JPEG(1), sha256: sha(JPEG(1)) };
  const both = await Promise.all([photo(id, asset), photo(id, asset)]);
  assert.deepEqual(both.map((r) => r.created).sort(), [false, true]);
  assert.equal((await photo(id, asset)).created, false);
  assert.equal((await visits.assets(id)).length, 1);
  await assert.rejects(photo(id, { ...asset, bytes: JPEG(2), sha256: sha(JPEG(2)) }), domain(409));
  await assert.rejects(photo(id, { sha256: sha(JPEG(9)) }), domain(400));
  await assert.rejects(photo(id, { bytes: new TextEncoder().encode("<svg>") }), domain(400));
  await assert.rejects(photo(id, { hintPartId: "nope" }), domain(400));
  const labels = (await Promise.all([photo(id), photo(id), photo(id)])).map((r) => r.asset.label).sort();
  assert.deepEqual(labels, ["photo_002", "photo_003", "photo_004"]);
});

test("submit waits for every captured file and can be repeated", async () => {
  const id = await newVisit();
  const { asset } = await photo(id);
  const pending = randomUUID();
  await assert.rejects(visits.submit(tom, id, [asset.id, pending]), (e: unknown) => e instanceof DomainError && (e.data.missingAssets as string[])[0] === pending);
  await visits.submit(tom, id, [asset.id]);
  await visits.submit(tom, id, [asset.id]);
  assert.equal((await visits.get(tom, id)).status, "submitted");
  await assert.rejects(photo(id), domain(409));
  await drain(worker());
  assert.equal((await visits.get(tom, id)).status, "in_review");
});

test("send back, new evidence or a reason, resubmit, approve, export", async () => {
  const id = await newVisit();
  const first = (await photo(id)).asset;
  await visits.submit(tom, id, [first.id]);
  await drain(worker());
  await visits.sendBack(planner, id, [
    { kind: "photo", targetId: SLOT, instructions: "Closer" },
    { kind: "question", targetId: "pitch", instructions: "" },
  ]);
  const tasks = await visits.tasks(id);
  const photoTask = tasks.find((t) => t.kind === "photo")!;
  const questionTask = tasks.find((t) => t.kind === "question")!;
  await assert.rejects(visits.submit(tom, id, []), (e: unknown) => e instanceof DomainError && (e.data.openTasks as string[]).length === 2);
  const second = (await photo(id, { hintPartId: SLOT, taskId: photoTask.id })).asset;
  await visits.skipTask(tom, id, questionTask.id, "Customer not at home");
  await visits.submit(tom, id, [first.id, second.id]);
  assert.deepEqual((await visits.tasks(id)).map((t) => t.status).sort(), ["cancelled", "done"]);
  await assert.rejects(visits.approve(planner, id, true), domain(409));
  const open = result({ slots: [{ partId: SLOT, itemId: "tile-photo", status: "missing", required: true, photoIds: [], rejected: [], note: "" }] });
  await drain(worker({ pipeline: async () => open }));
  await assert.rejects(visits.approve(planner, id, false), (e: unknown) => e instanceof DomainError && e.data.openPoints === 1);
  await visits.approve(planner, id, true);
  const approved = await visits.get(planner, id);
  assert.equal(exportVisit(approved, await visits.assets(id))!.visit.status, "approved");
  await assert.rejects(visits.setAnswer(planner, id, "pitch", { partIds: [], text: "30" }), domain(409));
  const types = (await visits.activity(id)).map((e) => e.type);
  for (const t of ["visit.sent_back", "task.skipped", "visit.approved"]) assert.ok(types.includes(t), t);
});

test("a result that misses a change is dropped and the visit is analysed again", async () => {
  const id = await newVisit();
  await photo(id);
  await visits.check(tom, id);
  const locks: number[] = [];
  const pipeline: typeof runPipeline = async (o) => {
    locks.push(o.locks?.size ?? 0);
    if (locks.length === 1) await visits.setAnswer(planner, id, "fuel", { partIds: ["fuel-gas"], text: "" });
    return result();
  };
  await drain(worker({ pipeline }));
  assert.deepEqual(locks, [0, 1]);
  const visit = await visits.get(planner, id);
  assert.equal(visit.result_version, visit.version);
});

test("a job survives a crashed worker, and the crashed worker can't save late", async () => {
  const id = await newVisit();
  await photo(id);
  await drain(worker());
  await visits.check(tom, id);
  let release = () => {};
  const started = new Promise<void>((ready) => {
    const crashed = worker({ leaseSeconds: 600, pipeline: () => new Promise((r) => { release = () => r(result({ flags: ["late"] })); ready(); }) });
    late = crashed.runOnce();
  });
  await started;
  await db.query("UPDATE jobs SET lease_until = now() - interval '1 second' WHERE status = 'running'");
  await drain(worker({ pipeline: async () => result({ flags: ["good"] }) }));
  release();
  await late;
  assert.deepEqual((await visits.get(planner, id)).result!.stage3.flags, ["good"]);
});
let late: Promise<unknown>;

test("failed jobs are retried, then reported as failed", async () => {
  const id = await newVisit();
  await photo(id);
  await drain(worker());
  await visits.check(tom, id);
  const failing = worker({ pipeline: async () => { throw new Error("model down"); } });
  for (let i = 0; i < 4; i++) {
    assert.equal(await failing.runOnce(), true);
    await db.query("UPDATE jobs SET run_after = now() WHERE status = 'queued'");
  }
  assert.equal(await failing.runOnce(), false);
  const job = (await visits.jobs(id)).find((j) => j.kind === "analyse")!;
  assert.deepEqual([job.status, job.error], ["failed", "model down"]);
});

test("analysis waits for transcription, and a failed one is not reported as missing evidence", async () => {
  const id = await newVisit();
  const note = await visits.addAsset(tom, id, { id: randomUUID(), kind: "voice", name: "n.wav", bytes: WAV, capturedAt: now() });
  await visits.submit(tom, id, [note.asset.id]);
  const seen: Array<[number, boolean | undefined]> = [];
  const pipeline: typeof runPipeline = async (o) => {
    seen.push([o.sources.length, o.inputsIncomplete]);
    return result();
  };
  await drain(worker({ pipeline, transcribe: async () => [{ startSeconds: 0, text: "Oil." }] }));
  assert.deepEqual(seen, [[1, false]]);

  const other = await newVisit();
  const lost = await visits.addAsset(tom, other, { id: randomUUID(), kind: "voice", name: "n.wav", bytes: WAV, capturedAt: now() });
  await visits.submit(tom, other, [lost.asset.id]);
  await db.query("UPDATE jobs SET status = 'failed' WHERE kind = 'transcribe' AND visit_id = $1", [other]);
  await drain(worker({ pipeline }));
  assert.deepEqual(seen[1], [0, true]);
});

test("HTTP: pairing once, revoking, sessions, CSRF and uploads", async () => {
  const id = await newVisit();
  const req = (path: string, init: RequestInit = {}) => app.request(`http://localhost/api${path}`, init);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    req(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-requested-with": "svc", ...headers } });

  assert.equal((await req("/visits")).status, 401);
  assert.equal((await post("/login", { email: "paula@example.test", password: "wrong" })).status, 401);
  const login = await post("/login", { email: "Paula@example.test", password: "correct horse" });
  const setCookie = login.headers.get("set-cookie")!;
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookie = setCookie.split(";")[0]!;
  assert.equal((await req("/visits", { headers: { cookie } })).status, 200);
  assert.equal((await req(`/visits/${id}/analyse`, { method: "POST", headers: { cookie } })).status, 403);
  assert.equal((await req("/visits/not-a-uuid", { headers: { cookie } })).status, 404);
  assert.equal((await req(`/visits/${id}/export`, { headers: { cookie } })).status, 409);

  const code = await createPairingCode(db, tom.userId);
  const pair = await post("/field/pair", { code, deviceName: "iPhone" });
  const { token } = (await pair.json()) as { token: string };
  assert.equal((await post("/field/pair", { code, deviceName: "Thief" })).status, 401);
  const auth = { authorization: `Bearer ${token}` };
  const mine = (await (await req("/field/visits", { headers: auth })).json()) as { visits: Array<{ shots: unknown[] }> };
  assert.deepEqual([mine.visits.length, mine.visits[0]!.shots.length], [1, 1]);
  assert.equal((await req("/visits", { headers: auth })).status, 401); // a phone is not a planner

  const asset = randomUUID();
  const url = `/field/visits/${id}/assets/${asset}?kind=photo&name=a.jpg&slot=${SLOT}&capturedAt=${encodeURIComponent(now())}`;
  const put = (headers: Record<string, string>) => req(url, { method: "PUT", body: JPEG(), headers: { ...auth, ...headers } });
  assert.equal((await put({})).status, 400);
  assert.equal((await put({ "x-content-sha256": sha(JPEG()) })).status, 201);
  assert.equal((await put({ "x-content-sha256": sha(JPEG()) })).status, 200);
  const image = await req(`/visits/${id}/assets/photo_001`, { headers: { cookie } });
  assert.deepEqual([image.status, image.headers.get("content-type")], [200, "image/jpeg"]);

  await db.query("UPDATE devices SET revoked_at = now()");
  assert.equal((await req("/field/visits", { headers: auth })).status, 401);
  await post("/logout", {}, { cookie });
  assert.equal((await req("/visits", { headers: { cookie } })).status, 401);
});

test("photo check on site: usable, right subject, requirement met", () => {
  const p = (usable: boolean, matches: object[]) =>
    ({ output: { caption: "c", quality: { usable, issues: [], note: "Blurry" }, slotMatches: matches } }) as never;
  const match = (unmet = "", confidence = 0.9) => ({ partId: SLOT, confidence, unmet, reason: "" });
  assert.deepEqual(photoCheck(p(false, [match()]), SLOT), { verdict: "retake", message: "Blurry", caption: "c", fits: [] });
  assert.equal(photoCheck(p(true, []), SLOT).verdict, "wrong_subject");
  assert.equal(photoCheck(p(true, [match("", 0.3)]), SLOT).verdict, "wrong_subject");
  assert.equal(photoCheck(p(true, [match("Sticker not visible")]), SLOT).message, "Sticker not visible");
  assert.equal(photoCheck(p(true, [match()]), SLOT).verdict, "ok");
  assert.equal(photoCheck(p(true, []), null).verdict, "ok");
  assert.deepEqual(photoCheck(p(true, [match()]), null).fits, [SLOT]);
  assert.deepEqual(photoCheck(p(true, [match("Sticker not visible")]), null).fits, []);
});

test("next steps name required gaps, and the spoken version never mentions risks", () => {
  const stage3 = {
    slots: [{ partId: SLOT, itemId: "tile-photo", status: "missing", required: true, note: "" }],
    items: [{ itemId: "fuel", status: "missing", note: "" }, { itemId: "scope", status: "missing", note: "" }],
    flags: [{ type: "asbestos_suspected", text: "asbestos" }],
  };
  const steps = nextSteps({ checklist, result: { stage3 } as unknown as PipelineResult });
  assert.deepEqual(steps.map((s) => s.id), [SLOT, "fuel"]); // "scope" isn't required
  assert.match(spokenSteps(true, steps), /Roof tile close-up.*Current heating fuel/);
  assert.doesNotMatch(spokenSteps(true, steps), /asbestos/i);
  assert.match(spokenSteps(false, []), /not been checked/);
});

test("words from the speech service become sentences", () => {
  const t = toTranscript([{ startSeconds: 0, text: "Main" }, { startSeconds: 1, text: "fuse." }, { startSeconds: 2, text: "Old" }, { startSeconds: 9, text: "Next" }]);
  assert.deepEqual(t.segments.map((s) => [s.timeSeconds, s.text]), [[0, "Main fuse."], [2, "Old"], [9, "Next"]]);
});

test("planner answers and checklists are validated, storage keys can't escape, and attempts are limited", async () => {
  const value = (partIds: string[], text = "") => ({ value: { partIds, text } });
  assert.deepEqual(parseAnswer(checklist, "fuel", value(["fuel-oil"])), { partIds: ["fuel-oil"], text: "" });
  assert.throws(() => parseAnswer(checklist, "fuel", value(["fuel-oil", "fuel-gas"])));
  assert.throws(() => parseAnswer(checklist, "sign", value([], "signed")));
  assert.throws(() => parseChecklist({ blocks: [...checklist.blocks, ...checklist.blocks] }), /unique/);
  await assert.rejects(storage.get("../../etc/passwd"));
  const limit = new RateLimit(2, 1000);
  assert.deepEqual([limit.allow("a", 0), limit.allow("a", 1), limit.allow("a", 2), limit.allow("b", 2), limit.allow("a", 2000)], [true, true, false, true, true]);
});
