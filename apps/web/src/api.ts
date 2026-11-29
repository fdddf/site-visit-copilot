import type { AnswerValue, Checklist, Segment, Stage1Result, Stage3Result } from "@svc/core";

export type Status = "scheduled" | "in_progress" | "submitted" | "in_review" | "needs_field" | "approved";
export type Me = { name: string; role: string; twoStep: null | { phone: string; recoveryCodes: number }; features: { speech: boolean; sms: boolean; traces: boolean; rules: boolean } };
export type CodeStep = { challenge: string; sent: boolean; phone: string };
export type TaskInput = { kind: "photo" | "question"; targetId: string; instructions: string };
export type Draft = { id: string; createdBy: string; audience: "field" | "customer"; reason: string; tasks: TaskInput[] };
export type Integrations = {
  tokens: Array<{ id: string; name: string; scopes: string[]; lastUsedAt: string | null }>;
  webhooks: Array<{ id: string; url: string; status: string | null; lastResult: string | null; lastSentAt: string | null }>;
};
export type VisitCard = {
  id: string; customer: string; address: string; scheduledAt: string; updatedAt: string; status: Status; assignee: string | null;
  photos: number; conversations: number; openTasks: number; filled: number; total: number; conflicts: number; open: number; highRisks: number;
};
export type Step = { kind: "photo" | "question"; id: string; title: string; detail: string; retake: boolean };
export type Asset = {
  id: string; kind: "photo" | "voice" | "conversation" | "document" | "transcript"; label: string; name: string; capturedAt: string; slot: string | null; transcript?: string | null;
  check: { verdict: string; message: string; fits?: string[] } | null;
  consent?: { confirmedAt: string; confirmedBy: string }; fromCustomer?: boolean; read?: boolean; speakers?: number;
};
export type Spoken = { timeSeconds: number; speaker: string; text: string; role: string | null };
export type Task = { id: string; request_id: string | null; kind: "photo" | "question"; title: string; instructions: string; status: "open" | "done" | "cancelled"; created_at: string };
export type Activity = { id: number; actor: string; type: string; data: Record<string, unknown>; created_at: string };
export type Visit = {
  id: string; customer: string; address: string; scheduledAt: string; status: Status; assignee: { id: string; name: string } | null;
  checklist: Checklist; assets: Asset[]; tasks: Task[]; activity: Activity[]; steps: Step[]; drafts: Draft[];
  customerRequest: null | { id: string; phone: string; status: "open" | "done"; expiresAt: string; expired: boolean };
  result: null | { stage1: Stage1Result[]; segments: Segment[]; stage3: Stage3Result; summary: string[] };
  analysis: { running: boolean; progress: string; failed: boolean; current: boolean; reading: boolean; transcriptionFailed: boolean };
};
export type Team = {
  people: Array<{ id: string; name: string; role: "admin" | "planner" | "field" }>;
  devices: Array<{ id: string; userId: string; name: string; lastSeenAt: string | null }>;
};
export type Rule = { title: string; url: string; excerpt: string };
export type Lab = {
  evalReport: null | { checks: Array<{ visit: string; kind: string; name: string; pass: boolean; wrongFill: boolean; got?: string; expected?: string }> };
  clickhouseError?: string;
  clickhouse: null | {
    stages: Array<{ stage: string; calls: number; cached: number; errors: number; p50_ms: number; p95_ms: number; input_tokens: number; output_tokens: number }>;
    rules: Array<{ rule: string; actor: string; n: number }>;
    evals: Array<{ run_id: string; at: string; model: string; prompts: string; passed: number; total: number; wrong_fills: number }>;
  };
};

export class ApiError extends Error {
  constructor(public status: number, message: string, public data: Record<string, unknown>) {
    super(message);
  }
}
/** Called when the session has ended, so the app can show the sign-in page. */
export const session = { onEnd: () => {} };

async function request<T>(method: string, path: string, body?: unknown, raw?: { bytes: ArrayBuffer; headers: Record<string, string> }): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { "x-requested-with": "svc", ...(raw ? raw.headers : body === undefined ? {} : { "content-type": "application/json" }) },
    body: raw ? raw.bytes : body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new ApiError(0, "No connection to the server", {});
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return data as T;
  // A wrong code also answers with 401, but doesn't end the session.
  if (res.status === 401 && !path.startsWith("/login") && !path.startsWith("/me/two-step")) session.onEnd();
  throw new ApiError(res.status, typeof data.error === "string" ? data.error : `Request failed (${res.status})`, data);
}
const visit = (id: string, rest = "") => `/visits/${encodeURIComponent(id)}${rest}`;

export const api = {
  me: () => request<Me>("GET", "/me"),
  login: (email: string, password: string) => request<{ name: string } | CodeStep>("POST", "/login", { email, password }),
  loginCode: (challenge: string, code: string) => request<{ name: string }>("POST", "/login/code", { challenge, code }),
  twoStep: (password: string, phone: string | null) => request<CodeStep>("POST", "/me/two-step", { password, phone }),
  confirmTwoStep: (challenge: string, code: string) => request<{ recoveryCodes: string[] }>("POST", "/me/two-step/confirm", { challenge, code }),
  integrations: () => request<Integrations>("GET", "/integrations/all"),
  createToken: (name: string, scopes: string[]) => request<{ token: string }>("POST", "/integrations/tokens", { name, scopes }),
  revokeToken: (id: string) => request<unknown>("DELETE", `/integrations/tokens/${id}`),
  createWebhook: (url: string) => request<{ secret: string }>("POST", "/integrations/webhooks", { url }),
  deleteWebhook: (id: string) => request<unknown>("DELETE", `/integrations/webhooks/${id}`),
  logout: () => request<unknown>("POST", "/logout"),
  visits: () => request<VisitCard[]>("GET", "/visits"),
  createVisit: (v: { customer: string; address: string; scheduledAt: string; assigneeId: string | null; checklist?: unknown }) => request<{ id: string }>("POST", "/visits", v),
  visit: (id: string) => request<Visit>("GET", visit(id)),
  act: (id: string, action: "analyse" | "reopen") => request<Visit>("POST", visit(id, `/${action}`)),
  details: (id: string, v: { customer: string; address: string; scheduledAt: string }) => request<Visit>("POST", visit(id, "/details"), v),
  approve: (id: string, acceptOpen: boolean) => request<Visit>("POST", visit(id, "/approve"), { acceptOpen }),
  assign: (id: string, assigneeId: string | null) => request<Visit>("POST", visit(id, "/assign"), { assigneeId }),
  sendBack: (id: string, tasks: TaskInput[], draftId?: string) => request<Visit>("POST", visit(id, "/send-back"), { tasks, draftId }),
  askCustomer: (id: string, v: { phone: string; message: string; tasks: TaskInput[]; draftId?: string }) => request<{ path: string }>("POST", visit(id, "/customer"), v),
  newCustomerLink: (id: string) => request<{ path: string }>("POST", visit(id, "/customer/link")),
  cancelCustomer: (id: string) => request<Visit>("POST", visit(id, "/customer/cancel")),
  dismissDraft: (id: string, draftId: string) => request<Visit>("POST", visit(id, "/draft/dismiss"), { draftId }),
  deleteAsset: (id: string, assetId: string) => request<Visit>("DELETE", visit(id, `/assets/${assetId}`)),
  setAnswer: (id: string, itemId: string, value: AnswerValue | null) => request<Visit>("PUT", visit(id, `/answers/${encodeURIComponent(itemId)}`), { value }),
  unlock: (id: string, itemId: string) => request<Visit>("DELETE", visit(id, `/answers/${encodeURIComponent(itemId)}`)),
  async addMaterial(id: string, file: File, consentAt?: string) {
    const query = new URLSearchParams({ name: file.name.slice(0, 200), ...(consentAt ? { consentAt } : {}) });
    const bytes = await file.arrayBuffer();
    return request<{ kind: Asset["kind"] }>("PUT", visit(id, `/materials/${crypto.randomUUID()}?${query}`), undefined, {
      bytes, headers: { "content-type": "application/octet-stream" },
    });
  },
  transcript: (id: string, assetId: string) => request<{ segments: Spoken[] }>("GET", visit(id, `/assets/${assetId}/transcript`)),
  team: () => request<Team>("GET", "/team"),
  addWorker: (name: string) => request<{ id: string }>("POST", "/team", { name }),
  pairingCode: (userId: string) => request<{ code: string; minutes: number }>("POST", `/team/${userId}/pairing-code`),
  revokeDevice: (id: string) => request<unknown>("DELETE", `/devices/${id}`),
  rules: (type: string) => request<Rule[]>("GET", `/rules/${encodeURIComponent(type)}`),
  lab: () => request<Lab>("GET", "/lab"),
  /** Accepts an asset id or a label such as photo_001. */
  assetUrl: (id: string, asset: string) => `/api${visit(id, `/assets/${encodeURIComponent(asset)}`)}`,
  exportUrl: (id: string) => `/api${visit(id, "/export")}`,
};
