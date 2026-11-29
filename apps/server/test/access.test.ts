import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { loadChecklist, parseClock, stageModelsFromEnv, toConversation, toDocument, UnreadableError, type CodeResult, type PipelineResult, type SmsVerifier } from "@svc/core";
import { createApp } from "../src/app.js";
import { createPairingCode, hashPassword, type Actor } from "../src/auth.js";
import { openDb, type Db } from "../src/db.js";
import { Speech, spokenCheck, spokenShot } from "../src/speech.js";
import { LocalStorage } from "../src/storage.js";
import { createApiToken, type Scope } from "../src/tokens.js";
import { audioType, documentType } from "../src/validate.js";
import { parsePhone } from "../src/verify.js";
import { cacheDirOf, DomainError, Visits } from "../src/visits.js";
import { deliverWebhook, isPublicAddress, parseWebhookUrl } from "../src/webhooks.js";
import { Worker } from "../src/worker.js";

const checklist = await loadChecklist(fileURLToPath(new URL("../../../fixtures/checklists/conditional.json", import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), "svc-"));
const storage = new LocalStorage(dir);
const SLOT = "tile-photo-1";
const JPEG = (n = 0) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, n]);
const M4A = new Uint8Array([0, 0, 0, 32, ...new TextEncoder().encode("ftypM4A 0000")]);
const now = () => new Date().toISOString();
const PASSWORD = "correct horse";

/** Stands in for Vonage: the code is always 123456. */
class FakeSms implements SmsVerifier {
  sent: string[] = [];
  cancelled: string[] = [];
  down = false;
  async start(phone: string) {
    if (this.down) throw new Error("down");
    this.sent.push(phone);
    return `request-${this.sent.length}`;
  }
  async check(_: string, code: string): Promise<CodeResult> {
    return code === "123456" ? "ok" : "wrong";
  }
  async cancel(id: string) {
    this.cancelled.push(id);
  }
}

let db: Db, visits: Visits, app: ReturnType<typeof createApp>, sms: FakeSms, admin: Actor, tom: Actor, stranger: Actor, said: string[];
before(async () => {
  db = await openDb({});
  visits = new Visits(db, storage);
});
after(() => db.close());
beforeEach(async () => {
  await db.query("TRUNCATE orgs CASCADE");
  await db.query("TRUNCATE verifications");
  const hash = await hashPassword(PASSWORD);
  const org = async (name: string) => (await db.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [name]))[0]!.id;
  const user = async (orgId: string, name: string, role: Actor["role"]): Promise<Actor> => {
    const login = role === "field" ? [null, null] : [`${name}@example.test`, hash];
    const [u] = await db.query<{ id: string }>("INSERT INTO users (org_id, name, role, email, password_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id", [orgId, name, role, ...login]);
    return { userId: u!.id, orgId, name, role };
  };
  const a = await org("Sonnendach GmbH");
  admin = await user(a, "ada", "admin");
  tom = await user(a, "tom", "field");
  stranger = await user(await org("Other"), "sam", "admin");
  sms = new FakeSms();
  said = [];
  const speech = new Speech(storage, async (text) => {
    said.push(text);
    return new TextEncoder().encode(text).buffer;
  });
  app = createApp({
    db, storage, visits, sms, speech, defaultChecklist: async () => checklist, evalFile: "none", webDir: dir, secureCookies: false, trustProxy: false,
    models: stageModelsFromEnv({}), liveUrl: async () => "wss://speech.example/asr?token=once", isDocument: async ({ bytes }) => bytes[4] === 7,
  });
});

const req = (path: string, init: RequestInit = {}) => app.request(`http://localhost${path}`, init);
const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  req(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", "x-requested-with": "svc", ...headers } });
const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}) => send("POST", path, body, headers);
const json = async <T = Record<string, never>>(r: Response | Promise<Response>) => (await (await r).json()) as T;
const cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;
const signIn = async (name = "ada") => ({ cookie: cookieOf(await post("/api/login", { email: `${name}@example.test`, password: PASSWORD })) });
const domain = (status: number) => (e: unknown) => e instanceof DomainError && e.status === status;
const result = (stage3: object = {}) =>
  ({ stage1: [], conversations: [], segments: [], stage3: { items: [], slots: [], flags: [], calls: [], meta: { model: "m" }, ...stage3 } }) as unknown as PipelineResult;
const worker = (o: Partial<ConstructorParameters<typeof Worker>[2]> = {}) => new Worker(db, storage, {
  models: {} as never, photoConcurrency: 1, pipeline: async () => result(),
  stage1: (async (x: { photos: Array<{ photoId: string }> }) => x.photos.map((p) => ({
    photoId: p.photoId, status: "ok", meta: {}, output: { caption: "Secret caption", quality: { usable: false, issues: [], note: "Too dark" }, slotMatches: [] },
  }))) as never,
  listen: async () => ({ segments: [{ timeSeconds: 0, speaker: "Speaker 1", text: "Hello" }, { timeSeconds: 2, speaker: "Speaker 2", text: "Hi" }] }),
  ...o,
});
const drain = async (w = worker()) => {
  while (await w.runOnce()) { /* run all due jobs */ }
};
/** A visit that is waiting for review. */
async function reviewed(stage3: object = {}) {
  const { id } = await visits.create(admin, { checklist, customerName: "Becker", address: "Secret Street 1", scheduledAt: now(), assigneeId: tom.userId, externalId: randomUUID() });
  const { asset } = await visits.addAsset(tom, id, { id: randomUUID(), kind: "photo", name: "p.jpg", bytes: JPEG(), capturedAt: now() });
  await visits.submit(tom, id, [asset.id]);
  await drain(worker({ pipeline: async () => result(stage3) }));
  return id;
}
/** Skips the waiting time between two codes. */
const later = () => db.query("UPDATE verifications SET created_at = created_at - interval '2 minutes'");

test("two-step sign-in: turned on with a code, and the password alone no longer signs in", async () => {
  const me = await signIn();
  const otherBrowser = await signIn();
  assert.equal((await post("/api/me/two-step", { password: "wrong", phone: "+49 170 1234567" }, me)).status, 403);
  assert.equal((await post("/api/me/two-step", { password: PASSWORD, phone: "0170 1234567" }, me)).status, 400); // no country code
  const start = await json<{ challenge: string }>(post("/api/me/two-step", { password: PASSWORD, phone: "+49 170 1234567" }, me));
  assert.deepEqual(sms.sent, ["491701234567"]);
  const { recoveryCodes } = await json<{ recoveryCodes: string[] }>(post("/api/me/two-step/confirm", { challenge: start.challenge, code: "123 456" }, me));
  assert.equal(recoveryCodes.length, 6);
  assert.equal((await req("/api/me", { headers: me })).status, 200);
  assert.equal((await req("/api/me", { headers: otherBrowser })).status, 401);

  const first = await post("/api/login", { email: "ada@example.test", password: PASSWORD });
  assert.equal(first.headers.get("set-cookie"), null);
  const step = await json<{ challenge: string; phone: string }>(first);
  assert.equal(step.phone, "•••• 567");
  assert.equal((await post("/api/login", { email: "ada@example.test", password: "wrong" })).status, 401);
  assert.equal((await post("/api/login/code", { challenge: step.challenge, code: "000000" })).status, 401);
  const done = await post("/api/login/code", { challenge: step.challenge, code: "123456" });
  assert.equal((await req("/api/me", { headers: { cookie: cookieOf(done) } })).status, 200);
  assert.equal((await post("/api/login/code", { challenge: step.challenge, code: "123456" })).status, 401); // used

  // No text message arrives: a recovery code works, once.
  sms.down = true;
  await later();
  const lost = await json<{ challenge: string; sent: boolean }>(post("/api/login", { email: "ada@example.test", password: PASSWORD }));
  assert.equal(lost.sent, false);
  assert.equal((await post("/api/login/code", { challenge: lost.challenge, code: "123456" })).status, 503);
  assert.equal((await post("/api/login/code", { challenge: lost.challenge, code: recoveryCodes[0] })).status, 200);
  await later();
  const again = await json<{ challenge: string }>(post("/api/login", { email: "ada@example.test", password: PASSWORD }));
  assert.equal((await post("/api/login/code", { challenge: again.challenge, code: recoveryCodes[0] })).status, 401);
});

test("older password hashes still work and become stronger at the next sign-in", async () => {
  const salt = randomBytes(16);
  const old = `${salt.toString("base64url")}.${scryptSync(PASSWORD, salt, 64).toString("base64url")}`;
  await db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [admin.userId, old]);
  const stored = async () => (await db.query<{ h: string }>("SELECT password_hash AS h FROM users WHERE id = $1", [admin.userId]))[0]!.h;
  assert.equal((await post("/api/login", { email: "ada@example.test", password: "wrong" })).status, 401);
  assert.equal(await stored(), old);
  await signIn();
  assert.match(await stored(), /^v2\./);
  assert.equal((await req("/api/me", { headers: await signIn() })).status, 200);
  const policy = (await req("/api/health")).headers.get("content-security-policy")!;
  assert.match(policy, /form-action 'self'/);
  assert.doesNotMatch(policy, /unsafe/);
});

test("codes are limited: three attempts, a pause between messages, and a maximum per hour", async () => {
  await db.query("UPDATE users SET phone = '491701234567' WHERE id = $1", [admin.userId]);
  const login = () => post("/api/login", { email: "ada@example.test", password: PASSWORD });
  const [one, two] = await Promise.all([login(), login()]);
  assert.deepEqual([one.status, two.status].sort(), [200, 429]);
  assert.equal(sms.sent.length, 1);
  const { challenge } = await json<{ challenge: string }>(one.status === 200 ? one : two);
  for (let i = 0; i < 3; i++) assert.equal((await post("/api/login/code", { challenge, code: "000000" })).status, 401);
  assert.equal((await post("/api/login/code", { challenge, code: "123456" })).status, 401); // right, but too late
  for (let i = 0; i < 4; i++) {
    await later();
    assert.equal((await login()).status, 200);
  }
  assert.deepEqual(sms.cancelled.length, 4); // only one verification per number can run
  await later();
  assert.equal((await login()).status, 429);
  assert.equal(sms.sent.length, 5);
});

test("customer link: shows nothing without the code, and only its own tasks with it", async () => {
  const id = await reviewed();
  const me = await signIn();
  const tasks = [{ kind: "photo", targetId: SLOT, instructions: "One tile, close up" }, { kind: "question", targetId: "pitch", instructions: "" }];
  const body = { phone: "+49 170 1234567", message: "Thank you!", tasks };
  assert.equal((await post(`/api/visits/${id}/customer`, body, await signIn("sam"))).status, 404);
  const { path } = await json<{ path: string }>(post(`/api/visits/${id}/customer`, body, me));
  assert.match(path, /^\/customer#/);
  const token = path.split("#")[1]!;
  assert.equal((await post(`/api/visits/${id}/customer`, body, me)).status, 409); // one open request at a time

  const opened = await (await post("/api/customer/open", { token })).text();
  assert.doesNotMatch(opened, /Becker|Secret|1701234|tile/i);
  assert.equal((await post("/api/customer/open", { token: "x".repeat(43) })).status, 404);
  assert.equal((await req("/api/customer/request")).status, 401);
  const { challenge } = await json<{ challenge: string }>(post("/api/customer/code", { token }));
  assert.equal((await post("/api/customer/verify", { token, challenge, code: "000000" })).status, 401);
  assert.equal((await post("/api/login/code", { challenge, code: "123456" })).status, 401); // can't be used to sign in as a planner
  const verified = await post("/api/customer/verify", { token, challenge, code: "123456" });
  const session = { cookie: cookieOf(verified) };
  assert.match(verified.headers.get("set-cookie")!, /HttpOnly.*SameSite=Strict|SameSite=Strict.*HttpOnly/i);
  const view = await json<{ tasks: Array<{ id: string; kind: string }> }>(verified);
  assert.equal(view.tasks.length, 2);
  assert.equal((await req("/api/visits", { headers: session })).status, 401);

  const upload = (task: string, n = 1) => req(`/api/customer/tasks/${task}/photo?upload=${randomUUID()}`, { method: "PUT", body: JPEG(n), headers: { ...session, "x-requested-with": "svc" } });
  const photoTask = view.tasks.find((t) => t.kind === "photo")!.id;
  const question = view.tasks.find((t) => t.kind === "question")!.id;
  // Another visit's task can't be reached, and the field worker's own tasks stay separate.
  const other = await reviewed();
  await visits.sendBack(admin, other, [{ kind: "photo", targetId: SLOT, instructions: "" }]);
  assert.equal((await upload((await visits.tasks(other))[0]!.id)).status, 404);
  assert.equal((await post("/api/customer/finish", {}, session)).status, 409); // nothing added yet
  assert.equal((await upload(photoTask)).status, 200);
  assert.equal((await post(`/api/customer/tasks/${question}/answer`, { upload: randomUUID(), text: "About 35 degrees" }, session)).status, 200);
  await drain();
  const checked = await (await req("/api/customer/request", { headers: session })).text();
  assert.match(checked, /Too dark/);
  assert.doesNotMatch(checked, /Secret caption/);
  for (let i = 2; i <= 5; i++) assert.equal((await upload(photoTask, i)).status, 200);
  assert.equal((await upload(photoTask, 6)).status, 409);

  assert.equal((await post("/api/customer/finish", {}, session)).status, 204);
  assert.equal((await req("/api/customer/request", { headers: session })).status, 401);
  assert.equal((await post("/api/customer/code", { token })).status, 409);
  assert.deepEqual((await visits.tasks(id)).map((t) => t.status), ["done", "done"]);
  const written = (await visits.assets(id)).find((a) => a.kind === "transcript")!;
  assert.deepEqual(written.transcript!.segments.map((s) => s.speaker), ["Installer", "Customer"]);
  assert.equal(written.created_by, null);
  const planner = await (await req(`/api/visits/${id}`, { headers: me })).text();
  assert.doesNotMatch(planner, /491701234567/);
});

test("a new link, cancelling and approving all close the old link and its session", async () => {
  const id = await reviewed();
  const me = await signIn();
  const ask = async () =>
    (await json<{ path: string }>(post(`/api/visits/${id}/customer`, { phone: "+49 170 1234567", tasks: [{ kind: "photo", targetId: SLOT, instructions: "" }] }, me))).path.split("#")[1]!;
  const open = async (token: string) => {
    await later();
    const { challenge } = await json<{ challenge: string }>(post("/api/customer/code", { token }));
    return { cookie: cookieOf(await post("/api/customer/verify", { token, challenge, code: "123456" })) };
  };
  const first = await ask();
  const session = await open(first);
  const renewed = (await json<{ path: string }>(post(`/api/visits/${id}/customer/link`, {}, me))).path.split("#")[1]!;
  assert.equal((await post("/api/customer/open", { token: first })).status, 404);
  assert.equal((await req("/api/customer/request", { headers: session })).status, 401);
  assert.equal((await post("/api/customer/open", { token: renewed })).status, 200);
  assert.equal((await post(`/api/visits/${id}/customer/cancel`, {}, me)).status, 200);
  assert.equal((await post("/api/customer/open", { token: renewed })).status, 404);

  const second = await open(await ask());
  await assert.rejects(visits.approve(admin, id, false), (e: unknown) => e instanceof DomainError && e.data.openPoints === 1); // still waiting for the customer
  await visits.approve(admin, id, true);
  assert.equal((await req("/api/customer/request", { headers: second })).status, 401);
});

test("conversations need everyone's agreement, and deleting one removes everything it was quoted in", async () => {
  const { id } = await visits.create(admin, { checklist, customerName: "C", address: "", scheduledAt: now(), assigneeId: tom.userId });
  const recording = (o: object = {}) => visits.addAsset(tom, id, { id: randomUUID(), kind: "conversation", name: "talk.m4a", bytes: M4A, capturedAt: now(), ...o });
  await assert.rejects(recording(), domain(400));
  const { asset } = await recording({ consentAt: now() });
  assert.equal(asset.consent!.confirmedBy, "tom");
  await visits.check(tom, id);
  const sources: string[][] = [];
  const pipeline = (async (o: { sources: Array<{ sourceId: string }> }) => {
    sources.push(o.sources.map((s) => s.sourceId));
    return result({ flags: o.sources.length ? [{ text: "quoted" }] : [] });
  }) as never;
  await drain(worker({ pipeline }));
  await assert.rejects(visits.deleteAsset({ ...tom, userId: admin.userId }, id, asset.id), domain(404));
  await mkdir(`${cacheDirOf(id)}/stage2`, { recursive: true });
  await writeFile(`${cacheDirOf(id)}/stage2/x.json`, "what was said");
  await visits.deleteAsset(tom, id, asset.id);
  assert.equal(existsSync(cacheDirOf(id)), false);
  assert.equal((await visits.get(tom, id)).result, null);
  await assert.rejects(storage.get(asset.storage_key));
  // The phone still has its copy: it can't send it again, isn't asked for it, and is told to delete it.
  await assert.rejects(recording({ id: asset.id, consentAt: now() }), domain(409));
  await assert.rejects(storage.get(asset.storage_key));
  assert.deepEqual(await visits.deletedAssets(id), [asset.id]);
  await drain(worker({ pipeline }));
  assert.deepEqual(sources, [["talk1"], []]);
  assert.equal((await recording({ consentAt: now() })).asset.label, "talk2"); // labels are never reused
});

test("refused uploads store nothing, and unrelated files can't complete a task", async () => {
  const id = await reviewed();
  await visits.sendBack(admin, id, [{ kind: "photo", targetId: SLOT, instructions: "" }]);
  const [task] = await visits.tasks(id);
  let stored = 0;
  const counting = new Visits(db, Object.assign(Object.create(storage) as LocalStorage, {
    put: async (key: string, bytes: Uint8Array<ArrayBuffer>) => {
      stored++;
      await storage.put(key, bytes);
    },
  }));
  const add = (o: object, actor = tom) => counting.addAsset(actor, id, { id: randomUUID(), kind: "photo", name: "a", bytes: JPEG(9), capturedAt: now(), ...o });
  const talk = (ms: number) => add({ kind: "conversation", bytes: M4A, consentAt: new Date(Date.now() + ms).toISOString() });

  await assert.rejects(add({ taskId: randomUUID() }), domain(400));
  await assert.rejects(add({ taskId: task!.id }), domain(400)); // not for the requested slot
  await assert.rejects(add({ taskId: task!.id, kind: "voice", bytes: M4A }), domain(400));
  await assert.rejects(talk(3600_000), domain(400));
  await assert.rejects(talk(-31 * 24 * 3600_000), domain(400));
  assert.equal(stored, 0);
  await talk(-3 * 24 * 3600_000); // recorded while the phone was offline
  await add({ taskId: task!.id, hintPartId: SLOT });
  assert.equal(stored, 2);

  await db.query("UPDATE visits SET status = 'approved' WHERE id = $1", [id]);
  await assert.rejects(visits.get(tom, id), domain(404));
  await assert.rejects(add({}, admin), domain(409));
  assert.equal(stored, 2);
});

test("a finished customer link also expires", async () => {
  const id = await reviewed();
  const body = { phone: "+49 170 1234567", tasks: [{ kind: "photo", targetId: SLOT, instructions: "" }] };
  const token = (await json<{ path: string }>(post(`/api/visits/${id}/customer`, body, await signIn()))).path.split("#")[1]!;
  await db.query("UPDATE customer_requests SET status = 'done'");
  assert.equal((await post("/api/customer/open", { token })).status, 200); // still says thank you
  await db.query("UPDATE customer_requests SET expires_at = now() - interval '1 minute'");
  assert.equal((await post("/api/customer/open", { token })).status, 404);
});

test("a wrong photo can be deleted, but only by the worker who took it or by a planner", async () => {
  const { id } = await visits.create(admin, { checklist, customerName: "C", address: "", scheduledAt: now(), assigneeId: tom.userId });
  const add = async (n: number, actor = tom) => (await visits.addAsset(actor, id, { id: randomUUID(), kind: "photo", name: "p.jpg", bytes: JPEG(n), capturedAt: now() })).asset;
  const [wrong, good, office] = [await add(1), await add(2), await add(3, admin)];
  await assert.rejects(visits.deleteAsset(stranger, id, wrong.id), domain(404));
  await assert.rejects(visits.deleteAsset(tom, id, office.id), domain(404));
  await visits.deleteAsset(tom, id, wrong.id);
  await drain(); // the photo's check was still waiting
  await visits.submit(tom, id, [wrong.id, good.id]); // the phone's list may be older than the deletion
  await assert.rejects(visits.deleteAsset(tom, id, good.id), domain(409)); // already with the office
  await visits.deleteAsset(admin, id, office.id);
  assert.deepEqual((await visits.assets(id)).map((a) => a.id), [good.id]);
});

test("transcripts can be read by the own company, and live text needs a connected phone", async () => {
  const id = await reviewed();
  const { asset } = await visits.addAsset(admin, id, { id: randomUUID(), kind: "conversation", name: "talk.m4a", bytes: M4A, capturedAt: now(), consentAt: now() });
  const path = `/api/visits/${id}/assets/${asset.id}/transcript`;
  const me = await signIn();
  assert.equal((await req(path, { headers: me })).status, 404); // not written down yet
  const conversations = [{ sourceId: "talk1", speakers: [{ speaker: "Speaker 1", role: "consultant" }], meta: {} }];
  await drain(worker({ pipeline: async () => ({ ...result(), conversations }) as never }));
  const { segments } = await json<{ segments: Array<{ text: string; role: string | null }> }>(req(path, { headers: me }));
  assert.deepEqual(segments.map((s) => [s.text, s.role]), [["Hello", "consultant"], ["Hi", null]]);
  assert.equal((await req(path, { headers: await signIn("sam") })).status, 404);
  const part = await req(`/api/visits/${id}/assets/${asset.id}`, { headers: { ...me, range: "bytes=4-7" } });
  assert.deepEqual([part.status, await part.text(), part.headers.get("content-range")], [206, "ftyp", `bytes 4-7/${M4A.length}`]);
  assert.equal((await post("/api/field/live")).status, 401);
  assert.equal((await post("/api/field/live", {}, me)).status, 401);
  const phone = await json<{ token: string }>(post("/api/field/pair", { code: await createPairingCode(db, tom.userId), deviceName: "iPhone" }));
  assert.deepEqual(await json(post("/api/field/live", {}, { authorization: `Bearer ${phone.token}` })), { url: "wss://speech.example/asr?token=once" });
});

test("materials are recognised by their content, and an unreadable document asks for a better copy", async () => {
  const id = await reviewed();
  const me = { ...(await signIn()), "x-requested-with": "svc" };
  const add = async (bytes: Uint8Array<ArrayBuffer>, query = "") => {
    const r = await req(`/api/visits/${id}/materials/${randomUUID()}?name=file.pdf${query}`, { method: "PUT", body: bytes, headers: me });
    return r.status === 201 ? (await json<{ kind: string }>(r)).kind : r.status;
  };
  const enc = (s: string) => new TextEncoder().encode(s);
  assert.equal(await add(JPEG(1)), "photo");
  assert.equal(await add(JPEG(7)), "document");
  assert.equal(await add(enc("%PDF-1.7")), "document");
  assert.equal(await add(enc("Hello, we'd like a wallbox.")), "document");
  assert.equal(await add(enc(JSON.stringify({ segments: [{ timeSeconds: 0, speaker: "A", text: "Hi" }] }))), "transcript");
  assert.equal(await add(enc('{"note": "no transcript"}')), "document");
  assert.equal(await add(M4A), 400); // no agreement
  assert.equal(await add(M4A, `&consentAt=${encodeURIComponent(now())}`), "conversation");
  assert.equal(await add(new Uint8Array([0, 1, 2, 3])), 400);
  assert.equal(audioType(enc("0000ftypheic")), undefined); // an iPhone photo, not a recording
  assert.equal(documentType(new Uint8Array([0xff, 0xfe])), undefined);

  await drain(worker({ read: async () => { throw new UnreadableError(); } }));
  const doc = (await visits.assets(id)).find((a) => a.kind === "document")!;
  assert.equal(doc.check_result!.verdict, "retake");
  assert.equal((await visits.jobs(id)).filter((j) => j.status === "failed").length, 0);
});

test("recordings and documents use the same format as transcripts", () => {
  assert.deepEqual([parseClock("1:05"), parseClock("1:02:05"), parseClock("soon")], [65, 3725, undefined]);
  const talk = toConversation({ utterances: [
    { start: "0:04", speaker: "B", text: " Hello " }, { start: "0:02", speaker: "A", text: "Hi" }, { start: "?", speaker: "b", text: "Yes" }, { start: "0:09", speaker: "A", text: " " },
  ] });
  assert.deepEqual(talk.segments.map((s) => [s.timeSeconds, s.speaker, s.text]), [[4, "Speaker 1", "Hello"], [4, "Speaker 2", "Hi"], [4, "Speaker 1", "Yes"]]);
  assert.equal(toDocument({ title: "Gas bill", author: "other", readable: true, passages: ["18,450 kWh", " "] }).segments[0]!.speaker, "Document");
});

const token = (scopes: Scope[], actor = admin) => createApiToken(db, actor, "Assistant", scopes);

test("REST: creating a visit twice returns the first one, and tokens only do what they are allowed to", async () => {
  const auth = { authorization: `Bearer ${await token(["visits:create"])}` };
  const body = { externalId: "P-1", customer: "Becker", scheduledAt: now() };
  const both = await Promise.all([post("/api/v1/visits", body, auth), post("/api/v1/visits", body, auth)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 201]);
  const [a, b] = await Promise.all(both.map((r) => json<{ id: string }>(r)));
  assert.equal(a!.id, b!.id);
  assert.equal((await req("/api/v1/visits", { headers: auth })).status, 403);
  assert.equal((await req("/api/visits", { headers: auth })).status, 401); // not the planner's API

  const reader = { authorization: `Bearer ${await token(["visits:read"])}` };
  assert.equal((await post("/api/v1/visits", { ...body, externalId: "P-2" }, reader)).status, 403);
  assert.equal((await json<unknown[]>(req("/api/v1/visits?externalId=P-1", { headers: reader }))).length, 1);
  assert.equal((await req(`/api/v1/visits/${a!.id}/export`, { headers: reader })).status, 409); // not approved
  const foreign = { authorization: `Bearer ${await token(["visits:read"], stranger)}` };
  assert.equal((await req(`/api/v1/visits/${a!.id}`, { headers: foreign })).status, 404);
  await db.query("UPDATE api_tokens SET revoked_at = now()");
  assert.equal((await req("/api/v1/visits", { headers: reader })).status, 401);

  const page = await signIn();
  await db.query("UPDATE users SET role = 'planner' WHERE id = $1", [admin.userId]);
  assert.equal((await req("/api/integrations/all", { headers: page })).status, 403);
});

async function mcpClient(auth: string) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: (url, init) => Promise.resolve(app.request(String(url), init as RequestInit)), requestInit: { headers: { Authorization: `Bearer ${auth}` } },
  }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: Boolean(r.isError), text: (r.content as Array<{ text: string }>)[0]!.text };
  };
  return { client, call };
}

test("MCP: an assistant sees only its company, and its follow-ups wait for a planner", async () => {
  const proposal = { itemId: "fuel", status: "needs_human", rule: "customer_not_confirmed", note: "Not confirmed", value: null, evidence: [], candidates: [{ source: "proposal", partIds: ["fuel-gas"], text: "", evidence: [], confidence: 1 }] };
  const id = await reviewed({ items: [proposal] });
  const { client, call } = await mcpClient(await token(["visits:read", "drafts:create"]));
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ["draft_follow_up", "get_answers", "get_visit", "list_visits"]);
  assert.match((await call("list_visits")).text, new RegExp(id));
  const details = await call("get_visit", { visitId: id });
  assert.match(details.text, /proposed, not confirmed by the customer/);
  assert.doesNotMatch(details.text, /Secret Street/);

  const draft = { visitId: id, audience: "field", reason: "Roof unclear", tasks: [{ kind: "photo", targetId: SLOT, instructions: "Closer" }] };
  assert.equal((await call("draft_follow_up", { ...draft, tasks: [{ ...draft.tasks[0], targetId: "nope" }] })).error, true);
  assert.equal((await call("draft_follow_up", draft)).error, false);
  assert.deepEqual([(await visits.get(admin, id)).status, (await visits.tasks(id)).length], ["in_review", 0]); // nothing was sent
  const [saved] = await visits.drafts(id);
  await visits.sendBack(admin, id, saved!.tasks, saved!.id);
  assert.deepEqual([(await visits.tasks(id)).length, (await visits.drafts(id)).length], [1, 0]);

  const foreign = await mcpClient(await token(["visits:read"], stranger));
  assert.deepEqual((await foreign.client.listTools()).tools.map((t) => t.name).includes("draft_follow_up"), false);
  assert.equal((await foreign.call("get_visit", { visitId: id })).error, true);
  assert.equal((await post("/mcp", {})).status, 401);
  const auth = { authorization: `Bearer ${await token(["visits:read"])}` };
  assert.equal((await post("/mcp", {}, { ...auth, origin: "https://evil.example" })).status, 403);
  await db.query("UPDATE api_tokens SET revoked_at = now()");
  await assert.rejects(call("list_visits"));
});

test("approving sends a signed webhook, and failed deliveries are tried again", async () => {
  const me = await signIn();
  const { secret } = await json<{ secret: string }>(post("/api/integrations/webhooks", { url: "https://crm.example.com/hook" }, me));
  const id = await reviewed();
  await visits.approve(admin, id, true);
  const calls: Array<{ headers: Record<string, string>; body: string }> = [];
  const sender = (status: number) => async (_: string, headers: Record<string, string>, body: string) => {
    calls.push({ headers, body });
    return status;
  };
  assert.equal(await deliverWebhook(db, sender(500)), true);
  assert.equal(await deliverWebhook(db, sender(200)), false); // not due yet
  await db.query("UPDATE webhook_deliveries SET run_after = now()");
  assert.equal(await deliverWebhook(db, sender(200)), true);
  assert.equal(await deliverWebhook(db, sender(200)), false);
  const { headers, body } = calls[1]!;
  assert.equal(headers["webhook-id"], calls[0]!.headers["webhook-id"]); // lets the receiver ignore repeats
  const expected = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64");
  assert.equal(headers["webhook-signature"], `v1,${expected}`);
  const message = JSON.parse(body) as { type: string; data: { visit: { id: string; externalId: string } } };
  assert.deepEqual([message.type, message.data.visit.id], ["visit.approved", id]);
  assert.ok(message.data.visit.externalId);
  const shown = await (await req("/api/integrations/all", { headers: me })).text();
  assert.match(shown, /Answered with 200/);
  assert.ok(!shown.includes(secret));
});

test("webhooks can't reach internal addresses", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "172.20.0.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::"])
    assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["93.184.216.34", "2a00:1450:4001::1"]) assert.equal(isPublicAddress(ip), true, ip);
  for (const url of ["http://crm.example.com", "https://localhost/x", "https://127.0.0.1", "https://2130706433", "https://[::1]/", "https://user:pw@crm.example.com", "https://crm.example.com:8443", "file:///etc/passwd", "crm"])
    assert.throws(() => parseWebhookUrl(url), domain(400), url);
  assert.equal(parseWebhookUrl("https://crm.example.com/hook"), "https://crm.example.com/hook");
});

test("phone numbers need a country code", () => {
  assert.equal(parsePhone("+49 (170) 123-4567"), "491701234567");
  assert.equal(parsePhone("0049 170 1234567"), "491701234567");
  for (const bad of ["0170 1234567", "1701234567", "+0170123456", "+49", "+49170123456789012", "+49abc1701234"]) assert.throws(() => parsePhone(bad), domain(400), bad);
});

test("spoken instructions are short, made once, and never describe the house", async () => {
  const slot = { partTitle: "Open meter cabinet (all doors)", itemTitle: "", help: "Open meter cabinet. Step back until the whole cabinet is visible. " + "Very long text ".repeat(20) };
  assert.equal(spokenShot(slot), "Open meter cabinet. Step back until the whole cabinet is visible.");
  const meter = { partTitle: "Meter 1.8.0 (readable meter number)", itemTitle: "", help: "Take a clear photo of the meter number and the current 1.8.0 reading (consumption)." };
  assert.equal(spokenShot(meter), "Meter 1.8.0. Take a clear photo of the meter number and the current 1.8.0 reading.");
  const check = { verdict: "retake" as const, message: "Too dark", caption: "Asbestos roof", fits: [] };
  assert.equal(spokenCheck(check, slot), "Please take this photo again: Open meter cabinet. Too dark.");
  const speech = new Speech(storage, async (text) => {
    said.push(text);
    return new TextEncoder().encode(text).buffer;
  });
  const text = `Roof ${randomUUID()}`;
  await Promise.all([speech.instruction(text), speech.instruction(text)]);
  await speech.instruction(text);
  assert.deepEqual(said, [text]);
});
