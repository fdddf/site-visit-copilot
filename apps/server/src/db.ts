import { mkdirSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

export type Row = Record<string, unknown>;
export interface Sql {
  query<T = Row>(text: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Sql {
  /** Runs fn in one transaction: everything is saved, or nothing. */
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// Both drivers must return the same types: bigint ids as numbers, timestamps as ISO strings.
const INT8 = 20;
const TIMESTAMPTZ = 1184;
const toIso = (v: string) => new Date(v).toISOString();

function postgres(connectionString: string): Db {
  const types = new pg.TypeOverrides();
  types.setTypeParser(INT8, Number);
  types.setTypeParser(TIMESTAMPTZ, toIso);
  const pool = new pg.Pool({ connectionString, types, max: 10 });
  pool.on("error", (err) => console.error("[db] idle connection failed:", err.message));
  return {
    query: async <T>(text: string, params?: unknown[]) => (await pool.query(text, params)).rows as T[],
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({ query: async <T>(text: string, params?: unknown[]) => (await client.query(text, params)).rows as T[] });
        await client.query("COMMIT");
        return out;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** Postgres compiled into this process: the same SQL with nothing to install. One process only. */
async function embedded(dataDir?: string): Promise<Db> {
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const lite = await PGlite.create({ dataDir, parsers: { [INT8]: Number, [TIMESTAMPTZ]: toIso } });
  return {
    query: async <T>(text: string, params?: unknown[]) => (await lite.query<T>(text, params)).rows,
    tx: (fn) => lite.transaction((t) => fn({ query: async <T>(text: string, params?: unknown[]) => (await t.query<T>(text, params)).rows })),
    close: () => lite.close(),
  };
}

export async function openDb(opts: { url?: string; dataDir?: string }): Promise<Db> {
  const db = opts.url ? postgres(opts.url) : await embedded(opts.dataDir);
  await migrate(db);
  return db;
}

async function migrate(db: Db) {
  const dir = resolve(import.meta.dirname, "../migrations");
  await db.query("CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  for (const name of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    const file = await readFile(resolve(dir, name), "utf8");
    await db.tx(async (sql) => {
      await sql.query("SELECT pg_advisory_xact_lock(7243001)"); // two servers starting together
      if ((await sql.query("SELECT 1 FROM migrations WHERE name = $1", [name])).length) return;
      // Drivers run one statement per call. Our migrations have no semicolons inside statements or strings.
      const statements = file.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
      for (const s of statements) await sql.query(s);
      await sql.query("INSERT INTO migrations (name) VALUES ($1)", [name]);
    });
  }
}

/** For jsonb parameters. Serialised here because pg would turn a JS array into a Postgres array. */
export const json = (value: unknown) => (value === null || value === undefined ? null : JSON.stringify(value));
