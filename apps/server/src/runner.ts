import { randomUUID } from "node:crypto";
import { clickhouseInsert, revisionRows, runPipeline, spanRows, type StageModels } from "@svc/core";
import type { VisitStore } from "./store.js";

export type RunState = { running: boolean; progress: string; error?: string };

/** One run per visit at a time. A change during a run triggers exactly one more run afterwards. */
export class Runner {
  private states = new Map<string, RunState>();
  private again = new Set<string>();
  constructor(
    private store: VisitStore,
    private opts: { models: () => StageModels; concurrency: number; pipeline?: typeof runPipeline },
  ) {}

  state(id: string): RunState {
    return this.states.get(id) ?? { running: false, progress: "" };
  }

  start(id: string): void {
    if (this.state(id).running) {
      this.again.add(id);
      return;
    }
    this.states.set(id, { running: true, progress: "Starting" });
    void this.loop(id);
  }

  private async loop(id: string) {
    let error: string | undefined;
    do {
      this.again.delete(id);
      error = undefined;
      try {
        await this.once(id);
      } catch (err) {
        console.error(`[run ${id}]`, err);
        error = err instanceof Error ? err.message : String(err);
      }
    } while (this.again.has(id));
    this.states.set(id, { running: false, progress: "", error });
  }

  private async once(id: string) {
    const visit = this.store.get(id);
    if (!visit) throw new Error("Visit not found");
    const runId = randomUUID();
    const result = await (this.opts.pipeline ?? runPipeline)({
      checklist: visit.checklist,
      photos: visit.photos,
      sources: visit.sources,
      locks: new Map(Object.entries(visit.locks)),
      models: this.opts.models(),
      concurrency: this.opts.concurrency,
      onProgress: (progress) => this.states.set(id, { running: true, progress }),
    });
    // Inputs changed while this ran: the result is outdated, so don't show it. The loop runs again.
    if (this.again.has(id)) return;
    this.store.update(id, (v) => {
      v.result = result;
    });
    void clickhouseInsert("agent_spans", spanRows(id, runId, result));
    void clickhouseInsert("checklist_item_revisions", revisionRows(id, runId, visit.result?.stage3.items ?? [], result.stage3.items));
  }
}
