import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Checklist, ConversationSource, HumanLock, PhotoInput, PipelineResult } from "@svc/core";

/** Everything about one visit. Inputs and human decisions are the source of truth; `result` can always be recomputed. */
export type Visit = {
  id: string;
  title: string;
  /** Set for the built-in demo visits, so they can be reset to their fixture. */
  fixtureId?: string;
  checklist: Checklist;
  photos: Array<PhotoInput & { name: string; addedLater?: boolean }>;
  sources: Array<ConversationSource & { kind: "transcript" | "voice_note" }>;
  locks: Record<string, HumanLock>;
  result?: PipelineResult;
};

/** Visits live in SQLite on this machine only, because they contain personal data. */
export class VisitStore {
  private db: DatabaseSync;
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS visits (id TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL) STRICT");
  }
  get(id: string): Visit | undefined {
    const row = this.db.prepare("SELECT data FROM visits WHERE id = ?").get(id);
    return row ? (JSON.parse(String(row.data)) as Visit) : undefined;
  }
  list(): Visit[] {
    return this.db.prepare("SELECT data FROM visits ORDER BY created, id").all().map((r) => JSON.parse(String(r.data)) as Visit);
  }
  save(v: Visit) {
    this.db
      .prepare("INSERT INTO visits (id, created, data) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data")
      .run(v.id, Date.now(), JSON.stringify(v));
  }
  /** Read-modify-write without an await in between, so edits and finishing runs can't overwrite each other. */
  update(id: string, change: (v: Visit) => void): Visit {
    const v = this.get(id);
    if (!v) throw new Error(`Unknown visit: ${id}`);
    change(v);
    this.save(v);
    return v;
  }
}
