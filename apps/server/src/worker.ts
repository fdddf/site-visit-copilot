import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  clickhouseInsert, gradiumConfigured, imageSlots, readDocument, revisionRows, runPipeline, runStage1, spanRows, transcribeConversation, transcribeWav, UnreadableError,
  type ConversationSource, type SpokenSegment, type StageModels, type Transcript,
} from "@svc/core";
import { json, type Db } from "./db.js";
import type { Storage } from "./storage.js";
import { deliverWebhook, type Send } from "./webhooks.js";
import { cacheDirOf, clearCache, emit, enqueue, photoCheck, type AnswerRow, type AssetRow, type JobKind, type VisitRow } from "./visits.js";

type Job = { id: number; kind: JobKind; visit_id: string; asset_id: string | null; attempts: number; lease_token: string };
const MAX_ATTEMPTS = 4;

/** The speech service returns single words. Sentences make readable quotes, and long pauses end one too. */
export function toTranscript(spoken: SpokenSegment[]): Transcript {
  const segments: Transcript["segments"] = [];
  let lastStart = 0;
  for (const s of spoken) {
    const last = segments.at(-1);
    if (last && !/[.!?]$/.test(last.text) && s.startSeconds - lastStart < 3) last.text += ` ${s.text}`;
    else segments.push({ timeSeconds: s.startSeconds, speaker: "Consultant", text: s.text });
    lastStart = s.startSeconds;
  }
  return { meetingName: "Voice note recorded on site by the consultant, who is the only speaker", segments };
}

/**
 * Works through the jobs table. A job is leased, not taken: if this process dies, the lease runs out and another
 * worker continues. Several workers can run side by side on Postgres.
 */
export class Worker {
  private stopped = false;
  private loops: Promise<void>[] = [];
  constructor(
    private db: Db,
    private storage: Storage,
    private opts: {
      models: StageModels; photoConcurrency: number; slots?: number; leaseSeconds?: number; pollMs?: number;
      /** Replaced in tests. */
      pipeline?: typeof runPipeline; stage1?: typeof runStage1; transcribe?: typeof transcribeWav;
      listen?: typeof transcribeConversation; read?: typeof readDocument; sendWebhook?: Send;
    },
  ) {}

  start() {
    this.loops = Array.from({ length: this.opts.slots ?? 4 }, () => this.loop(() => this.runOnce()));
    // Separate, so a slow receiver never holds up photo checks.
    this.loops.push(this.loop(() => deliverWebhook(this.db, this.opts.sendWebhook)));
  }
  async stop() {
    this.stopped = true;
    await Promise.all(this.loops);
  }
  private async loop(work: () => Promise<boolean>) {
    while (!this.stopped) {
      const worked = await work().catch((err: unknown) => {
        console.error("[worker]", err);
        return false;
      });
      if (!worked) await new Promise((r) => setTimeout(r, this.opts.pollMs ?? 500));
    }
  }

  /** Runs one due job. Returns false if there was none. */
  async runOnce(): Promise<boolean> {
    const lease = this.opts.leaseSeconds ?? 90;
    const job = await this.claim(lease);
    if (!job) return false;
    const heartbeat = setInterval(() => {
      void this.db
        .query("UPDATE jobs SET lease_until = now() + make_interval(secs => $3) WHERE id = $1 AND lease_token = $2", [job.id, job.lease_token, lease])
        .catch((err: unknown) => console.error("[worker] heartbeat failed:", err));
    }, (lease * 1000) / 3);
    try {
      if (job.kind === "analyse") await this.analyse(job);
      else if (job.kind === "check_photo") await this.checkPhoto(job);
      else await this.transcribe(job);
      await this.db.query("UPDATE jobs SET status = 'done', progress = '', error = NULL, finished_at = now() WHERE id = $1 AND lease_token = $2", [job.id, job.lease_token]);
    } catch (err) {
      console.error(`[worker] ${job.kind} ${job.id} (attempt ${job.attempts}):`, err);
      await this.fail(job, err instanceof Error ? err.message : String(err));
    } finally {
      clearInterval(heartbeat);
    }
    await this.notify(job, "job.finished");
    return true;
  }

  private async claim(lease: number): Promise<Job | undefined> {
    // A job that kills its worker every time must not be retried forever.
    await this.db.query(
      "UPDATE jobs SET status = 'failed', error = 'The worker stopped repeatedly', finished_at = now() WHERE status = 'running' AND lease_until < now() AND attempts >= $1",
      [MAX_ATTEMPTS],
    );
    return (
      await this.db.query<Job>(
        `UPDATE jobs SET status = 'running', attempts = attempts + 1, lease_token = $1, lease_until = now() + make_interval(secs => $2)
         WHERE id = (
           SELECT j.id FROM jobs j
           WHERE ((j.status = 'queued' AND j.run_after <= now()) OR (j.status = 'running' AND j.lease_until < now()))
             -- An analysis waits for open transcriptions, and for an analysis of the same visit that is already running.
             AND (j.kind <> 'analyse' OR NOT EXISTS (
               SELECT 1 FROM jobs o WHERE o.visit_id = j.visit_id AND o.id <> j.id
                 AND ((o.kind = 'transcribe' AND o.status IN ('queued', 'running')) OR (o.kind = 'analyse' AND o.status = 'running'))))
           ORDER BY (j.kind = 'analyse'), j.id LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING id, kind, visit_id, asset_id, attempts, lease_token`,
        [randomUUID(), lease],
      )
    )[0];
  }

  private async fail(job: Job, error: string) {
    const message = error.slice(0, 500);
    const retryInSeconds = 2 ** job.attempts * 2;
    const retried =
      job.attempts < MAX_ATTEMPTS
        ? await this.db.query(
            `UPDATE jobs j SET status = 'queued', run_after = now() + make_interval(secs => $3), error = $4
             WHERE j.id = $1 AND j.lease_token = $2 AND NOT EXISTS (
               SELECT 1 FROM jobs o WHERE o.status = 'queued' AND o.kind = j.kind AND o.visit_id = j.visit_id AND o.asset_id IS NOT DISTINCT FROM j.asset_id)
             RETURNING id`,
            [job.id, job.lease_token, retryInSeconds, message],
          )
        : [];
    if (!retried.length)
      await this.db.query("UPDATE jobs SET status = 'failed', error = $3, finished_at = now() WHERE id = $1 AND lease_token = $2", [job.id, job.lease_token, message]);
  }

  private async notify(job: Job, type: string) {
    await this.db.query(
      "INSERT INTO events (org_id, visit_id, actor, type, data) SELECT org_id, id, 'System', $2, $3 FROM visits WHERE id = $1",
      [job.visit_id, type, json({ kind: job.kind })],
    );
  }
  private async asset(job: Job): Promise<AssetRow> {
    const [asset] = await this.db.query<AssetRow>("SELECT * FROM assets WHERE id = $1", [job.asset_id]);
    if (!asset) throw new Error("The file no longer exists");
    return asset;
  }

  private async checkPhoto(job: Job) {
    const asset = await this.asset(job);
    const [visit] = await this.db.query<VisitRow>("SELECT checklist FROM visits WHERE id = $1", [job.visit_id]);
    const [photo] = await (this.opts.stage1 ?? runStage1)({
      photos: [{ photoId: asset.label, path: await this.storage.localFile(asset.storage_key) }],
      slots: imageSlots(visit!.checklist),
      cacheDir: `${cacheDirOf(job.visit_id)}/stage1`,
      ...this.opts.models.stage1,
    });
    const saved = await this.db.query("UPDATE assets SET check_result = $2 WHERE id = $1 RETURNING id", [asset.id, json(photoCheck(photo!, asset.hint_part_id))]);
    if (!saved.length) await clearCache(job.visit_id); // the photo was deleted during the check
  }

  private async transcribe(job: Job) {
    const asset = await this.asset(job);
    if (asset.transcript) return;
    const { transcript, problem } = await this.read(asset);
    await this.db.tx(async (sql) => {
      const saved = await sql.query("UPDATE assets SET transcript = $2, check_result = $3 WHERE id = $1 RETURNING id", [
        asset.id, json(transcript), json(problem && { verdict: "retake", message: problem, caption: "", fits: [] }),
      ]);
      if (!saved.length) return; // deleted in the meantime
      // The words are new evidence, so a result from before them is out of date.
      const [visit] = await sql.query<{ status: string }>("UPDATE visits SET version = version + 1 WHERE id = $1 RETURNING status", [job.visit_id]);
      if (visit?.status === "submitted" || visit?.status === "in_review") await enqueue(sql, "analyse", job.visit_id);
    });
  }

  /** Gradium writes down a worker's voice note. Gemini tells speakers apart and reads documents. */
  private async read(asset: AssetRow): Promise<{ transcript: Transcript; problem?: string }> {
    const bytes = new Uint8Array(await readFile(await this.storage.localFile(asset.storage_key)));
    const source = { bytes, mime: asset.mime };
    if (asset.kind === "conversation") return { transcript: await (this.opts.listen ?? transcribeConversation)(source, this.opts.models.stage2) };
    if (asset.kind === "document")
      try {
        return { transcript: await (this.opts.read ?? readDocument)(source, this.opts.models.stage2) };
      } catch (err) {
        // Like an unusable photo: trying again won't help, so it needs a better copy.
        if (err instanceof UnreadableError) return { transcript: { segments: [] }, problem: err.message };
        throw err;
      }
    if (!this.opts.transcribe && !gradiumConfigured()) throw new Error("GRADIUM_API_KEY is not set");
    return { transcript: toTranscript(await (this.opts.transcribe ?? transcribeWav)(bytes)) };
  }

  private async analyse(job: Job) {
    // One consistent snapshot: the version always matches the files and answers that are analysed.
    const { visit, assets, answers } = await this.db.tx(async (sql) => ({
      visit: (await sql.query<VisitRow>("SELECT * FROM visits WHERE id = $1 FOR UPDATE", [job.visit_id]))[0],
      assets: await sql.query<AssetRow>("SELECT * FROM assets WHERE visit_id = $1 ORDER BY label", [job.visit_id]),
      answers: await sql.query<AnswerRow>("SELECT item_id, value, seen FROM answers WHERE visit_id = $1", [job.visit_id]),
    }));
    if (!visit) return;
    const conversations = assets.filter((a) => a.kind !== "photo");
    const sources = conversations.flatMap((a): ConversationSource[] =>
      a.transcript?.segments.length ? [{ sourceId: a.label, name: a.name, transcript: a.transcript }] : [],
    );
    let lastProgress = 0;
    const result = await (this.opts.pipeline ?? runPipeline)({
      checklist: visit.checklist,
      photos: await Promise.all(
        assets.filter((a) => a.kind === "photo").map(async (a) => ({ photoId: a.label, path: await this.storage.localFile(a.storage_key) })),
      ),
      sources,
      inputsIncomplete: conversations.some((a) => !a.transcript),
      locks: new Map(answers.map((a) => [a.item_id, { value: a.value, seen: a.seen }])),
      models: this.opts.models,
      cacheDir: cacheDirOf(visit.id),
      concurrency: this.opts.photoConcurrency,
      onProgress: (progress) => {
        if (Date.now() - lastProgress < 700) return;
        lastProgress = Date.now();
        void this.db
          .query("UPDATE jobs SET progress = $3 WHERE id = $1 AND lease_token = $2", [job.id, job.lease_token, progress])
          .then(() => this.notify(job, "job.progress"))
          .catch((err: unknown) => console.error("[worker] progress:", err));
      },
    });

    // A file was deleted during the analysis, so its results must not stay in the cache.
    const left = await this.db.query<{ id: string }>("SELECT id FROM assets WHERE visit_id = $1", [visit.id]);
    if (assets.some((a) => !left.some((x) => x.id === a.id))) await clearCache(visit.id);

    const saved = await this.db.tx(async (sql) => {
      const [now] = await sql.query<{ version: number; status: string; owns: boolean }>(
        `SELECT v.version, v.status, EXISTS (SELECT 1 FROM jobs WHERE id = $2 AND lease_token = $3) AS owns FROM visits v WHERE v.id = $1 FOR UPDATE OF v`,
        [visit.id, job.id, job.lease_token],
      );
      if (!now?.owns) return false; // another worker took over
      if (now.version !== visit.version) {
        // Something changed during the analysis: never show a result that ignores it.
        await enqueue(sql, "analyse", visit.id);
        return false;
      }
      await sql.query(
        "UPDATE visits SET result = $2, result_version = $3, status = CASE WHEN status = 'submitted' THEN 'in_review' ELSE status END, updated_at = now() WHERE id = $1",
        [visit.id, json(result), visit.version],
      );
      await emit(sql, visit.org_id, visit.id, "System", "visit.analysed");
      return true;
    });
    if (!saved) return;
    const runId = randomUUID();
    void clickhouseInsert("agent_spans", spanRows(visit.id, runId, result));
    void clickhouseInsert("checklist_item_revisions", revisionRows(visit.id, runId, visit.result?.stage3.items ?? [], result.stage3.items));
  }
}
