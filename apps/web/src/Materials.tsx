import { useState, type DragEvent } from "react";
import { FileText, Mic, Paperclip, Trash2, Users } from "lucide-react";
import { api, type Asset, type Visit } from "./api.ts";
import { preparePhoto } from "./media.ts";
import { Modal } from "./ui.tsx";

const isAudio = (f: File) => f.type.startsWith("audio/") || /\.(m4a|mp3|wav|ogg|flac|webm)$/i.test(f.name);
const KIND: Record<Exclude<Asset["kind"], "photo">, { icon: typeof Mic; name: string }> = {
  conversation: { icon: Users, name: "Conversation" }, voice: { icon: Mic, name: "Voice note" },
  document: { icon: FileText, name: "Document" }, transcript: { icon: FileText, name: "Transcript" },
};

function describe(a: Asset, reading: boolean): string {
  if (a.check?.verdict === "retake") return a.check.message;
  if (!a.read) return reading ? "Being read…" : "Not read yet";
  if (a.kind === "conversation") return a.speakers === 0 ? "No speech found" : `${a.speakers} ${a.speakers === 1 ? "speaker" : "speakers"} recognised`;
  return a.transcript ?? (a.fromCustomer ? "Written by the customer" : "Imported");
}

/** One place for everything people already have. The server works out what each file is. */
export function Materials({ visit, onChange, onClose }: { visit: Visit; onChange: (v: Visit) => void; onClose: () => void }) {
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [recordings, setRecordings] = useState<File[]>([]);
  const files = visit.assets.filter((a): a is Asset & { kind: Exclude<Asset["kind"], "photo"> } => a.kind !== "photo");
  const photos = visit.assets.length - files.length;

  async function add(list: File[], consentAt?: string): Promise<boolean> {
    setError("");
    const failed: string[] = [];
    for (const [i, file] of list.entries()) {
      setProgress(`Adding ${i + 1} of ${list.length}`);
      try {
        // HEIC and large photos become JPEG here, which also removes their location data.
        await api.addMaterial(visit.id, file.type.startsWith("image/") || /\.hei[cf]$/i.test(file.name) ? await preparePhoto(file) : file, consentAt);
      } catch (e) {
        failed.push(`${file.name}: ${(e as Error).message}`);
      }
    }
    setProgress("");
    if (failed.length) setError(failed.join(" "));
    await api.visit(visit.id).then(onChange, (e: Error) => setError(e.message));
    return !failed.length;
  }
  function choose(list: File[]) {
    const audio = list.filter(isAudio);
    if (audio.length) setRecordings(audio);
    const other = list.filter((f) => !isAudio(f));
    if (other.length) void add(other);
  }
  const drop = (e: DragEvent) => {
    e.preventDefault();
    if (!progress) choose([...e.dataTransfer.files]);
  };

  return (
    <Modal title="Materials" onClose={onClose}>
      <div className="space-y-6">
        <label onDragOver={(e) => e.preventDefault()} onDrop={drop}
          className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-line p-6 text-center hover:border-brand focus-within:border-brand">
          <Paperclip size={24} className="text-brand" aria-hidden />
          <strong>{progress || "Drop files here or choose them"}</strong>
          <span className="text-sm text-muted">Photos, bills, quotes, PDFs, text files or recordings. Each file is recognised automatically.</span>
          <input type="file" multiple disabled={Boolean(progress)} className="sr-only" accept="image/*,audio/*,.m4a,.heic,.pdf,.txt,.md,.json"
            onChange={(e) => { choose([...(e.target.files ?? [])]); e.target.value = ""; }} />
        </label>
        {recordings.length > 0 && (
          <div role="alertdialog" aria-label="Agreement to the recording" className="space-y-3 rounded-xl bg-warn-soft p-4 text-sm">
            <p className="font-semibold">Did everyone who can be heard agree to being recorded?</p>
            <p>In Germany, recording a private conversation without agreement can be a criminal offence. Your confirmation is saved with your name and the time.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary" onClick={() => { const list = recordings; setRecordings([]); void add(list, new Date().toISOString()); }}>Everyone agreed</button>
              <button type="button" className="btn" onClick={() => setRecordings([])}>Don't add it</button>
            </div>
          </div>
        )}
        <form className="space-y-2" onSubmit={(e) => {
          e.preventDefault();
          void add([new File([text], "Pasted text.txt", { type: "text/plain" })]).then((ok) => ok && setText(""));
        }}>
          <label className="block space-y-1.5 text-sm font-medium"><span className="block">Or paste an email or message</span>
            <textarea rows={3} maxLength={50_000} className="field" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          {text.trim() && <button type="submit" className="btn" disabled={Boolean(progress)}>Add text</button>}
        </form>
        {error && <p role="alert" className="text-sm text-risk">{error}</p>}
        {(files.length > 0 || photos > 0) && (
          <section className="space-y-2">
            <h3 className="flex justify-between text-sm font-semibold">Already added <span className="font-normal text-muted">{photos} {photos === 1 ? "photo" : "photos"}</span></h3>
            <ul className="divide-y divide-line">
              {files.map((a) => {
                const kind = KIND[a.kind];
                return (
                  <li key={a.id} className="flex items-start gap-3 py-3">
                    <kind.icon size={18} className="mt-0.5 shrink-0 text-muted" aria-hidden />
                    <div className="min-w-0 flex-1 text-sm">
                      {a.kind === "transcript" ? <p className="font-medium">{a.name}</p>
                        : <a className="font-medium hover:underline" href={api.assetUrl(visit.id, a.id)} target="_blank" rel="noreferrer">{a.kind === "voice" ? kind.name : a.name}</a>}
                      <p className={`line-clamp-2 ${a.check?.verdict === "retake" ? "text-warn" : "text-muted"}`}>{describe(a, visit.analysis.reading)}</p>
                      {a.consent && <p className="text-muted">Agreement confirmed by {a.consent.confirmedBy}, {new Date(a.consent.confirmedAt).toLocaleString()}</p>}
                    </div>
                    {a.kind !== "transcript" && (
                      <button type="button" className="rounded-lg p-2 text-muted hover:text-risk" aria-label={`Delete ${a.name}`} onClick={() => {
                        if (!window.confirm("Delete this file for good? The results that quote it are deleted too, and the visit is analysed again.")) return;
                        api.deleteAsset(visit.id, a.id).then(onChange, (e: Error) => setError(e.message));
                      }}><Trash2 size={18} aria-hidden /></button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </Modal>
  );
}
