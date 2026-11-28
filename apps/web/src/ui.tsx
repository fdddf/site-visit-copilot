import { useEffect, useRef, type ReactNode } from "react";
import type { Evidence, Flag, ItemStatus, Segment } from "@svc/core";
import { api } from "./api.ts";

const STATUS: Record<ItemStatus, { label: string; style: string }> = {
  conflict: { label: "Conflict", style: "bg-orange-100 text-orange-900" },
  needs_human: { label: "Check", style: "bg-amber-100 text-amber-900" },
  stage_error: { label: "Failed", style: "bg-red-100 text-red-900" },
  missing: { label: "Missing", style: "bg-slate-200 text-slate-800" },
  filled: { label: "Filled", style: "bg-emerald-100 text-emerald-900" },
  not_applicable: { label: "Hidden", style: "bg-slate-100 text-slate-600" },
};
const LEVEL: Record<Flag["level"], { label: string; style: string }> = {
  high: { label: "High", style: "bg-red-700 text-white" },
  medium: { label: "Medium", style: "bg-amber-100 text-amber-900" },
  low: { label: "Low", style: "bg-slate-200 text-slate-800" },
};
const Chip = ({ label, style }: { label: string; style: string }) => (
  <span className={`inline-block min-w-18 shrink-0 rounded px-2 py-0.5 text-center text-xs font-semibold ${style}`}>{label}</span>
);
export const StatusChip = ({ status }: { status: ItemStatus }) => <Chip {...STATUS[status]} />;
export const LevelChip = ({ level }: { level: Flag["level"] }) => <Chip {...LEVEL[level]} />;

/** Why an item has its status, in words a planner understands. */
export const RULES: Record<string, string> = {
  no_evidence: "Not visible in any photo and not discussed.",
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
  sources_combined: "Based on photos and conversation.",
  photo_only: "Based on photos only.",
  conversation_only: "Based on the conversation only.",
  verifier_rejected: "The double-check found that the evidence doesn't answer this exact question.",
  not_verified: "This answer could not be double-checked.",
  hidden_by_condition: "Hidden by a condition in the checklist.",
  human_lock: "Set by you. New analyses won't change it.",
};

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const sourceOf = (segmentId: string) => segmentId.slice(0, segmentId.lastIndexOf("_"));

export function PhotoThumb({ visitId, photoId, onOpen }: { visitId: string; photoId: string; onOpen: (photoId: string) => void }) {
  return (
    <button type="button" onClick={() => onOpen(photoId)} className="group text-left" aria-label={`Enlarge ${photoId}`}>
      <img
        src={api.photoUrl(visitId, photoId)} alt="" loading="lazy"
        className="h-24 w-32 rounded-md border border-line object-cover group-hover:border-brand"
      />
      <span className="mt-0.5 block text-xs text-muted">{photoId}</span>
    </button>
  );
}

function Quote({ evidence, segments }: { evidence: Extract<Evidence, { type: "transcript" }>; segments: Segment[] }) {
  const cited = new Set(evidence.segmentIds);
  const hits = segments.filter((s) => cited.has(s.segmentId));
  const context = segments.filter((s) => hits.some((h) => sourceOf(h.segmentId) === sourceOf(s.segmentId) && Math.abs(h.index - s.index) <= 1));
  return (
    <details className="rounded-md border border-line bg-white px-3 py-2 text-sm">
      <summary>
        “{evidence.quote}”{" "}
        <span className="text-xs text-muted">
          {evidence.speakerRole?.replace("_", " ") ?? "speaker unknown"}
          {evidence.timeSeconds !== undefined && `, ${clock(evidence.timeSeconds)}`}
        </span>
      </summary>
      <ol className="mt-2 space-y-1 border-t border-line pt-2">
        {context.map((s) => (
          <li key={s.segmentId} className={cited.has(s.segmentId) ? "rounded bg-brand-soft px-1" : "px-1 text-muted"}>
            <span className="text-xs tabular-nums">{clock(s.timeSeconds)} {s.speaker}:</span> {s.text}
          </li>
        ))}
      </ol>
    </details>
  );
}

export function EvidenceList(props: { visitId: string; evidence: Evidence[]; segments: Segment[]; onOpenPhoto: (photoId: string) => void }) {
  const photos = [...new Set(props.evidence.flatMap((e) => (e.type === "photo" ? [e.photoId] : [])))];
  const quotes = props.evidence.flatMap((e) => (e.type === "transcript" ? [e] : []));
  return (
    <div className="space-y-2">
      {photos.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {photos.map((id) => <PhotoThumb key={id} visitId={props.visitId} photoId={id} onOpen={props.onOpenPhoto} />)}
        </div>
      )}
      {quotes.map((q) => <Quote key={q.claimId} evidence={q} segments={props.segments} />)}
    </div>
  );
}

/** Native dialog: focus trap, Escape and backdrop come for free. */
export function Modal({ label, onClose, className = "", children }: { label: string; onClose: () => void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref} aria-label={label} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}
      className={`max-h-[92dvh] max-w-[94vw] overflow-auto rounded-lg bg-white ${className}`}
    >
      {children}
    </dialog>
  );
}
