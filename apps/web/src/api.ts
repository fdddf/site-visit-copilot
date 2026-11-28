import type { AnswerValue, Checklist, Segment, Stage1Result, Stage3Result } from "@svc/core";

export type VisitSummary = { id: string; title: string; analysed: boolean };
export type VisitView = {
  id: string;
  title: string;
  isDemo: boolean;
  checklist: Checklist;
  photos: Array<{ photoId: string; name: string; addedLater?: boolean }>;
  sources: Array<{ sourceId: string; name: string; kind: "transcript" | "voice_note" }>;
  result?: { stage1: Stage1Result[]; segments: Segment[]; stage3: Stage3Result; summary: string[] };
  run: { running: boolean; progress: string; error?: string };
};
export type Config = { gradium: boolean; clickhouse: boolean; tavily: boolean };
export type Rule = { title: string; url: string; excerpt: string };
export type Lab = {
  evalReport: null | { checks: Array<{ visit: string; kind: string; name: string; pass: boolean; wrongFill: boolean; detail: string }> };
  clickhouseError?: string;
  clickhouse: null | {
    stages: Array<{ stage: string; calls: number; cached: number; errors: number; p50_ms: number; p95_ms: number; input_tokens: number; output_tokens: number }>;
    rules: Array<{ rule: string; actor: string; n: number }>;
    evals: Array<{ run_id: string; at: string; model: string; prompts: string; passed: number; total: number; wrong_fills: number }>;
  };
};

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`/api${path}`, { ...init, headers: { ...init.headers, "x-requested-with": "svc" } });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? (res.status === 413 ? "That upload is too large" : `Request failed (${res.status})`));
  }
  return res;
}
const json = async <T,>(path: string, init?: RequestInit) => (await request(path, init)).json() as Promise<T>;
const visitPath = (id: string, rest = "") => `/visits/${encodeURIComponent(id)}${rest}`;

export const api = {
  config: () => json<Config>("/config"),
  visits: () => json<VisitSummary[]>("/visits"),
  visit: (id: string) => json<VisitView>(visitPath(id)),
  create: (body: FormData) => json<{ id: string }>("/visits", { method: "POST", body }),
  run: (id: string) => json<VisitView>(visitPath(id, "/run"), { method: "POST" }),
  reset: (id: string) => json<VisitView>(visitPath(id, "/reset"), { method: "POST" }),
  setAnswer: (id: string, itemId: string, value: AnswerValue | null) =>
    json<VisitView>(visitPath(id, `/items/${encodeURIComponent(itemId)}`), {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value }),
    }),
  unlock: (id: string, itemId: string) => json<VisitView>(visitPath(id, `/items/${encodeURIComponent(itemId)}`), { method: "DELETE" }),
  addPhotos: (id: string, body: FormData) => json<VisitView>(visitPath(id, "/photos"), { method: "POST", body }),
  addNote: (id: string, wav: Blob) => json<{ text: string }>(visitPath(id, "/notes"), { method: "POST", body: wav }),
  readiness: (id: string) => json<{ text: string }>(visitPath(id, "/readiness")),
  readinessAudio: async (id: string) => (await request(visitPath(id, "/readiness.wav"))).blob(),
  rules: (type: string) => json<Rule[]>(`/rules/${encodeURIComponent(type)}`),
  lab: () => json<Lab>("/lab"),
  photoUrl: (id: string, photoId: string) => `/api${visitPath(id, `/photos/${encodeURIComponent(photoId)}`)}`,
};
