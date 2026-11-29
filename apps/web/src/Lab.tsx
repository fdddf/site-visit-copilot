import { useEffect, useState, type ReactNode } from "react";
import { api, type Lab as LabData } from "./api.ts";
import { RULES } from "./ui.tsx";

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-white">
      <table className="w-full text-sm tabular-nums">
        <thead><tr className="border-b border-line text-left text-xs text-muted">{head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={i} className="border-b border-line last:border-0">{r.map((c, j) => <td key={j} className="px-3 py-2 align-top">{c}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** No time means every call came from the cache, not that the model took 0 ms. */
const ms = (n: number) => (n > 0 ? `${(n / 1000).toFixed(1)} s` : "—");

const STAGES: Record<string, string> = { "1_photos": "Reading photos", "2_conversation": "Reading conversations", "3_reconcile": "Comparing and checking" };
const CUSTOMERS: Record<string, string> = { v1: "Becker", v2: "Fischer", v3: "Hoffmann" };
const n = new Intl.NumberFormat();

const KINDS: Record<string, string> = { item: "Answers", slot: "Photo slots", flag: "Expected flags raised", no_flag: "False alarms avoided" };

export function Lab() {
  const [data, setData] = useState<LabData>();
  const [error, setError] = useState("");
  useEffect(() => {
    api.lab().then(setData, (e: Error) => setError(e.message));
  }, []);
  if (error) return <p role="alert" className="p-6">{error}</p>;
  if (!data) return <p className="p-6 text-muted">Loading results…</p>;
  const checks = data.evalReport?.checks ?? [];
  const failures = checks.filter((c) => !c.pass);
  const ch = data.clickhouse;

  return (
    <main className="max-w-5xl space-y-10 p-5 lg:p-8">
      <section className="space-y-3">
        <h1 className="text-2xl font-semibold">How we know it works</h1>
        <p className="max-w-prose text-sm text-muted">
          Three test visits with hand-written answers. They were also used to improve the pipeline, so this is a regression test, not an estimate of accuracy on new visits.
          A wrong fill is the costly error: a wrong answer, or an answer without justification.
        </p>
        {checks.length === 0 ? (
          <p className="text-sm">No evaluation yet. Run <code>pnpm eval</code>.</p>
        ) : (
          <>
            <Table
              head={["Check", "Passed", "Wrong fills"]}
              rows={Object.entries(KINDS).map(([kind, label]) => {
                const k = checks.filter((c) => c.kind === kind);
                return [label, `${k.filter((c) => c.pass).length} of ${k.length}`, k.filter((c) => c.wrongFill).length];
              })}
            />
            {failures.length > 0 && <h2 className="pt-2 font-semibold">Where it still fails</h2>}
            {failures.length > 0 && <Table head={["Visit", "Question", "Type", "Result", "Expected"]} rows={failures.map((f) => [CUSTOMERS[f.visit] ?? f.visit, f.name, f.wrongFill ? "Wrong fill" : "Miss", f.got, f.expected])} />}
          </>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Pipeline performance</h2>
        <p className="text-sm text-muted">Recorded in ClickHouse, without answers, quotes or photos.</p>
        {!ch ? (
          <p className="text-sm text-muted">{data.clickhouseError ?? "Not connected. Set CLICKHOUSE_URL to record traces, revisions and evaluation history."}</p>
        ) : (
          <>
            <Table
              head={["Stage", "Calls", "From cache", "Errors", "Median", "p95", "Tokens in", "Tokens out"]}
              rows={ch.stages.map((s) => [STAGES[s.stage] ?? s.stage, n.format(s.calls), n.format(s.cached), s.errors, ms(s.p50_ms), ms(s.p95_ms), n.format(s.input_tokens), n.format(s.output_tokens)])}
            />
            <h3 className="pt-2 font-semibold">What decided each answer</h3>
            <Table head={["Reason", "By", "Revisions"]} rows={ch.rules.map((r) => [RULES[r.rule] ?? r.rule, r.actor === "human" ? "Planner" : "AI", r.n])} />
            <h3 className="pt-2 font-semibold">Evaluation history</h3>
            <Table head={["Time (UTC)", "Model", "Prompts", "Passed", "Wrong fills"]} rows={ch.evals.map((e) => [e.at.slice(0, 16), e.model, e.prompts, `${e.passed} of ${e.total}`, e.wrong_fills])} />
          </>
        )}
      </section>
    </main>
  );
}
