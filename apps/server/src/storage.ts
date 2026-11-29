import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

/** Where photos and recordings live. The interface is small, so a cloud bucket can replace the local folder. */
export interface Storage {
  put(key: string, bytes: Uint8Array<ArrayBuffer>): Promise<void>;
  get(key: string): Promise<Uint8Array<ArrayBuffer>>;
  remove(key: string): Promise<void>;
  /** The pipeline reads photos from disk, so this returns a path to a local copy. */
  localFile(key: string): Promise<string>;
}

const assertKey = (key: string) => {
  if (!/^[\w-]+(\/[\w-]+)*\.\w+$/.test(key)) throw new Error("Invalid storage key");
};

export class LocalStorage implements Storage {
  private root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }
  private path(key: string): string {
    assertKey(key);
    return join(this.root, key);
  }
  async localFile(key: string) {
    return this.path(key);
  }
  async put(key: string, bytes: Uint8Array<ArrayBuffer>) {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    // Write, then rename: a crash can't leave half a photo behind under the final name.
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, bytes, { mode: 0o600 });
    await rename(tmp, path);
  }
  async get(key: string) {
    return new Uint8Array(await readFile(this.path(key)));
  }
  async remove(key: string) {
    await rm(this.path(key), { force: true });
  }
}

/** Google Cloud Storage over its JSON API, signed in as the Cloud Run service account: no key file to leak. */
export class CloudStorage implements Storage {
  private token?: { value: string; expires: number };
  private cache: LocalStorage;
  constructor(private bucket: string, cacheDir: string) {
    this.cache = new LocalStorage(cacheDir);
  }
  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    if (!this.token || this.token.expires < Date.now()) {
      const res = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", {
        headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`No Google Cloud credentials (${res.status})`);
      const t = (await res.json()) as { access_token: string; expires_in: number };
      this.token = { value: t.access_token, expires: Date.now() + (t.expires_in - 60) * 1000 };
    }
    return fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${this.token.value}` }, signal: AbortSignal.timeout(60_000) });
  }
  private objectUrl(key: string) {
    assertKey(key);
    return `https://storage.googleapis.com/storage/v1/b/${this.bucket}/o/${encodeURIComponent(key)}`;
  }
  async put(key: string, bytes: Uint8Array<ArrayBuffer>) {
    assertKey(key);
    const res = await this.request(
      `https://storage.googleapis.com/upload/storage/v1/b/${this.bucket}/o?uploadType=media&name=${encodeURIComponent(key)}`,
      { method: "POST", body: bytes, headers: { "Content-Type": "application/octet-stream" } },
    );
    if (!res.ok) throw new Error(`Cloud Storage upload failed (${res.status})`);
  }
  async get(key: string) {
    const res = await this.request(`${this.objectUrl(key)}?alt=media`);
    if (!res.ok) throw new Error(`Cloud Storage download failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
  async remove(key: string) {
    const res = await this.request(this.objectUrl(key), { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`Cloud Storage delete failed (${res.status})`);
    await this.cache.remove(key);
  }
  /** Keys are never reused for different content, so a downloaded copy can't be out of date. */
  async localFile(key: string) {
    const path = await this.cache.localFile(key);
    if (!existsSync(path)) await this.cache.put(key, await this.get(key));
    return path;
  }
}
