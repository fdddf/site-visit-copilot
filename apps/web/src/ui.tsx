import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AlertTriangle, Check, CircleDashed, CircleHelp, GitCompareArrows, LockKeyhole, X, type LucideIcon } from "lucide-react";
import type { Evidence, Flag, ItemStatus, Segment } from "@svc/core";
import { api, type Status } from "./api.ts";

export const VISIT_STATUS: Record<Status, string> = {
  scheduled: "Planned", in_progress: "On site", submitted: "Checking", in_review: "Ready to review", needs_field: "Back on site", approved: "Approved",
};

type Look = { label: string; icon: LucideIcon; style: string };
const STATUS: Record<ItemStatus, Look> = {
  conflict: { label: "Conflict", icon: GitCompareArrows, style: "text-warn" },
  needs_human: { label: "Check", icon: CircleHelp, style: "text-warn" },
  stage_error: { label: "Failed", icon: AlertTriangle, style: "text-risk" },
  missing: { label: "Missing", icon: CircleDashed, style: "text-muted" },
  filled: { label: "Filled", icon: Check, style: "text-brand" },
  not_applicable: { label: "Hidden", icon: X, style: "text-muted" },
};
export function StatusMark({ status, locked = false, showLabel = false }: { status: ItemStatus; locked?: boolean; showLabel?: boolean }) {
  const look = locked ? { label: "Set by you", icon: LockKeyhole, style: "text-brand" } : STATUS[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-sm font-medium ${look.style}`}>
      <look.icon size={18} aria-hidden />
      <span className={showLabel ? "" : "sr-only"}>{look.label}</span>
    </span>
  );
}
export const LEVEL: Record<Flag["level"], { label: string; style: string }> = {
  high: { label: "High risk", style: "border-risk text-risk" },
  medium: { label: "Medium", style: "border-warn text-warn" },
  low: { label: "Low", style: "border-line text-muted" },
};

/** Why an item has its status, in words a planner understands. */
export const RULES: Record<string, string> = {
  no_evidence: "Nothing in the photos, conversations or documents answers this.",
  no_model_answer: "The analysis skipped this question. Run it again.",
  upstream_error: "Some photos or conversations could not be analysed.",
  unusable_photo: "Only an unusable photo shows this.",
  no_valid_evidence: "An answer was suggested without valid evidence, so it was left empty.",
  ambiguous_choice: "The evidence points to more than one option.",
  intent_prefers_conversation: "Sources differ. For wishes and plans, the conversation counts.",
  on_site_observation_beats_photo: "Sources differ. What the consultant checked on site counts more than a photo.",
  clear_photo_beats_speech: "Sources differ. A clear photo counts more than what was said.",
  unclear_photo_vs_speech: "Sources differ and the photo isn't clear enough to decide.",
  low_confidence: "The evidence is too weak to fill this in.",
  speakers_disagree: "Statements in the conversation disagree.",
  customer_not_confirmed: "Suggested by someone else. The customer hasn't clearly agreed.",
  customer_declined: "The customer turned this down.",
  sources_combined: "Based on photos together with conversations or documents.",
  photo_only: "Based on photos only.",
  conversation_only: "Based on conversations or documents only.",
  verifier_rejected: "The double-check found that the evidence doesn't answer this exact question.",
  not_verified: "This answer could not be double-checked.",
  hidden_by_condition: "Hidden by a condition in the checklist.",
  human_lock: "You set this answer. New analyses won't change it.",
};

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const sourceOf = (segmentId: string) => segmentId.slice(0, segmentId.lastIndexOf("_"));

/** The original is one click away: hear the sentence, or open the document it was copied from. */
function Original({ visitId, label, start }: { visitId: string; label: string; start: number }) {
  const audio = useRef<HTMLAudioElement>(null);
  const url = api.assetUrl(visitId, label);
  if (label.startsWith("doc")) return <a className="inline-block min-h-8 font-medium text-brand underline" href={url} target="_blank" rel="noreferrer">Open the original</a>;
  if (!/^(talk|note)\d/.test(label)) return null;
  return (
    <audio ref={audio} controls preload="metadata" src={url} aria-label="Recording" className="h-9 w-full max-w-sm"
      onLoadedMetadata={() => audio.current && (audio.current.currentTime = Math.max(0, start - 1))} />
  );
}

export function Quote({ evidence, segments, visitId }: { evidence: Extract<Evidence, { type: "transcript" }>; segments: Segment[]; visitId: string }) {
  const [open, setOpen] = useState(false);
  const label = evidence.claimId.slice(0, evidence.claimId.lastIndexOf("_"));
  const isDocument = label.startsWith("doc");
  const cited = new Set(evidence.segmentIds);
  const hits = segments.filter((s) => cited.has(s.segmentId));
  const context = segments.filter((s) => hits.some((h) => sourceOf(h.segmentId) === sourceOf(s.segmentId) && Math.abs(h.index - s.index) <= 1));
  return (
    <details className="text-sm" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        “{evidence.quote}”{" "}
        <span className="text-muted">
          {evidence.speakerRole?.replace("_", " ") ?? "unknown speaker"}
          {evidence.timeSeconds !== undefined && !isDocument && `, ${clock(evidence.timeSeconds)}`}
        </span>
      </summary>
      <div className="mt-2 space-y-2 rounded-lg bg-canvas p-3">
      <ol className="space-y-1">
        {context.map((s) => (
          <li key={s.segmentId} className={cited.has(s.segmentId) ? "font-medium" : "text-muted"}>
            {!isDocument && <><span className="tabular-nums">{clock(s.timeSeconds)}</span> {s.speaker}: </>}{s.text}
          </li>
        ))}
      </ol>
      {open && <Original visitId={visitId} label={label} start={evidence.timeSeconds ?? 0} />}
      </div>
    </details>
  );
}

/** Native dialog: focus trap, Escape and backdrop come for free. */
export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose} className={`max-h-[94dvh] w-full overflow-auto rounded-2xl bg-white ${wide ? "max-w-6xl" : "max-w-xl"}`}>
      <header className="sticky top-0 z-10 flex items-center justify-between gap-4 bg-white px-6 pt-5 pb-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button type="button" onClick={() => ref.current?.close()} aria-label="Close" className="rounded-lg p-2 hover:bg-canvas"><X size={20} aria-hidden /></button>
      </header>
      <div className="px-6 pb-6">{children}</div>
    </dialog>
  );
}

/** A form that shows its own progress and error. */
export function ActionForm({ onSubmit, submit, children, className = "space-y-4" }: {
  onSubmit: (form: FormData) => Promise<void>; submit: string; children: ReactNode; className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function handle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      await onSubmit(form);
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  }
  return (
    <form onSubmit={(e) => void handle(e)} className={className}>
      {children}
      {error && <p role="alert" className="text-sm text-risk">{error}</p>}
      <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Please wait…" : submit}</button>
    </form>
  );
}
export const Labelled = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block space-y-1.5 text-sm font-medium"><span className="block">{label}</span>{children}</label>
);

/** For secrets that are shown once. */
export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1.5 text-sm">
      <p className="font-medium">{label}</p>
      <div className="flex gap-2">
        <input readOnly aria-label={label} value={value} className="field font-mono" onFocus={(e) => e.target.select()} />
        <button type="button" className="btn" onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => undefined)}>{copied ? "Copied" : "Copy"}</button>
      </div>
    </div>
  );
}
export const CodeInput = ({ label = "Code" }: { label?: string }) => (
  <Labelled label={label}><input name="code" required autoFocus autoComplete="one-time-code" maxLength={20} className="field text-lg tracking-widest tabular-nums" /></Labelled>
);
