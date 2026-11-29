import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import {
  answerItems, imageSlots, MAX_INLINE_BYTES, MIN_SLOT_CONFIDENCE, type AnswerValue, type Checklist, type HumanLock, type PipelineResult, type Stage1Result, type Transcript,
} from "@svc/core";
import type { Actor } from "./auth.js";
import { json, type Db, type Sql } from "./db.js";
import { DomainError } from "./errors.js";
import { queueWebhooks } from "./webhooks.js";
import type { Storage } from "./storage.js";
import { audioType, documentType, imageType, isWav } from "./validate.js";

export { DomainError };

export type Status = "scheduled" | "in_progress" | "submitted" | "in_review" | "needs_field" | "approved";
export type VisitRow = {
  id: string; org_id: string; checklist: Checklist; customer_name: string; address: string; scheduled_at: string;
  assignee_id: string | null; assignee_name: string | null; status: Status; version: number; result: PipelineResult | null;
  result_version: number | null; external_id: string | null; approved_at: string | null; updated_at: string;
};
export type PhotoCheck = { verdict: "ok" | "retake" | "wrong_subject"; message: string; caption: string; fits: string[] };
/** Recording a private conversation needs everyone's agreement. */
export type Consent = { confirmedAt: string; confirmedBy: string };
export type AssetRow = {
  id: string; visit_id: string; kind: "photo" | "voice" | "conversation" | "document" | "transcript"; consent: Consent | null; created_by: string | null; label: string; name: string; sha256: string; mime: string; bytes: number;
  storage_key: string; captured_at: string; hint_part_id: string | null; task_id: string | null; transcript: Transcript | null; check_result: PhotoCheck | null;
};
export type TaskRow = {
  id: string; visit_id: string; request_id: string | null; kind: "photo" | "question"; part_id: string | null; item_id: string | null;
  title: string; instructions: string; status: "open" | "done" | "cancelled"; created_at: string;
};
export type TaskInput = { kind: TaskRow["kind"]; targetId: string; instructions: string };
export type DraftRow = { id: string; visit_id: string; created_by: string; audience: "field" | "customer"; reason: string; tasks: TaskInput[]; status: string; created_at: string };
export type AnswerRow = HumanLock & { item_id: string };
export type JobKind = "analyse" | "check_photo" | "transcribe";

/** Model results for one visit. They repeat what was said and shown, so they are deleted together with it. */
export const cacheDirOf = (visitId: string) => `.cache/visits/${visitId}`;
export const clearCache = (visitId: string) => rm(cacheDirOf(visitId), { recursive: true, force: true });

export const MAX_PHOTOS = 80;
/** Each one is a separate model call in every analysis. */
const MAX_OTHER = 40;
const MAX_PER_CUSTOMER_TASK = 5;
const LABEL: Record<Exclude<AssetRow["kind"], "photo">, string> = { voice: "note", conversation: "talk", document: "doc", transcript: "t" };
const EDITABLE: Status[] = ["scheduled", "in_progress", "needs_field", "submitted", "in_review"];
const VISIT = `v.id, v.org_id, v.checklist, v.customer_name, v.address, v.scheduled_at, v.assignee_id, u.name AS assignee_name, v.status,
  v.version, v.result, v.result_version, v.external_id, v.approved_at, v.updated_at`;

export async function emit(sql: Sql, orgId: string, visitId: string | null, actor: string, type: string, data: object = {}) {
  await sql.query("INSERT INTO events (org_id, visit_id, actor, type, data) VALUES ($1, $2, $3, $4, $5)", [orgId, visitId, actor, type, json(data)]);
}

export async function enqueue(sql: Sql, kind: JobKind, visitId: string, assetId: string | null = null) {
  await sql.query("INSERT INTO jobs (kind, visit_id, asset_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [kind, visitId, assetId]);
}

/** What the worker on site sees right after taking a photo. */
export function photoCheck(photo: Stage1Result, hintPartId: string | null): PhotoCheck {
  const o = photo.output;
  if (!o) throw new Error(photo.error ?? "The photo could not be checked");
  const caption = o.caption;
  // A usable photo counts for every slot it fits, whatever it was taken for.
  const fits = o.quality.usable ? o.slotMatches.filter((m) => m.confidence >= MIN_SLOT_CONFIDENCE && !m.unmet.trim()).map((m) => m.partId) : [];
  if (!o.quality.usable) return { verdict: "retake", message: o.quality.note || "The photo can't be used", caption, fits };
  if (hintPartId) {
    const match = o.slotMatches.find((m) => m.partId === hintPartId && m.confidence >= MIN_SLOT_CONFIDENCE);
    if (!match) return { verdict: "wrong_subject", message: "This photo doesn't seem to show what was asked for.", caption, fits };
    if (match.unmet.trim()) return { verdict: "retake", message: match.unmet.trim(), caption, fits };
  }
  return { verdict: "ok", message: "", caption, fits };
}

export type NextStep = { kind: "photo" | "question"; id: string; title: string; detail: string; retake: boolean };

/** What to do before leaving: required photos first, then required questions nobody has answered. */
export function nextSteps(visit: Pick<VisitRow, "checklist" | "result">): NextStep[] {
  if (!visit.result) return [];
  const { slots, items } = visit.result.stage3;
  const slotTitle = new Map(imageSlots(visit.checklist).map((s) => [s.partId, s.partTitle || s.itemTitle]));
  const photos = slots
    .filter((s) => s.required && (s.status === "missing" || s.status === "needs_human"))
    // "No matching photo." only repeats what the list says; notes about what was said or why to retake stay.
    .map((s): NextStep => ({ kind: "photo", id: s.partId, title: slotTitle.get(s.partId) ?? "Photo", detail: s.note === "No matching photo." ? "" : s.note, retake: s.status === "needs_human" }));
  const requiredItems = new Set(
    visit.checklist.blocks.flatMap((b) => b.segments.flatMap((s) => s.items)).filter((i) => "required" in i && i.required).map((i) => i.id),
  );
  const itemById = new Map(answerItems(visit.checklist).map((i) => [i.itemId, i]));
  const questions = items
    .filter((i) => requiredItems.has(i.itemId) && !i.lockedByHuman && (i.status === "missing" || i.status === "needs_human"))
    .map((i): NextStep => ({ kind: "question", id: i.itemId, title: itemById.get(i.itemId)?.title ?? "Question", detail: i.note, retake: false }));
  return [...photos, ...questions];
}

/** Looks up what a task is about, and refuses targets that aren't in this checklist. */
export function taskTitles(checklist: Checklist) {
  const slots = new Map(imageSlots(checklist).map((s) => [s.partId, s.partTitle || s.itemTitle]));
  const items = new Map(answerItems(checklist).map((i) => [i.itemId, i.title]));
  return (t: Pick<TaskInput, "kind" | "targetId">): string => {
    const title = (t.kind === "photo" ? slots : items).get(t.targetId);
    if (title === undefined) throw new DomainError(400, "Unknown photo slot or question");
    return title;
  };
}

export class Visits {
  constructor(private db: Db, private storage: Storage) {}

  /** Every read goes through here: other companies' visits don't exist, and field workers only see their own. */
  async get(actor: Actor, id: string, sql: Sql = this.db, lock = false): Promise<VisitRow> {
    const [visit] = await sql.query<VisitRow>(
      `SELECT ${VISIT} FROM visits v LEFT JOIN users u ON u.id = v.assignee_id
       WHERE v.id = $1 AND v.org_id = $2 AND ($3::uuid IS NULL OR (v.assignee_id = $3 AND v.status <> 'approved')) ${lock ? "FOR UPDATE OF v" : ""}`,
      [id, actor.orgId, actor.role === "field" ? actor.userId : null],
    );
    if (!visit) throw new DomainError(404, "Visit not found");
    return visit;
  }
  async list(actor: Actor): Promise<VisitRow[]> {
    return this.db.query<VisitRow>(
      `SELECT ${VISIT} FROM visits v LEFT JOIN users u ON u.id = v.assignee_id
       WHERE v.org_id = $1 AND ($2::uuid IS NULL OR (v.assignee_id = $2 AND v.status <> 'approved')) ORDER BY v.scheduled_at`,
      [actor.orgId, actor.role === "field" ? actor.userId : null],
    );
  }
  assets = (visitId: string, sql: Sql = this.db) => sql.query<AssetRow>("SELECT * FROM assets WHERE visit_id = $1 ORDER BY created_at, label", [visitId]);
  tasks = (visitId: string, sql: Sql = this.db) => sql.query<TaskRow>("SELECT * FROM tasks WHERE visit_id = $1 ORDER BY created_at, title", [visitId]);
  answers = (visitId: string, sql: Sql = this.db) => sql.query<AnswerRow>("SELECT item_id, value, seen FROM answers WHERE visit_id = $1", [visitId]);
  activity = (visitId: string) =>
    this.db.query("SELECT id, actor, type, data, created_at FROM events WHERE visit_id = $1 ORDER BY id DESC LIMIT 100", [visitId]);

  /** The newest job of each kind, so the UI can show what is running or has failed. */
  jobs = (visitId: string) =>
    this.db.query<{ kind: JobKind; asset_id: string | null; status: string; progress: string; error: string | null }>(
      `SELECT DISTINCT ON (kind, asset_id) kind, asset_id, status, progress, error FROM jobs WHERE visit_id = $1 ORDER BY kind, asset_id, id DESC`,
      [visitId],
    );

  async create(
    actor: Actor, v: { checklist: Checklist; customerName: string; address: string; scheduledAt: string; assigneeId: string | null; externalId?: string },
  ): Promise<{ id: string; created: boolean }> {
    if (actor.role !== "integration") this.requirePlanner(actor);
    return this.db.tx(async (sql) => {
      // A system that retries with the same project id gets the visit it already created.
      if (v.externalId) {
        await sql.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`visit:${actor.orgId}:${v.externalId}`]);
        const [found] = await sql.query<{ id: string }>("SELECT id FROM visits WHERE org_id = $1 AND external_id = $2", [actor.orgId, v.externalId]);
        if (found) return { id: found.id, created: false };
      }
      await this.checkAssignee(sql, actor, v.assigneeId);
      const [row] = await sql.query<{ id: string }>(
        "INSERT INTO visits (org_id, checklist, customer_name, address, scheduled_at, assignee_id, external_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
        [actor.orgId, json(v.checklist), v.customerName, v.address, v.scheduledAt, v.assigneeId, v.externalId ?? null],
      );
      await emit(sql, actor.orgId, row!.id, actor.name, "visit.created");
      return { id: row!.id, created: true };
    });
  }

  async assign(actor: Actor, id: string, assigneeId: string | null): Promise<void> {
    this.requirePlanner(actor);
    await this.change(actor, id, ["scheduled", "in_progress", "needs_field"], async (sql) => {
      await this.checkAssignee(sql, actor, assigneeId);
      await sql.query("UPDATE visits SET assignee_id = $2, updated_at = now() WHERE id = $1", [id, assigneeId]);
      return { type: "visit.assigned" };
    });
  }

  async updateDetails(actor: Actor, id: string, v: { customerName: string; address: string; scheduledAt: string }): Promise<void> {
    this.requirePlanner(actor);
    await this.change(actor, id, EDITABLE, async (sql) => {
      await sql.query("UPDATE visits SET customer_name = $2, address = $3, scheduled_at = $4, updated_at = now() WHERE id = $1", [id, v.customerName, v.address, v.scheduledAt]);
      return { type: "visit.details_changed" };
    });
  }

  /**
   * Stores one photo, recording, document or transcript. Safe to repeat: the id comes from the phone, so a retry after a
   * lost response finds the first upload, and the same id with different content is refused.
   */
  async addAsset(
    actor: Actor, visitId: string,
    a: { id: string; kind: AssetRow["kind"]; name: string; bytes: Uint8Array<ArrayBuffer>; sha256?: string; capturedAt: string; hintPartId?: string | null; taskId?: string | null; transcript?: Transcript; consentAt?: string },
  ): Promise<{ asset: AssetRow; created: boolean }> {
    const sha256 = createHash("sha256").update(a.bytes).digest("hex");
    if (a.sha256 && a.sha256.toLowerCase() !== sha256) throw new DomainError(400, "The upload was damaged on the way. Please send it again.");
    const type = this.detectType(a.kind, a.bytes);
    if (a.kind === "conversation" && !a.consentAt) throw new DomainError(400, "Everyone who can be heard has to agree to the recording first");
    const visit = await this.get(actor, visitId);

    const existing = async (sql: Sql) => {
      const [found] = await sql.query<AssetRow>("SELECT * FROM assets WHERE id = $1", [a.id]);
      if (found && (found.visit_id !== visitId || found.sha256 !== sha256)) throw new DomainError(409, "This upload id is already used for another file");
      return found;
    };
    const before = await existing(this.db);
    if (before) return { asset: before, created: false };
    if (a.hintPartId && !imageSlots(visit.checklist).some((s) => s.partId === a.hintPartId)) throw new DomainError(400, "Unknown photo slot");

    // Checked before anything is stored, so a refused upload leaves no file behind, and again below under the lock.
    await this.checkUpload(this.db, visit, actor, a);
    // The key contains the content hash, so a concurrent upload can't replace someone else's bytes.
    const key = `${visitId}/${a.id}-${sha256.slice(0, 16)}${type.ext}`;
    await this.storage.put(key, a.bytes);

    return this.db.tx(async (sql) => {
      const v = await this.get(actor, visitId, sql, true); // the lock also makes label numbers unique
      const again = await existing(sql);
      if (again) return { asset: again, created: false };
      // Deleted while it was being stored. The id can never be used again, so removing the file is safe.
      if ((await this.deletedAssets(visitId, sql)).includes(a.id)) {
        await this.storage.remove(key);
        throw new DomainError(409, "This file was deleted");
      }
      const count = await this.checkUpload(sql, v, actor, a);
      // Counting every file ever added means a deleted file's label is never given to a new one.
      const n = count.ever + 1;
      const label = a.kind === "photo" ? `photo_${String(n).padStart(3, "0")}` : `${LABEL[a.kind]}${n}`;
      const [asset] = await sql.query<AssetRow>(
        `INSERT INTO assets (id, visit_id, kind, label, name, sha256, mime, bytes, storage_key, captured_at, hint_part_id, task_id, transcript, created_by, consent)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
        [a.id, visitId, a.kind, label, a.name.slice(0, 120), sha256, type.mime, a.bytes.length, key, a.capturedAt, a.hintPartId ?? null, a.taskId ?? null, json(a.transcript), actor.userId || null,
          json(a.kind === "conversation" ? { confirmedAt: a.consentAt, confirmedBy: actor.name } satisfies Partial<Consent> : null)],
      );
      await sql.query("UPDATE visits SET version = version + 1, updated_at = now(), status = CASE WHEN status = 'scheduled' THEN 'in_progress' ELSE status END WHERE id = $1", [visitId]);
      if (a.kind === "photo") await enqueue(sql, "check_photo", visitId, a.id);
      if (a.kind === "voice" || a.kind === "conversation" || a.kind === "document") await enqueue(sql, "transcribe", visitId, a.id);
      if (v.status === "submitted" || v.status === "in_review") await enqueue(sql, "analyse", visitId);
      await emit(sql, v.org_id, visitId, actor.name, "asset.added", { label, kind: a.kind });
      return { asset: asset!, created: true };
    });
  }

  /** Everything that can refuse an upload. Returns how many files of this kind are stored, and how many there ever were. */
  private async checkUpload(
    sql: Sql, visit: VisitRow, actor: Actor, a: { id: string; kind: AssetRow["kind"]; hintPartId?: string | null; taskId?: string | null; consentAt?: string },
  ): Promise<{ stored: number; ever: number }> {
    if ((await this.deletedAssets(visit.id, sql)).includes(a.id)) throw new DomainError(409, "This file was deleted");
    const open: Status[] = actor.role === "field" ? ["scheduled", "in_progress", "needs_field"] : EDITABLE;
    if (!open.includes(visit.status)) throw new DomainError(409, "This visit no longer accepts uploads", { status: visit.status });
    if (a.kind === "conversation") {
      // Phones can be offline for days, but an agreement from the future or from long ago can't be right.
      const age = Date.now() - Date.parse(a.consentAt ?? "");
      if (!(age > -5 * 60_000 && age < 30 * 24 * 3600_000)) throw new DomainError(400, "The time of the agreement can't be right. Please check the phone's clock.");
    }
    if (a.taskId || actor.role === "customer") {
      // Customers can only answer the open tasks of their own request, and field workers only their own tasks.
      const [task] = await sql.query<{ files: number; kind: TaskRow["kind"]; part_id: string | null }>(
        `SELECT t.kind, t.part_id, (SELECT count(*)::int FROM assets a WHERE a.task_id = t.id) AS files FROM tasks t LEFT JOIN customer_requests r ON r.id = t.request_id
         WHERE t.id = $1 AND t.visit_id = $2 AND t.request_id IS NOT DISTINCT FROM $3::uuid AND (r.id IS NULL OR (r.status = 'open' AND r.expires_at > now()))`,
        [a.taskId ?? null, visit.id, actor.requestId ?? null],
      );
      if (!task) throw new DomainError(actor.role === "customer" ? 409 : 400, "This request is no longer open");
      if (actor.role === "customer" && task.files >= MAX_PER_CUSTOMER_TASK) throw new DomainError(409, "That's enough for this point, thank you");
      // Something unrelated must not complete a task.
      const fits = task.kind === "photo" ? a.kind === "photo" && a.hintPartId === task.part_id : a.kind !== "photo" && a.kind !== "document";
      if (!fits) throw new DomainError(400, task.kind === "photo" ? "This task needs the requested photo" : "This task needs an answer");
    }
    const [count] = await sql.query<{ stored: number; others: number; ever: number }>(
      `SELECT (SELECT count(*)::int FROM assets WHERE visit_id = $1 AND kind = $2) AS stored,
              (SELECT count(*)::int FROM assets WHERE visit_id = $1 AND kind <> 'photo') AS others,
              (SELECT count(*)::int FROM events WHERE visit_id = $1 AND type = 'asset.added' AND data->>'kind' = $2) AS ever`, [visit.id, a.kind],
    );
    if (a.kind === "photo" && count!.stored >= MAX_PHOTOS) throw new DomainError(409, `A visit can have at most ${MAX_PHOTOS} photos`);
    if (a.kind !== "photo" && count!.others >= MAX_OTHER) throw new DomainError(409, `A visit can have at most ${MAX_OTHER} recordings and documents`);
    return count!;
  }

  /**
   * Deletes a file: a wrong photo, or a recording when someone withdraws their agreement. The analysis uses it, so the
   * whole result goes too and is made again without it. Field workers can only delete their own files.
   */
  async deleteAsset(actor: Actor, id: string, assetId: string): Promise<void> {
    let key = "";
    await this.change(actor, id, actor.role === "field" ? ["scheduled", "in_progress", "needs_field"] : EDITABLE, async (sql, visit) => {
      const [asset] = await sql.query<AssetRow>(
        `DELETE FROM assets WHERE id = $1 AND visit_id = $2 AND kind <> 'transcript' AND ($3::uuid IS NULL OR created_by = $3) RETURNING *`,
        [assetId, id, actor.role === "field" ? actor.userId : null],
      );
      if (!asset) throw new DomainError(404, "This file can't be deleted");
      key = asset.storage_key;
      await sql.query("UPDATE visits SET version = version + 1, result = NULL, result_version = NULL, updated_at = now() WHERE id = $1", [id]);
      if (visit.status === "submitted" || visit.status === "in_review" || visit.result) await enqueue(sql, "analyse", id);
      return { type: "asset.deleted", data: { assetId: asset.id, label: asset.label, kind: asset.kind } };
    });
    await this.storage.remove(key);
    await clearCache(id);
  }

  /** A phone keeps its copy for a while. It must never send a deleted file again, and it deletes its copy too. */
  async deletedAssets(visitId: string, sql: Sql = this.db): Promise<string[]> {
    const rows = await sql.query<{ id: string | null }>("SELECT data->>'assetId' AS id FROM events WHERE visit_id = $1 AND type = 'asset.deleted'", [visitId]);
    return rows.flatMap((r) => r.id ?? []);
  }

  /** Runs the full analysis without submitting, so the worker can see what is still missing. */
  async check(actor: Actor, id: string): Promise<void> {
    await this.change(actor, id, ["in_progress", "needs_field", "submitted", "in_review"], async (sql) => {
      await enqueue(sql, "analyse", id);
      return { type: "visit.check_requested" };
    });
  }

  /**
   * The phone lists everything it captured. The visit is only submitted once the server has all of it, and every
   * follow-up task has new evidence or a reason why it can't be done.
   */
  async submit(actor: Actor, id: string, assetIds: string[]): Promise<void> {
    await this.db.tx(async (sql) => {
      const visit = await this.get(actor, id, sql, true);
      const assets = await this.assets(id, sql);
      const stored = new Set(assets.map((a) => a.id));
      const deleted = new Set(await this.deletedAssets(id, sql));
      const missing = assetIds.filter((x) => !stored.has(x) && !deleted.has(x));
      if (missing.length) throw new DomainError(409, `${missing.length} file(s) haven't been uploaded yet`, { missingAssets: missing });
      // The first request went through but its response got lost.
      if (visit.status === "submitted" || visit.status === "in_review") return;
      if (visit.status !== "in_progress" && visit.status !== "needs_field") throw new DomainError(409, "This visit can't be submitted now", { status: visit.status });
      if (!assets.length) throw new DomainError(409, "There is nothing to submit yet");
      const open = (await this.tasks(id, sql)).filter((t) => t.status === "open" && !t.request_id);
      const untouched = open.filter((t) => !assets.some((a) => a.task_id === t.id));
      if (untouched.length) throw new DomainError(409, `${untouched.length} task(s) are still open`, { openTasks: untouched.map((t) => t.id) });
      await sql.query("UPDATE tasks SET status = 'done', closed_at = now() WHERE visit_id = $1 AND status = 'open' AND request_id IS NULL", [id]);
      await sql.query("UPDATE visits SET status = 'submitted', updated_at = now() WHERE id = $1", [id]);
      await enqueue(sql, "analyse", id);
      await emit(sql, visit.org_id, id, actor.name, "visit.submitted", { files: assets.length });
    });
  }

  async skipTask(actor: Actor, visitId: string, taskId: string, reason: string): Promise<void> {
    await this.change(actor, visitId, ["needs_field"], async (sql) => {
      const [task] = await sql.query<TaskRow>(
        "UPDATE tasks SET status = 'cancelled', closed_at = now() WHERE id = $1 AND visit_id = $2 AND status = 'open' AND request_id IS NULL RETURNING *", [taskId, visitId],
      );
      if (!task) throw new DomainError(409, "This task is no longer open");
      return { type: "task.skipped", data: { title: task.title, reason } };
    });
  }

  async sendBack(actor: Actor, id: string, tasks: TaskInput[], draftId?: string): Promise<void> {
    this.requirePlanner(actor);
    await this.change(actor, id, ["in_review"], async (sql, visit) => {
      if (!visit.assignee_id) throw new DomainError(409, "Assign a field worker first");
      await this.addTasks(sql, actor, visit, tasks, null);
      if (draftId) await this.closeDraft(sql, id, draftId, "used");
      await sql.query("UPDATE visits SET status = 'needs_field', updated_at = now() WHERE id = $1", [id]);
      return { type: "visit.sent_back", data: { tasks: tasks.length } };
    });
  }

  /** `requestId` is set for tasks the customer gets instead of the field worker. */
  async addTasks(sql: Sql, actor: Actor, visit: VisitRow, tasks: TaskInput[], requestId: string | null): Promise<void> {
    if (!tasks.length) throw new DomainError(400, "Add at least one task");
    const title = taskTitles(visit.checklist);
    for (const t of tasks) {
      await sql.query("INSERT INTO tasks (visit_id, kind, part_id, item_id, title, instructions, created_by, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)", [
        visit.id, t.kind, t.kind === "photo" ? t.targetId : null, t.kind === "question" ? t.targetId : null, title(t), t.instructions, actor.userId, requestId,
      ]);
    }
  }

  // ---- Follow-ups suggested by an AI assistant. They change nothing until a planner sends them.
  drafts = (visitId: string) => this.db.query<DraftRow>("SELECT * FROM drafts WHERE visit_id = $1 AND status = 'open' ORDER BY created_at", [visitId]);
  async addDraft(actor: Actor, id: string, d: { audience: DraftRow["audience"]; reason: string; tasks: TaskInput[] }): Promise<string> {
    let draftId = "";
    await this.change(actor, id, ["in_review"], async (sql, visit) => {
      const title = taskTitles(visit.checklist);
      for (const t of d.tasks) title(t); // refuses unknown targets
      const [open] = await sql.query<{ n: number }>("SELECT count(*)::int AS n FROM drafts WHERE visit_id = $1 AND status = 'open'", [id]);
      if (open!.n >= 5) throw new DomainError(409, "There are already five open drafts for this visit");
      const [row] = await sql.query<{ id: string }>("INSERT INTO drafts (visit_id, created_by, audience, reason, tasks) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
        id, actor.name, d.audience, d.reason, json(d.tasks),
      ]);
      draftId = row!.id;
      return { type: "draft.created", data: { tasks: d.tasks.length, audience: d.audience } };
    });
    return draftId;
  }
  async dismissDraft(actor: Actor, id: string, draftId: string): Promise<void> {
    this.requirePlanner(actor);
    await this.change(actor, id, EDITABLE, async (sql) => {
      await this.closeDraft(sql, id, draftId, "dismissed");
      return { type: "draft.dismissed" };
    });
  }
  async closeDraft(sql: Sql, visitId: string, draftId: string, status: "used" | "dismissed"): Promise<void> {
    const done = await sql.query("UPDATE drafts SET status = $3 WHERE id = $1 AND visit_id = $2 AND status = 'open' RETURNING id", [draftId, visitId, status]);
    if (!done.length) throw new DomainError(409, "This draft is no longer open");
  }

  /** value undefined removes the planner's answer, null means deliberately empty. */
  async setAnswer(actor: Actor, id: string, itemId: string, value: AnswerValue | null | undefined): Promise<void> {
    this.requirePlanner(actor);
    await this.change(actor, id, EDITABLE.slice(1), async (sql, visit) => {
      if (value === undefined) await sql.query("DELETE FROM answers WHERE visit_id = $1 AND item_id = $2", [id, itemId]);
      else {
        // "Seen" is what the planner's screen was based on, not uploads that are still being analysed.
        const seen = visit.result ? [...visit.result.stage1.map((p) => p.photoId), ...visit.result.conversations.map((c) => c.sourceId)] : [];
        await sql.query(
          `INSERT INTO answers (visit_id, item_id, value, seen, user_id) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (visit_id, item_id) DO UPDATE SET value = excluded.value, seen = excluded.seen, user_id = excluded.user_id, updated_at = now()`,
          [id, itemId, json(value), json(seen), actor.userId],
        );
      }
      await sql.query("UPDATE visits SET version = version + 1, updated_at = now() WHERE id = $1", [id]);
      await enqueue(sql, "analyse", id);
      return { type: value === undefined ? "answer.unlocked" : "answer.set", data: { itemId } };
    });
  }

  /** Approving with open points is allowed, but only on purpose, and it is recorded. */
  async approve(actor: Actor, id: string, acceptOpen: boolean): Promise<void> {
    this.requirePlanner(actor);
    await this.change(actor, id, ["in_review"], async (sql, visit) => {
      if (!visit.result || visit.result_version !== visit.version) throw new DomainError(409, "Wait until the latest changes have been analysed");
      const { items, slots } = visit.result.stage3;
      if ([...items, ...slots].some((x) => x.status === "stage_error")) throw new DomainError(409, "Part of the analysis failed. Run it again before approving.");
      const conflicts = items.filter((i) => !i.lockedByHuman && i.status === "conflict").length;
      const alerts = items.filter((i) => i.revalidationAlert).length;
      const waiting = (await this.tasks(id, sql)).filter((t) => t.status === "open").length;
      const open = conflicts + alerts + nextSteps(visit).length + waiting;
      if (open && !acceptOpen) throw new DomainError(409, `${open} point(s) are still open`, { openPoints: open });
      await sql.query("UPDATE visits SET status = 'approved', approved_by = $2, approved_at = now(), updated_at = now() WHERE id = $1", [id, actor.userId]);
      // The customer's link stops working, so nothing can arrive after the approval.
      await sql.query("UPDATE customer_requests SET status = 'cancelled', session_hash = NULL WHERE visit_id = $1 AND status = 'open'", [id]);
      await sql.query("UPDATE tasks SET status = 'cancelled', closed_at = now() WHERE visit_id = $1 AND status = 'open'", [id]);
      await queueWebhooks(sql, await this.get(actor, id, sql), await this.assets(id, sql));
      return { type: "visit.approved", data: { openPoints: open } };
    });
  }

  async reopen(actor: Actor, id: string): Promise<void> {
    this.requirePlanner(actor);
    await this.change(actor, id, ["approved"], async (sql) => {
      await sql.query("UPDATE visits SET status = 'in_review', approved_by = NULL, approved_at = NULL, updated_at = now() WHERE id = $1", [id]);
      return { type: "visit.reopened" };
    });
  }

  async change(
    actor: Actor, id: string, allowed: Status[],
    fn: (sql: Sql, visit: VisitRow) => Promise<{ type: string; data?: object }>,
  ) {
    await this.db.tx(async (sql) => {
      const visit = await this.get(actor, id, sql, true);
      if (!allowed.includes(visit.status)) throw new DomainError(409, "This isn't possible in the visit's current status", { status: visit.status });
      const event = await fn(sql, visit);
      await emit(sql, visit.org_id, id, actor.name, event.type, event.data);
    });
  }
  requirePlanner(actor: Actor) {
    if (actor.role !== "planner" && actor.role !== "admin") throw new DomainError(403, "Only planners can do this");
  }
  private async checkAssignee(sql: Sql, actor: Actor, assigneeId: string | null) {
    if (assigneeId && !(await sql.query("SELECT 1 FROM users WHERE id = $1 AND org_id = $2 AND role = 'field'", [assigneeId, actor.orgId])).length)
      throw new DomainError(400, "Unknown field worker");
  }
  private detectType(kind: AssetRow["kind"], bytes: Uint8Array): { ext: string; mime: string } {
    if (kind === "transcript") return { ext: ".json", mime: "application/json" };
    if (kind === "conversation" || kind === "document") {
      const found = kind === "conversation" ? audioType(bytes) : documentType(bytes);
      if (!found) throw new DomainError(400, kind === "conversation" ? "Recordings must be M4A, MP3, WAV, OGG, FLAC or WebM files" : "Documents must be PDF, JPEG, PNG, WebP or plain text files");
      if (bytes.length > MAX_INLINE_BYTES) throw new DomainError(400, "This file is too large. The limit is 14 MB.");
      return found;
    }
    const type = kind === "photo" ? imageType(bytes) : isWav(bytes) ? { ext: ".wav", mime: "audio/wav" } : undefined;
    if (!type) throw new DomainError(400, kind === "photo" ? "Only JPEG, PNG and WebP photos are supported" : "Recordings must be WAV files");
    return type;
  }
}
