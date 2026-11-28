import { useState, type FormEvent } from "react";
import { api } from "./api.ts";
import { photosForm } from "./media.ts";
import { Modal } from "./ui.tsx";

export function NewVisit({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = new FormData(e.currentTarget);
    const photos = input.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
    input.delete("photos");
    setBusy(true);
    setError("");
    try {
      onCreated((await api.create(await photosForm(photos, input))).id);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal label="New visit" onClose={onClose} className="w-lg">
      <form onSubmit={(e) => void submit(e)} className="space-y-4 p-6">
        <h2 className="text-lg font-semibold">New visit</h2>
        <label className="block space-y-1 text-sm"><span className="font-medium">Name</span><input name="title" maxLength={120} className="field" /></label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Photos, in any order</span>
          <input name="photos" type="file" accept="image/*" multiple className="field" />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Meeting transcript (JSON)</span>
          <input name="transcript" type="file" accept="application/json,.json" className="field" />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Checklist (JSON)</span>
          <input name="checklist" type="file" accept="application/json,.json" className="field" />
          <span className="block text-xs text-muted">Leave empty to use the example checklist.</span>
        </label>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Uploading…" : "Analyse visit"}</button>
        </div>
      </form>
    </Modal>
  );
}
