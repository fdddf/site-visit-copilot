import type { PipelineResult } from "../pipeline.js";
import type { ItemResult } from "../stage3/schema.js";

/**
 * ClickHouse as an append-only sink for traces, item revisions and eval results, over its HTTP interface.
 * Privacy: rows carry statuses, rules and timings, never answers, quotes or photos.
 * Failures are logged and never block the checklist.
 */
export const clickhouseConfigured = () => Boolean(process.env.CLICKHOUSE_URL);

const TABLES = [
  `CREATE TABLE IF NOT EXISTS agent_spans (
    ts DateTime64(3, 'UTC') DEFAULT now64(3), visit_id String, run_id String, stage LowCardinality(String), name String,
    model LowCardinality(String), ok Bool, cached Bool, latency_ms UInt32, input_tokens UInt32, output_tokens UInt32
  ) ENGINE = MergeTree ORDER BY (stage, ts)`,
  `CREATE TABLE IF NOT EXISTS checklist_item_revisions (
    ts DateTime64(3, 'UTC') DEFAULT now64(3), visit_id String, run_id String, item_id String, status LowCardinality(String),
    rule LowCardinality(String), actor LowCardinality(String), confidence Float32
  ) ENGINE = MergeTree ORDER BY (visit_id, item_id, ts)`,
  `CREATE TABLE IF NOT EXISTS eval_results (
    ts DateTime64(3, 'UTC') DEFAULT now64(3), run_id String, model LowCardinality(String), prompts LowCardinality(String),
    visit_id LowCardinality(String), kind LowCardinality(String), name String, pass Bool, wrong_fill Bool, confidence Nullable(Float32)
  ) ENGINE = MergeTree ORDER BY (run_id, visit_id, kind)`,
];
export type ClickHouseTable = "agent_spans" | "checklist_item_revisions" | "eval_results";

async function request(params: Record<string, string>, body: string): Promise<string> {
  const url = new URL(process.env.CLICKHOUSE_URL!);
  url.searchParams.set("database", process.env.CLICKHOUSE_DATABASE || "default");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: "POST",
    body,
    headers: { "X-ClickHouse-User": process.env.CLICKHOUSE_USER || "default", "X-ClickHouse-Key": process.env.CLICKHOUSE_PASSWORD ?? "" },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`ClickHouse ${res.status}: ${text.slice(0, 300)}`);
  return text;
}

let ready: Promise<void> | undefined;
function ensureTables(): Promise<void> {
  ready ??= (async () => {
    for (const sql of TABLES) await request({}, sql);
  })().catch((err) => {
    ready = undefined; // try again next time
    throw err;
  });
  return ready;
}

export async function clickhouseInsert(table: ClickHouseTable, rows: object[]): Promise<void> {
  if (!clickhouseConfigured() || rows.length === 0) return;
  try {
    await ensureTables();
    await request({ query: `INSERT INTO ${table} FORMAT JSONEachRow` }, rows.map((r) => JSON.stringify(r)).join("\n"));
  } catch (err) {
    console.error(`[clickhouse] insert into ${table} failed:`, err instanceof Error ? err.message : err);
  }
}

export async function clickhouseQuery<T>(sql: string): Promise<T[]> {
  await ensureTables();
  const text = await request({ default_format: "JSON", output_format_json_quote_64bit_integers: "0" }, sql);
  return (JSON.parse(text) as { data: T[] }).data;
}

export function spanRows(visitId: string, runId: string, r: PipelineResult) {
  const row = (stage: string, name: string, model: string, ok: boolean, m: { cached: boolean; latencyMs: number; inputTokens?: number; outputTokens?: number }) => ({
    visit_id: visitId, run_id: runId, stage, name, model, ok, cached: m.cached,
    // A cached result keeps the metadata of its first run; it must not count as a new model call.
    latency_ms: m.cached ? 0 : m.latencyMs, input_tokens: m.cached ? 0 : (m.inputTokens ?? 0), output_tokens: m.cached ? 0 : (m.outputTokens ?? 0),
  });
  return [
    ...r.stage1.map((p) => row("1_photos", p.photoId, p.meta.model, p.status === "ok", p.meta)),
    ...r.conversations.map((c) => row("2_conversation", c.sourceId, c.meta.model, c.status === "ok", c.meta)),
    ...r.stage3.calls.map((c) => row("3_reconcile", c.name, r.stage3.meta.model, c.ok, c)),
  ];
}

/** Only items whose outcome changed, so the table is a real revision history. */
export function revisionRows(visitId: string, runId: string, before: ItemResult[], after: ItemResult[]) {
  const key = (i?: ItemResult) => i && JSON.stringify([i.status, i.rule, i.value, i.lockedByHuman ?? false]);
  const old = new Map(before.map((i) => [i.itemId, key(i)]));
  return after
    .filter((i) => old.get(i.itemId) !== key(i))
    .map((i) => ({ visit_id: visitId, run_id: runId, item_id: i.itemId, status: i.status, rule: i.rule, actor: i.lockedByHuman ? "human" : "ai", confidence: i.confidence }));
}

/** Only the given visits (one company's), plus our own test runs, which contain no customer data. */
export async function labReport(visitIds: string[]) {
  // The ids come from our database, but they end up in SQL, so anything that isn't a UUID is dropped.
  const own = visitIds.filter((id) => /^[0-9a-f-]{36}$/.test(id)).map((id) => `'${id}'`);
  const isOwn = own.length ? `has([${own.join(",")}], visit_id)` : "0";
  const [stages, rules, evals] = await Promise.all([
    clickhouseQuery<{ stage: string; calls: number; cached: number; errors: number; p50_ms: number; p95_ms: number; input_tokens: number; output_tokens: number }>(
      // Columns need the table prefix: ClickHouse would otherwise read "cached" as the alias defined here.
      `SELECT s.stage AS stage, count() AS calls, countIf(s.cached) AS cached, countIf(NOT s.ok) AS errors,
        round(ifNotFinite(quantileIf(0.5)(s.latency_ms, s.ok AND NOT s.cached), 0)) AS p50_ms,
        round(ifNotFinite(quantileIf(0.95)(s.latency_ms, s.ok AND NOT s.cached), 0)) AS p95_ms,
        sum(s.input_tokens) AS input_tokens, sum(s.output_tokens) AS output_tokens
       FROM agent_spans AS s WHERE ${isOwn} OR startsWith(visit_id, 'eval:') GROUP BY s.stage ORDER BY stage`,
    ),
    clickhouseQuery<{ rule: string; actor: string; n: number }>(
      `SELECT rule, actor, count() AS n FROM checklist_item_revisions WHERE ${isOwn} GROUP BY rule, actor ORDER BY n DESC LIMIT 20`,
    ),
    clickhouseQuery<{ run_id: string; at: string; model: string; prompts: string; passed: number; total: number; wrong_fills: number }>(
      `SELECT run_id, toString(min(ts)) AS at, any(model) AS model, any(prompts) AS prompts,
        countIf(pass) AS passed, count() AS total, countIf(wrong_fill) AS wrong_fills
       FROM eval_results GROUP BY run_id ORDER BY at DESC LIMIT 10`,
    ),
  ]);
  return { stages, rules, evals };
}
