import { createHash } from "node:crypto";
import type { Transcript } from "@svc/core";
import { hashToken, newToken, type Actor } from "./auth.js";
import type { Db } from "./db.js";
import { DomainError } from "./errors.js";
import { maskPhone, parsePhone, type Verifications } from "./verify.js";
import { enqueue, type TaskInput, type Visits } from "./visits.js";

export const REQUEST_DAYS = 7;
export const CUSTOMER_SESSION_MINUTES = 60;

type RequestRow = {
  id: string; visit_id: string; org_id: string; company: string; phone: string; message: string; status: "open" | "done" | "cancelled"; expires_at: string; customer_name: string;
};
const REQUEST = `r.id, r.visit_id, v.org_id, o.name AS company, r.phone, r.message, r.status, r.expires_at, v.customer_name
  FROM customer_requests r JOIN visits v ON v.id = r.visit_id JOIN orgs o ON o.id = v.org_id`;

/**
 * Lets a customer add what is still missing, without an account or a second visit. The link alone shows nothing:
 * a code sent to the phone number on file opens it. Customers only see the open tasks, never the results.
 */
export class Customers {
  constructor(private db: Db, private visits: Visits, private verifications: Verifications) {}

  /** The link is only returned here. Only a hash of its token is stored. */
  async create(actor: Actor, visitId: string, input: { phone: string; message: string; tasks: TaskInput[]; draftId?: string }): Promise<string> {
    this.visits.requirePlanner(actor);
    if (!this.verifications.available) throw new DomainError(503, "Text messages aren't set up, so customers can't be asked yet");
    const phone = parsePhone(input.phone);
    const token = newToken();
    await this.visits.change(actor, visitId, ["in_review", "needs_field"], async (sql, visit) => {
      if ((await sql.query("SELECT 1 FROM customer_requests WHERE visit_id = $1 AND status = 'open'", [visitId])).length)
        throw new DomainError(409, "The customer already has an open request. Cancel it first.");
      const [request] = await sql.query<{ id: string }>(
        `INSERT INTO customer_requests (visit_id, token_hash, phone, message, created_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6)) RETURNING id`,
        [visitId, hashToken(token), phone, input.message, actor.userId, REQUEST_DAYS],
      );
      await this.visits.addTasks(sql, actor, visit, input.tasks, request!.id);
      if (input.draftId) await this.visits.closeDraft(sql, visitId, input.draftId, "used");
      return { type: "customer.asked", data: { tasks: input.tasks.length } };
    });
    return token;
  }

  /** A new link replaces the old one, which stops working, including for someone who is signed in with it. */
  async renewLink(actor: Actor, visitId: string): Promise<string> {
    this.visits.requirePlanner(actor);
    const token = newToken();
    await this.visits.change(actor, visitId, ["in_review", "needs_field"], async (sql) => {
      const done = await sql.query(
        `UPDATE customer_requests SET token_hash = $2, session_hash = NULL, expires_at = now() + make_interval(days => $3)
         WHERE visit_id = $1 AND status = 'open' RETURNING id`, [visitId, hashToken(token), REQUEST_DAYS],
      );
      if (!done.length) throw new DomainError(409, "There is no open request");
      return { type: "customer.link_renewed" };
    });
    return token;
  }

  async cancel(actor: Actor, visitId: string): Promise<void> {
    this.visits.requirePlanner(actor);
    await this.visits.change(actor, visitId, ["in_review", "needs_field", "submitted", "in_progress"], async (sql) => {
      const [request] = await sql.query<{ id: string }>(
        "UPDATE customer_requests SET status = 'cancelled', session_hash = NULL WHERE visit_id = $1 AND status = 'open' RETURNING id", [visitId],
      );
      if (!request) throw new DomainError(409, "There is no open request");
      await sql.query("UPDATE tasks SET status = 'cancelled', closed_at = now() WHERE request_id = $1 AND status = 'open'", [request.id]);
      return { type: "customer.cancelled" };
    });
  }

  /** What the planner sees. */
  async current(visitId: string) {
    const [r] = await this.db.query<{ id: string; phone: string; status: string; expires_at: string; expired: boolean }>(
      "SELECT id, phone, status, expires_at, expires_at < now() AS expired FROM customer_requests WHERE visit_id = $1 ORDER BY created_at DESC LIMIT 1", [visitId],
    );
    return r && r.status !== "cancelled" ? { id: r.id, phone: maskPhone(r.phone), status: r.status, expiresAt: r.expires_at, expired: r.status === "open" && r.expired } : null;
  }

  // ---- The customer's side
  private async byToken(token: string): Promise<RequestRow> {
    const [request] = await this.db.query<RequestRow>(`SELECT ${REQUEST} WHERE r.token_hash = $1`, [hashToken(token)]);
    if (!request || request.status === "cancelled" || (request.status === "open" && Date.parse(request.expires_at) < Date.now()))
      throw new DomainError(404, "This link is no longer valid. Please ask your installer for a new one.");
    return request;
  }
  async open(token: string) {
    const request = await this.byToken(token);
    return { company: request.company, phone: maskPhone(request.phone), done: request.status === "done" };
  }
  async sendCode(token: string): Promise<{ challenge: string }> {
    const request = await this.byToken(token);
    if (request.status !== "open") throw new DomainError(409, "Everything has already been sent. Thank you!");
    const { challenge, sent } = await this.verifications.start("customer", request.id, request.phone);
    if (!sent) throw new DomainError(503, "The code couldn't be sent. Please try again in a minute.");
    return { challenge };
  }
  async verify(token: string, challenge: string, code: string): Promise<string> {
    const request = await this.byToken(token);
    const row = await this.verifications.attempt(challenge, ["customer"]);
    if (row.subject_id !== request.id) throw new DomainError(401, "This code has expired. Please ask for a new one.", { expired: true });
    await this.verifications.checkCode(row, code);
    const session = newToken();
    const saved = await this.db.query(
      "UPDATE customer_requests SET session_hash = $2, session_expires_at = now() + make_interval(mins => $3) WHERE id = $1 AND token_hash = $4 AND status = 'open' RETURNING id",
      [request.id, hashToken(session), CUSTOMER_SESSION_MINUTES, hashToken(token)],
    );
    if (!saved.length) throw new DomainError(404, "This link is no longer valid. Please ask your installer for a new one.");
    return session;
  }

  async session(session: string | undefined): Promise<{ request: RequestRow; actor: Actor }> {
    const [request] = session
      ? await this.db.query<RequestRow>(`SELECT ${REQUEST} WHERE r.session_hash = $1 AND r.session_expires_at > now() AND r.status = 'open' AND r.expires_at > now()`, [hashToken(session)])
      : [];
    if (!request) throw new DomainError(401, "Please confirm your phone number again");
    return { request, actor: { userId: "", orgId: request.org_id, name: "Customer", role: "customer", requestId: request.id } };
  }

  async view(request: RequestRow) {
    const [tasks, assets] = await Promise.all([this.visits.tasks(request.visit_id), this.visits.assets(request.visit_id)]);
    return {
      company: request.company, message: request.message,
      tasks: tasks.filter((t) => t.request_id === request.id).map((t) => {
        const files = assets.filter((a) => a.task_id === t.id);
        const last = files.at(-1);
        return {
          id: t.id, kind: t.kind, title: t.title, instructions: t.instructions, answered: files.length > 0,
          // What to change, but not what the AI saw: descriptions of the house stay with the planner.
          check: t.kind !== "photo" || !last ? null : last.check_result ? { ok: last.check_result.verdict === "ok", message: last.check_result.message } : { ok: null, message: "" },
        };
      }),
    };
  }

  /** The question and the customer's words become a short written conversation, so the usual speaker rules apply. */
  async answer(request: RequestRow, actor: Actor, taskId: string, id: string, text: string): Promise<void> {
    const task = (await this.visits.tasks(request.visit_id)).find((t) => t.id === taskId && t.request_id === request.id && t.kind === "question");
    if (!task) throw new DomainError(404, "Question not found");
    const transcript: Transcript = {
      meetingName: "Question from the installer, answered in writing by the customer, who is the homeowner",
      segments: [
        { timeSeconds: 0, speaker: "Installer", text: [task.title, task.instructions].filter(Boolean).join(" ") },
        { timeSeconds: 1, speaker: "Customer", text },
      ],
    };
    const bytes = new TextEncoder().encode(JSON.stringify(transcript));
    await this.visits.addAsset(actor, request.visit_id, {
      id, kind: "transcript", name: "Customer's written answer", transcript, bytes, taskId, capturedAt: new Date().toISOString(),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }

  async finish(request: RequestRow, actor: Actor): Promise<void> {
    await this.db.tx(async (sql) => {
      const visit = await this.visits.get(actor, request.visit_id, sql, true);
      const assets = await this.visits.assets(visit.id, sql);
      const tasks = (await this.visits.tasks(visit.id, sql)).filter((t) => t.request_id === request.id);
      if (!tasks.some((t) => assets.some((a) => a.task_id === t.id))) throw new DomainError(409, "Please add at least one photo or answer first");
      const closed = await sql.query(
        "UPDATE customer_requests SET status = 'done', session_hash = NULL WHERE id = $1 AND status = 'open' RETURNING id", [request.id],
      );
      if (!closed.length) return; // sent twice
      for (const t of tasks)
        await sql.query("UPDATE tasks SET status = $2, closed_at = now() WHERE id = $1 AND status = 'open'", [t.id, assets.some((a) => a.task_id === t.id) ? "done" : "cancelled"]);
      if (visit.status === "in_review") await enqueue(sql, "analyse", visit.id);
      await sql.query("INSERT INTO events (org_id, visit_id, actor, type) VALUES ($1, $2, 'Customer', 'customer.answered')", [visit.org_id, visit.id]);
    });
  }
}
