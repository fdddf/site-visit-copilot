import assert from "node:assert/strict";
import { test } from "node:test";
import { hasRuleLookup, parseAsrStream, revisionRows, transcribeWav, type ItemResult } from "../src/index.js";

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
