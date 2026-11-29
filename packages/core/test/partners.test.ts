import assert from "node:assert/strict";
import { test } from "node:test";
import { firstOf, hasRuleLookup, labReport, parseAsrStream, revisionRows, transcribeWav, type ItemResult } from "../src/index.js";

test("Gradium NDJSON is parsed, and a mid-stream error is not a half transcript", () => {
  const ok = '{"type":"text","text":"Old cabinet.","start_s":0.5}\n{"type":"end_text","stop_s":2}\n{"type":"text","text":" ","start_s":3}\n';
  assert.deepEqual(parseAsrStream(ok), [{ startSeconds: 0.5, text: "Old cabinet." }]);
  assert.throws(() => parseAsrStream(ok + '{"type":"error","message":"quota"}'), /quota/);
});

test("Gradium request: raw WAV body, key in header, language in json_config", async (t) => {
  process.env.GRADIUM_API_KEY = "test-key";
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response('{"type":"text","text":"hi","start_s":0}\n'));
  await transcribeWav(new Uint8Array([1, 2]), "en");
  const [url, init] = fetchMock.mock.calls[0]!.arguments as unknown as [string, RequestInit];
  assert.equal(new URL(url).pathname, "/api/speech/asr");
  assert.equal(new URL(url).searchParams.get("json_config"), '{"language":"en"}');
  assert.equal((init.headers as Record<string, string>)["x-api-key"], "test-key");
  delete process.env.GRADIUM_API_KEY;
});

test("ClickHouse revisions contain only changed items and never the answer itself", () => {
  const item = (itemId: string, text: string): ItemResult =>
    ({ itemId, status: "filled", rule: "r", value: { partIds: [], text }, confidence: 1, evidence: [], candidates: [], note: "secret note" });
  const rows = revisionRows("v", "run", [item("a", "same"), item("b", "old")], [item("a", "same"), item("b", "11.02.1946")]);
  assert.deepEqual(rows.map((r) => r.item_id), ["b"]);
  assert.doesNotMatch(JSON.stringify(rows), /1946|secret/);
});

test("rule lookup only accepts known flag types", () => {
  assert.equal(hasRuleLookup("asbestos_suspected"), true);
  assert.equal(hasRuleLookup("toString"), false);
});

test("a hanging request doesn't delay the live text", async () => {
  let started = 0;
  const result = await firstOf(3, 10, () => (++started === 1 ? new Promise<string>(() => {}) : Promise.resolve(`try ${started}`)));
  assert.equal(result, "try 2");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(started, 2); // no more requests after the first answer
  await assert.rejects(firstOf(2, 1, () => Promise.reject(new Error("down"))), /down/);
});

test("the quality page only counts the company's own visits", async (t) => {
  Object.assign(process.env, { CLICKHOUSE_URL: "https://clickhouse.example", CLICKHOUSE_USER: "u", CLICKHOUSE_PASSWORD: "p" });
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: unknown, init?: RequestInit) => {
    sent.push(String(init?.body));
    return new Response('{"data":[]}');
  });
  const id = "0b8f0c9e-1111-4222-8333-444455556666";
  await labReport([id, "x') OR 1=1 --"]);
  const queries = sent.filter((q) => /^\s*SELECT/.test(q) && !q.includes("eval_results"));
  assert.equal(queries.length, 2);
  for (const q of queries) assert.ok(q.includes(`has(['${id}'], visit_id)`) && !q.includes("OR 1=1"), q);
  sent.length = 0;
  await labReport([]);
  assert.ok(sent.some((q) => q.includes("checklist_item_revisions WHERE 0 ")));
});
