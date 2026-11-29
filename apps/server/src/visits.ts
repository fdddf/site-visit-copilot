import { createHash } from "node:crypto";
import {
  answerItems, imageSlots, MIN_SLOT_CONFIDENCE, type AnswerValue, type Checklist, type HumanLock, type PipelineResult, type Stage1Result, type Transcript,
} from "@svc/core";
import type { Actor } from "./auth.js";
import { json, type Db, type Sql } from "./db.js";
import type { Storage } from "./storage.js";
import { imageType, isWav } from "./validate.js";

export type Status = "scheduled" | "in_progress" | "submitted" | "in_review" | "needs_field" | "approved";
export type VisitRow = {
  id: string; org_id: string; checklist: Checklist; customer_name: string; address: string; scheduled_at: string;
  assignee_id: string | null; assignee_name: string | null; status: Status; version: number; result: PipelineResult | null;
  result_version: number | null; approved_at: string | null; updated_at: string;
};
export type PhotoCheck = { verdict: "ok" | "retake" | "wrong_subject"; message: string; caption: string; fits: string[] };
export type AssetRow = {
  id: string; visit_id: string; kind: "photo" | "voice" | "transcript"; label: string; name: string; sha256: string; mime: string; bytes: number;
  storage_key: string; captured_at: string; hint_part_id: string | null; task_id: string | null; transcript: Transcript | null; check_result: PhotoCheck | null;
};
export type TaskRow = {
  id: string; visit_id: string; kind: "photo" | "question"; part_id: string | null; item_id: string | null;
  title: string; instructions: string; status: "open" | "done" | "cancelled"; created_at: string;
};
export type AnswerRow = HumanLock & { item_id: string };
export type JobKind = "analyse" | "check_photo" | "transcribe";

/** An expected problem with a message for the user. `data` lets a client react, e.g. upload what is missing. */
export class DomainError extends Error {
  constructor(public status: 400 | 403 | 404 | 409, message: string, public data: Record<string, unknown> = {}) {
    super(message);
  }
}

export const MAX_PHOTOS = 80;
const VISIT = `v.id, v.org_id, v.checklist, v.customer_name, v.address, v.scheduled_at, v.assignee_id, u.name AS assignee_name, v.status,
  v.version, v.result, v.result_version, v.approved_at, v.updated_at`;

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
    if (!match) return { verdict: "wrong_subject", message: "This photo doesn't seem to show what was asked for", caption, fits };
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

export class Visits {
  constructor(private db: Db, private storage: Storage) {}

  /** Every read goes through here: other companies' visits don't exist, and field workers only see their own. */
  async get(actor: Actor, id: string, sql: Sql = this.db, lock = false): Promise<VisitRow> {
    const [visit] = await sql.query<VisitRow>(
      `SELECT ${VISIT} FROM visits v LEFT JOIN users u ON u.id = v.assignee_id
       WHERE v.id = $1 AND v.org_id = $2 AND ($3::uuid IS NULL OR v.assignee_id = $3) ${lock ? "FOR UPDATE OF v" : ""}`,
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

  async create(actor: Actor, v: { checklist: Checklist; customerName: string; address: string; scheduledAt: string; assigneeId: string | null }): Promise<string> {
    this.requirePlanner(actor);
    return this.db.tx(async (sql) => {
      await this.checkAssignee(sql, actor, v.assigneeId);
      const [row] = await sql.query<{ id: string }>(
        "INSERT INTO visits (org_id, checklist, customer_name, address, scheduled_at, assignee_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        [actor.orgId, json(v.checklist), v.customerName, v.address, v.scheduledAt, v.assigneeId],
      );
      await emit(sql, actor.orgId, row!.id, actor.name, "visit.created");
      return row!.id;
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
    await this.change(actor, id, ["scheduled", "in_progress", "needs_field", "submitted", "in_review"], async (sql) => {
      await sql.query("UPDATE visits SET customer_name = $2, address = $3, scheduled_at = $4, updated_at = now() WHERE id = $1", [id, v.customerName, v.address, v.scheduledAt]);
      return { type: "visit.details_changed" };
    });
  }

  /**
   * Stores one photo, recording or transcript. Safe to repeat: the id comes from the phone, so a retry after a
   * lost response finds the first upload, and the same id with different content is refused.
   */
  async addAsset(
    actor: Actor, visitId: string,
    a: { id: string; kind: AssetRow["kind"]; name: string; bytes: Uint8Array<ArrayBuffer>; sha256?: string; capturedAt: string; hintPartId?: string | null; taskId?: string | null; transcript?: Transcript },
  ): Promise<{ asset: AssetRow; created: boolean }> {
    const sha256 = createHash("sha256").update(a.bytes).digest("hex");
    if (a.sha256 && a.sha256.toLowerCase() !== sha256) throw new DomainError(400, "The upload was damaged on the way. Please send it again.");
    const type = this.detectType(a.kind, a.bytes);
    const visit = await this.get(actor, visitId);

    const existing = async (sql: Sql) => {
      const [found] = await sql.query<AssetRow>("SELECT * FROM assets WHERE id = $1", [a.id]);
      if (found && (found.visit_id !== visitId || found.sha256 !== sha256)) throw new DomainError(409, "This upload id is already used for another file");
      return found;
    };
    const before = await existing(this.db);
    if (before) return { asset: before, created: false };
    if (a.hintPartId && !imageSlots(visit.checklist).some((s) => s.partId === a.hintPartId)) throw new DomainError(400, "Unknown photo slot");

    // The key contains the content hash, so a concurrent upload can't replace someone else's bytes.
    const key = `${visitId}/${a.id}-${sha256.slice(0, 16)}${type.ext}`;
    await this.storage.put(key, a.bytes);

    return this.db.tx(async (sql) => {
      const v = await this.get(actor, visitId, sql, true); // the lock also makes label numbers unique
      const again = await existing(sql);
      if (again) return { asset: again, created: false };
      const open: Status[] = actor.role === "field" ? ["scheduled", "in_progress", "needs_field"] : ["scheduled", "in_progress", "needs_field", "submitted", "in_review"];
      if (!open.includes(v.status)) throw new DomainError(409, "This visit no longer accepts uploads", { status: v.status });
      if (a.taskId && !(await sql.query("SELECT 1 FROM tasks WHERE id = $1 AND visit_id = $2", [a.taskId, visitId])).length) throw new DomainError(400, "Unknown task");

      const [count] = await sql.query<{ n: number }>("SELECT count(*)::int AS n FROM assets WHERE visit_id = $1 AND kind = $2", [visitId, a.kind]);
      const n = count!.n + 1;
      if (a.kind === "photo" && n > MAX_PHOTOS) throw new DomainError(409, `A visit can have at most ${MAX_PHOTOS} photos`);
      const label = a.kind === "photo" ? `photo_${String(n).padStart(3, "0")}` : a.kind === "voice" ? `note${n}` : `t${n}`;
      const [asset] = await sql.query<AssetRow>(
        `INSERT INTO assets (id, visit_id, kind, label, name, sha256, mime, bytes, storage_key, captured_at, hint_part_id, task_id, transcript, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
        [a.id, visitId, a.kind, label, a.name.slice(0, 120), sha256, type.mime, a.bytes.length, key, a.capturedAt, a.hintPartId ?? null, a.taskId ?? null, json(a.transcript), actor.userId],
      );
      await sql.query("UPDATE visits SET version = version + 1, updated_at = now(), status = CASE WHEN status = 'scheduled' THEN 'in_progress' ELSE status END WHERE id = $1", [visitId]);
      if (a.kind === "photo") await enqueue(sql, "check_photo", visitId, a.id);
      if (a.kind === "voice") await enqueue(sql, "transcribe", visitId, a.id);
      if (v.status === "submitted" || v.status === "in_review") await enqueue(sql, "analyse", visitId);
      await emit(sql, v.org_id, visitId, actor.name, "asset.added", { label, kind: a.kind });
      return { asset: asset!, created: true };
    });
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
      const missing = assetIds.filter((x) => !stored.has(x));
      if (missing.length) throw new DomainError(409, `${missing.length} file(s) haven't been uploaded yet`, { missingAssets: missing });
      // The first request went through but its response got lost.
      if (visit.status === "submitted" || visit.status === "in_review") return;
      if (visit.status !== "in_progress" && visit.status !== "needs_field") throw new DomainError(409, "This visit can't be submitted now", { status: visit.status });
      if (!assets.length) throw new DomainError(409, "There is nothing to submit yet");
      const open = (await this.tasks(id, sql)).filter((t) => t.status === "open");
      const untouched = open.filter((t) => !assets.some((a) => a.task_id === t.id));
      if (untouched.length) throw new DomainError(409, `${untouched.length} task(s) are still open`, { openTasks: untouched.map((t) => t.id) });
      await sql.query("UPDATE tasks SET status = 'done', closed_at = now() WHERE visit_id = $1 AND status = 'open'", [id]);
      await sql.query("UPDATE visits SET status = 'submitted', updated_at = now() WHERE id = $1", [id]);
      await enqueue(sql, "analyse", id);
      await emit(sql, visit.org_id, id, actor.name, "visit.submitted", { files: assets.length });
    });
  }

  async skipTask(actor: Actor, visitId: string, taskId: string, reason: string): Promise<void> {
    await this.change(actor, visitId, ["needs_field"], async (sql) => {
      const [task] = await sql.query<TaskRow>(
        "UPDATE tasks SET status = 'cancelled', closed_at = now() WHERE id = $1 AND visit_id = $2 AND status = 'open' RETURNING *", [taskId, visitId],
      );
      if (!task) throw new DomainError(409, "This task is no longer open");
      return { type: "task.skipped", data: { title: task.title, reason } };
    });
  }

  async sendBack(actor: Actor, id: string, tasks: Array<{ kind: TaskRow["kind"]; targetId: string; instructions: string }>): Promise<void> {
    this.requirePlanner(actor);
    await this.change(actor, id, ["in_review"], async (sql, visit) => {
      if (!visit.assignee_id) throw new DomainError(409, "Assign a field worker first");
      if (!tasks.length) throw new DomainError(400, "Add at least one task");
      const slots = new Map(imageSlots(visit.checklist).map((s) => [s.partId, s.partTitle || s.itemTitle]));
      const items = new Map(answerItems(visit.checklist).map((i) => [i.itemId, i.title]));
      for (const t of tasks) {
        const title = (t.kind === "photo" ? slots : items).get(t.targetId);
        if (!title) throw new DomainError(400, "Unknown photo slot or question");
        await sql.query("INSERT INTO tasks (visit_id, kind, part_id, item_id, title, instructions, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
          id, t.kind, t.kind === "photo" ? t.targetId : null, t.kind === "question" ? t.targetId : null, title, t.instructions, actor.userId,
        ]);
      }
      await sql.query("UPDATE visits SET status = 'needs_field', updated_at = now() WHERE id = $1", [id]);
      return { type: "visit.sent_back", data: { tasks: tasks.length } };
    });
  }

  /** value undefined removes the planner's answer, null means deliberately empty. */
  async setAnswer(actor: Actor, id: string, itemId: string, value: AnswerValue | null | undefined): Promise<void> {
    this.requirePlanner(actor);
    await this.change(actor, id, ["in_progress", "needs_field", "submitted", "in_review"], async (sql, visit) => {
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
      const open = conflicts + alerts + nextSteps(visit).length;
      if (open && !acceptOpen) throw new DomainError(409, `${open} point(s) are still open`, { openPoints: open });
      await sql.query("UPDATE visits SET status = 'approved', approved_by = $2, approved_at = now(), updated_at = now() WHERE id = $1", [id, actor.userId]);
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

  private async change(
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
  private requirePlanner(actor: Actor) {
    if (actor.role === "field") throw new DomainError(403, "Only planners can do this");
  }
  private async checkAssignee(sql: Sql, actor: Actor, assigneeId: string | null) {
    if (assigneeId && !(await sql.query("SELECT 1 FROM users WHERE id = $1 AND org_id = $2 AND role = 'field'", [assigneeId, actor.orgId])).length)
      throw new DomainError(400, "Unknown field worker");
  }
  private detectType(kind: AssetRow["kind"], bytes: Uint8Array): { ext: string; mime: string } {
    if (kind === "transcript") return { ext: ".json", mime: "application/json" };
    const type = kind === "photo" ? imageType(bytes) : isWav(bytes) ? { ext: ".wav", mime: "audio/wav" } : undefined;
    if (!type) throw new DomainError(400, kind === "photo" ? "Only JPEG, PNG and WebP photos are supported" : "Recordings must be WAV files");
    return type;
  }
}
