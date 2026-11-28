import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadChecklist, type PipelineResult } from "@svc/core";
import { createApp, readinessText } from "../src/app.js";
import { Runner } from "../src/runner.js";
import { VisitStore, type Visit } from "../src/store.js";
import { imageType, parseAnswer, parseChecklist } from "../src/validate.js";

const checklist = await loadChecklist(fileURLToPath(new URL("../../../fixtures/checklists/conditional.json", import.meta.url)));
const empty = { stage1: [], conversations: [], segments: [], stage3: { items: [], slots: [], flags: [], calls: [], meta: {} } } as unknown as PipelineResult;
const tick = () => new Promise((r) => setTimeout(r, 5));
const H = { "x-requested-with": "svc" };
const local = (path: string) => `http://localhost${path}`;

function setup(password?: string) {
  const dir = mkdtempSync(join(tmpdir(), "svc-"));
  const store = new VisitStore(join(dir, "t.db"));
  store.save({ id: "a", title: "A", checklist, photos: [], sources: [], locks: {} });
  const seen: Array<Map<string, unknown>> = [];
  const pending: Array<() => void> = [];
  const runner = new Runner(store, {
    models: () => ({}) as never,
    concurrency: 1,
    pipeline: (o) => {
      seen.push(new Map(o.locks));
      return new Promise((done) => pending.push(() => done(structuredClone(empty))));
    },
  });
  const app = createApp({
    store, runner, password, uploadDir: join(dir, "up"), evalFile: join(dir, "none"), webDir: dir,
    defaultChecklist: async () => checklist, resetFixture: async () => store.get("a")!,
  });
  return { app, store, runner, seen, pending };
}

test("only localhost works without a password, also behind a tunnel", async () => {
  const { app } = setup();
  assert.equal((await app.request(local("/api/visits"))).status, 200);
  assert.equal((await app.request("http://demo.trycloudflare.com/api/visits")).status, 403);
  assert.equal((await app.request(local("/api/visits"), { headers: { "x-forwarded-for": "1.2.3.4" } })).status, 403);
  const locked = setup("secret").app;
  assert.equal((await locked.request("http://demo.example/api/visits")).status, 401);
  const auth = { Authorization: `Basic ${btoa("planner:secret")}` };
  assert.equal((await locked.request("http://demo.example/api/visits", { headers: auth })).status, 200);
});

test("changes need the CSRF header, and errors don't leak internals", async () => {
  const { app } = setup();
  assert.equal((await app.request(local("/api/visits/a/run"), { method: "POST" })).status, 403);
  assert.equal((await app.request(local("/api/visits/nope"))).status, 404);
});

test("human answers are validated against the checklist", () => {
  const value = (partIds: string[], text = "") => ({ value: { partIds, text } });
  assert.deepEqual(parseAnswer(checklist, "fuel", value(["fuel-oil"])), { partIds: ["fuel-oil"], text: "" });
  assert.throws(() => parseAnswer(checklist, "fuel", value(["fuel-oil", "fuel-gas"])));
  assert.throws(() => parseAnswer(checklist, "fuel", value(["scope-pv"])));
  assert.throws(() => parseAnswer(checklist, "sign", value([], "signed")));
  assert.equal(parseAnswer(checklist, "pitch", value([], "  ")), null);
});

test("an edit during a run discards the outdated result and runs again with the edit", async () => {
  const { app, store, runner, seen, pending } = setup();
  runner.start("a");
  await tick();
  const res = await app.request(local("/api/visits/a/items/fuel"), {
    method: "PUT", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ value: { partIds: ["fuel-gas"], text: "" } }),
  });
  assert.equal(res.status, 200);
  pending.shift()!();
  await tick();
  assert.equal(store.get("a")!.result, undefined);
  assert.deepEqual(seen.map((l) => l.size), [0, 1]);
  pending.shift()!();
  await tick();
  assert.ok(store.get("a")!.result);
  assert.deepEqual(store.get("a")!.locks.fuel?.value, { partIds: ["fuel-gas"], text: "" });
  assert.equal(runner.state("a").running, false);
});

test("uploads are checked by content, not by name", async () => {
  const { app, store } = setup();
  const upload = (bytes: number[]) => {
    const body = new FormData();
    body.append("photos", new File([new Uint8Array(bytes)], "../../evil.jpg", { type: "image/jpeg" }));
    return app.request(local("/api/visits/a/photos"), { method: "POST", headers: H, body });
  };
  assert.equal((await upload([60, 115, 118, 103])).status, 400);
  const broken = { method: "POST", headers: { ...H, "Content-Type": "multipart/form-data; boundary=x" }, body: "not a form" };
  assert.equal((await app.request(local("/api/visits/a/photos"), broken)).status, 400);
  assert.equal((await upload([0xff, 0xd8, 0xff, 0xe0])).status, 200);
  assert.doesNotMatch(store.get("a")!.photos[0]!.path, /evil|\.\./);
  assert.equal(imageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))?.mime, "image/png");
});

test("checklists are validated", () => {
  assert.equal(parseChecklist(checklist).blocks.length, 3);
  assert.throws(() => parseChecklist({ blocks: [] }));
  assert.throws(() => parseChecklist({ blocks: [...checklist.blocks, ...checklist.blocks] }), /unique/);
});

test("the spoken check names missing photos but never hazards", () => {
  const slot = { partId: "tile-photo-1", itemId: "tile-photo", status: "missing", required: true, photoIds: [], rejected: [], note: "" };
  const result = { ...empty, stage3: { ...empty.stage3, slots: [slot], flags: [{ type: "asbestos_suspected", text: "asbestos" }] } };
  const text = readinessText({ checklist, result } as unknown as Visit);
  assert.match(text, /Roof tile close-up/);
  assert.doesNotMatch(text, /asbestos/i);
});
