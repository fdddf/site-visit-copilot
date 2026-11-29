import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, Camera, AudioLines, Check, ChevronDown, ChevronUp, CircleDashed, Download, Ellipsis, MessageSquareText, Paperclip, Plus, RefreshCw, Send } from "lucide-react";
import type { AnswerItem, AnswerValue, Checklist, Evidence, Flag, ItemResult, ItemStatus, SlotResult } from "@svc/core";
import { api, ApiError, type Draft, type Me, type Rule, type Status, type Step, type Team, type Visit } from "./api.ts";
import { AskDialog, CustomerLink } from "./AskDialog.tsx";
import { Materials } from "./Materials.tsx";
import { isRecording, Recordings } from "./Recordings.tsx";
import { ActionForm, Labelled, LEVEL, Modal, Quote, RULES, StatusMark, VISIT_STATUS } from "./ui.tsx";

type Slot = { partId: string; title: string; help: string; required: boolean };
type Entry = { kind: "question"; id: string; item: AnswerItem } | { kind: "photo"; id: string; slot: Slot };
type Section = { key: string; number: string; block: string; name: string; entries: Entry[] };
export type Request = { kind: Step["kind"]; targetId: string; title: string; instructions: string };

/** The checklist in its own order. The helpers in @svc/core need Node, so the browser has its own. */
function readChecklist(checklist: Checklist): Section[] {
  return checklist.blocks.flatMap((block, b) =>
    block.segments.map((segment, s): Section => ({
      key: `${b}.${s}`, number: `${b + 1}.${s + 1}`, block: block.name, name: segment.name,
      entries: segment.items.flatMap((item): Entry[] => {
        if (item.type === "Image")
          return item.parts.map((p) => ({ kind: "photo", id: p.id, slot: { partId: p.id, title: p.title || item.title, help: p.description || item.description, required: p.required } }));
        if (item.type !== "Radio" && item.type !== "Checkbox" && item.type !== "Freetext") return [];
        return [{ kind: "question", id: item.id, item: {
          itemId: item.id, type: item.type, blockName: block.name, segmentName: segment.name, title: item.title, description: item.description,
          options: item.type === "Freetext" ? [] : item.parts.map((p) => ({ partId: p.id, text: p.text })),
        } }];
      }),
    })),
  );
}
const format = (item: AnswerItem, v: AnswerValue | null) => (v ? v.text || item.options.filter((o) => v.partIds.includes(o.partId)).map((o) => o.text).join(", ") : "");
const photosOf = (evidence: Evidence[]) => [...new Set(evidence.flatMap((e) => (e.type === "photo" ? [e.photoId] : [])))];
const PATH: Array<{ label: string; statuses: Status[] }> = [
  { label: "Planned", statuses: ["scheduled"] }, { label: "On site", statuses: ["in_progress", "needs_field"] },
  { label: "Checking", statuses: ["submitted"] }, { label: "Review", statuses: ["in_review"] }, { label: "Approved", statuses: ["approved"] },
];
const RULE_TYPES = new Set(["asbestos_suspected", "old_meter_cabinet", "screw_in_fuses", "no_free_meter_space", "main_fuse_hidden", "tight_outdoor_space"]);
/** Fixed texts, not model output: what a risk means for the project and what to do about it. */
const ADVICE: Record<string, { why: string; next: string }> = {
  asbestos_suspected: { why: "Asbestos can stop the roof work and needs specialists.", next: "Don't plan work on this roof until a specialist has checked it." },
  old_meter_cabinet: { why: "An old cabinet often has to be replaced before PV or a heat pump can be connected.", next: "Have an electrician check it and include a replacement in the offer." },
  screw_in_fuses: { why: "Screw-in fuses usually mean an outdated electrical installation.", next: "Have an electrician check it before the offer." },
  no_free_meter_space: { why: "New meters or grid equipment may not fit.", next: "Ask the electrician whether the cabinet can be extended." },
  main_fuse_hidden: { why: "Without the main fuse rating, it's unclear whether the connection is strong enough.", next: "Get the rating from the grid operator or an electrician." },
  existing_system: { why: "Existing systems change the electrical plan and the grid registration.", next: "Confirm whether it stays, and add it to the plan." },
  roof_damage: { why: "Damage should be repaired before modules are installed.", next: "Ask for a roofer's assessment." },
  shading: { why: "Shade reduces the yield.", next: "Include it in the yield simulation." },
  tight_outdoor_space: { why: "Noise and distance rules can rule out this spot.", next: "Check the distance and the noise limits." },
  difficult_indoor_access: { why: "The indoor unit may not fit through.", next: "Compare the measurements with the unit's size." },
};
/** One photo often shows several risks. They are read together, so the same picture isn't repeated. */
function groupRisks(flags: Flag[]): Array<{ key: string; level: Flag["level"]; flags: Flag[]; evidence: Evidence[] }> {
  const groups = new Map<string, Flag[]>();
  flags.forEach((f, i) => {
    const key = photosOf(f.evidence)[0] ?? `flag-${i}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  });
  // Flags arrive sorted by level, so a group's first flag is its most serious one.
  return [...groups].map(([key, list]) => ({ key, flags: list, level: list[0]!.level, evidence: list.flatMap((f) => f.evidence) }));
}
const ACTIVITY: Record<string, string> = {
  "visit.created": "planned the visit", "visit.assigned": "changed the field worker", "visit.details_changed": "changed the details", "asset.added": "added a file", "visit.check_requested": "started a check",
  "visit.submitted": "submitted the visit", "visit.analysed": "finished the analysis", "visit.sent_back": "sent the visit back", "task.skipped": "couldn't do a task",
  "asset.deleted": "deleted a file", "customer.asked": "asked the customer", "customer.link_renewed": "created a new customer link", "customer.cancelled": "cancelled the customer request",
  "customer.answered": "sent their answers", "draft.created": "drafted a follow-up", "draft.dismissed": "dismissed a draft",
  "answer.set": "set an answer", "answer.unlocked": "removed their answer", "visit.approved": "approved the visit", "visit.reopened": "reopened the visit",
};

function StatusPath({ status }: { status: Status }) {
  const now = PATH.findIndex((p) => p.statuses.includes(status));
  return (
    <ol className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm" aria-label="Visit status">
      {PATH.map((p, i) => (
        <li key={p.label} aria-current={i === now ? "step" : undefined} className={`flex items-center gap-2 ${i === now ? "font-semibold text-brand" : i < now ? "text-ink" : "text-muted"}`}>
          <span className={`size-2.5 rounded-full ${i <= now ? "bg-brand" : "border border-muted"}`} aria-hidden />
          {i === now && status === "needs_field" ? VISIT_STATUS.needs_field : p.label}
        </li>
      ))}
    </ol>
  );
}

/** The evidence is the main thing on screen: one large photo, with the others next to it. */
function PhotoViewer({ visit, photos, compact = false }: { visit: Visit; photos: string[]; compact?: boolean }) {
  const [chosen, setChosen] = useState("");
  const [zoomed, setZoomed] = useState(false);
  const current = photos.includes(chosen) ? chosen : photos[0];
  if (!current) return null;
  const output = visit.result?.stage1.find((p) => p.photoId === current)?.output;
  return (
    <div className="space-y-2">
      <button type="button" onClick={() => setZoomed(true)} aria-label="Enlarge photo" className="block w-full cursor-zoom-in overflow-hidden rounded-xl bg-side">
        <img src={api.assetUrl(visit.id, current)} alt={output?.caption ?? "Photo from the visit"} className={`w-full object-contain ${compact ? "h-52" : "h-72 2xl:h-96"}`} />
      </button>
      {photos.length > 1 && (
        <div className="flex gap-2 overflow-x-auto p-0.5">
          {photos.map((p) => (
            <button key={p} type="button" onClick={() => setChosen(p)} aria-label={`Show ${p}`} aria-pressed={p === current} className="shrink-0 rounded-lg border-2 border-transparent aria-pressed:border-brand">
              <img src={api.assetUrl(visit.id, p)} alt="" loading="lazy" className="h-14 w-18 rounded-md object-cover" />
            </button>
          ))}
        </div>
      )}
      {output && <p className="text-sm text-muted">{output.caption}</p>}
      {output && !output.quality.usable && <p className="text-sm text-warn">This photo can't be used: {output.quality.note}</p>}
      {zoomed && (
        <Modal title={output?.caption ?? current} onClose={() => setZoomed(false)} wide>
          <img src={api.assetUrl(visit.id, current)} alt={output?.caption ?? current} className="mx-auto max-h-[78dvh]" />
        </Modal>
      )}
    </div>
  );
}

function EvidencePanel({ visit, evidence }: { visit: Visit; evidence: Evidence[] }) {
  const quotes = [...new Map(evidence.flatMap((e) => (e.type === "transcript" ? [[e.claimId, e] as const] : []))).values()];
  return (
    <div className="space-y-3">
      <PhotoViewer visit={visit} photos={photosOf(evidence)} />
      {quotes.map((q) => <Quote key={q.claimId} visitId={visit.id} evidence={q} segments={visit.result?.segments ?? []} />)}
    </div>
  );
}

/** Remounted when the question or its saved answer changes, so the form always starts from the current value. */
function AnswerForm({ item, result, onSave, onUnlock }: {
  item: AnswerItem; result: ItemResult; onSave: (v: AnswerValue | null) => Promise<void>; onUnlock: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<AnswerValue>(result.value ?? { partIds: [], text: "" });
  const [error, setError] = useState("");
  const run = (fn: () => Promise<void>) => {
    setError("");
    fn().catch((e: Error) => setError(e.message));
  };
  const isOpen = result.status === "conflict" || result.status === "needs_human" || Boolean(result.revalidationAlert);
  return (
    <div className="space-y-4">
      {isOpen && result.candidates.map((c) => (
        <div key={c.source} className="flex items-center justify-between gap-3 rounded-lg bg-canvas px-3 py-2.5">
          <p className="text-sm"><span className="text-muted">{c.source === "photo" ? "Photos say" : c.source === "proposal" ? "Proposed, not confirmed by the customer" : "Conversation says"}</span><br /><strong>{format(item, c)}</strong></p>
          {(item.type !== "Radio" || c.partIds.length === 1) && (
            <button type="button" className="btn" onClick={() => run(() => onSave({ partIds: c.partIds, text: c.text }))}>Use this</button>
          )}
        </div>
      ))}
      <fieldset>
        <legend className="mb-2 text-sm font-semibold">Answer</legend>
        {item.type === "Freetext" ? (
          <textarea aria-label={item.title} rows={4} maxLength={5000} className="field" value={draft.text} onChange={(e) => setDraft({ partIds: [], text: e.target.value })} />
        ) : item.options.map((o) => (
          <label key={o.partId} className="flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm hover:bg-canvas">
            <input
              type={item.type === "Radio" ? "radio" : "checkbox"} name={item.itemId} className="size-4 accent-brand" checked={draft.partIds.includes(o.partId)}
              onChange={(e) => setDraft({ text: "", partIds: item.type === "Radio" ? [o.partId] : e.target.checked ? [...draft.partIds, o.partId] : draft.partIds.filter((p) => p !== o.partId) })}
            />
            {o.text}
          </label>
        ))}
      </fieldset>
      {error && <p role="alert" className="text-sm text-risk">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" onClick={() => run(() => onSave(draft.text.trim() || draft.partIds.length ? { ...draft, text: draft.text.trim() } : null))}>Save answer</button>
        {result.lockedByHuman && <button type="button" className="btn" onClick={() => run(onUnlock)}>Use the AI result again</button>}
      </div>
    </div>
  );
}

function RuleLookup({ type }: { type: string }) {
  const [rules, setRules] = useState<Rule[]>();
  const [state, setState] = useState("");
  if (!rules)
    return (
      <p className="text-sm">
        <button type="button" className="min-h-8 font-medium text-brand hover:underline" onClick={() => {
          setState("Searching…");
          api.rules(type).then(setRules, (e: Error) => setState(e.message));
        }}>Find the rules for this</button> <span role="status" className="text-muted">{state}</span>
      </p>
    );
  return (
    <div className="text-sm">
      <ul className="space-y-1">{rules.map((r) => <li key={r.url}><a className="text-brand underline" href={r.url} target="_blank" rel="noreferrer">{r.title}</a></li>)}</ul>
      <p className="mt-1 text-muted">{rules.length ? "Web search results. Check them before relying on them." : "Nothing found."}</p>
    </div>
  );
}

function Risks({ visit, flags, canLookUp }: { visit: Visit; flags: Flag[]; canLookUp: boolean }) {
  return (
    <ul className="max-w-6xl space-y-8">
      {groupRisks(flags).map((g) => (
        <li key={g.key} className="grid items-start gap-6 border-b border-line pb-8 last:border-0 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
          <PhotoViewer visit={visit} photos={photosOf(g.evidence)} compact />
          <div className="space-y-5">
            <span className={`inline-block rounded-md border px-2 py-0.5 text-xs font-semibold ${LEVEL[g.level].style}`}>{LEVEL[g.level].label}</span>
            {g.flags.map((f, i) => {
              const advice = ADVICE[f.type];
              return (
                <div key={i} className="space-y-2">
                  <p className="font-medium">{f.text}</p>
                  {advice && (
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                      <dt className="text-muted">Why it matters</dt><dd>{advice.why}</dd>
                      <dt className="text-muted">Next step</dt><dd>{advice.next}</dd>
                    </dl>
                  )}
                  {f.evidence.map((e) => e.type === "transcript" && <Quote key={e.claimId} visitId={visit.id} evidence={e} segments={visit.result?.segments ?? []} />)}
                  {canLookUp && RULE_TYPES.has(f.type) && <RuleLookup type={f.type} />}
                </div>
              );
            })}
          </div>
        </li>
      ))}
      {flags.length === 0 && <li className="text-muted">No risks found in the photos or conversations.</li>}
    </ul>
  );
}

function Before({ visit, team, run }: { visit: Visit; team: Team | undefined; run: (fn: () => Promise<Visit>) => Promise<void> }) {
  const photos = visit.assets.filter((a) => a.kind === "photo");
  const recordings = visit.assets.filter(isRecording);
  const covered = new Set(photos.flatMap((p) => p.check?.fits ?? []));
  const required = readChecklist(visit.checklist).flatMap((s) => s.entries).flatMap((e) => (e.kind === "photo" && e.slot.required ? [e.slot] : []));
  const done = required.filter((s) => covered.has(s.partId)).length;
  return (
    <div className="grid items-start gap-8 p-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:p-8">
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{photos.length ? `${photos.length} photos so far` : "No photos yet"}</h2>
        {photos.length === 0 && <p className="text-muted">Photos and voice notes appear here while the worker is on site.</p>}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 2xl:grid-cols-5">
          {photos.map((p) => (
            <figure key={p.id} className="space-y-1.5">
              <img src={api.assetUrl(visit.id, p.id)} alt={p.name} loading="lazy" className={`aspect-square w-full rounded-xl object-cover ${p.check && p.check.verdict !== "ok" ? "ring-2 ring-warn" : ""}`} />
              {!p.check ? <figcaption className="text-xs text-muted">Checking…</figcaption>
                : p.check.verdict !== "ok" && <figcaption className="line-clamp-3 text-xs text-warn" title={p.check.message}>{p.check.message}</figcaption>}
            </figure>
          ))}
        </div>
        {recordings.length > 0 && <div className="pt-4"><Recordings visitId={visit.id} assets={visit.assets} version={String(visit.analysis.current)} /></div>}
      </section>
      <aside className="space-y-6 rounded-xl border border-line bg-white p-5">
        <Labelled label="Field worker">
          <select className="field" value={visit.assignee?.id ?? ""} onChange={(e) => void run(() => api.assign(visit.id, e.target.value || null))}>
            <option value="">Not assigned</option>
            {team?.people.filter((p) => p.role === "field").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Labelled>
        {!visit.assignee && <p className="text-sm text-warn">The visit appears on a phone once it's assigned.</p>}
        {required.length > 0 && (
          <div className="space-y-3">
            <h2 className="flex justify-between font-semibold">Required photos <span className="tabular-nums">{done} of {required.length}</span></h2>
            <ul className="space-y-2 text-sm">
              {required.map((s) => (
                <li key={s.partId} className={`flex items-start gap-2.5 ${covered.has(s.partId) ? "text-muted" : ""}`}>
                  {covered.has(s.partId) ? <Check size={17} className="mt-0.5 shrink-0 text-brand" aria-label="Done" /> : <CircleDashed size={17} className="mt-0.5 shrink-0 text-muted" aria-label="Open" />}
                  {s.title}
                </li>
              ))}
            </ul>
          </div>
        )}
      </aside>
    </div>
  );
}

function EditDetails({ visit, onClose, onSaved }: { visit: Visit; onClose: () => void; onSaved: (v: Visit) => void }) {
  const at = new Date(visit.scheduledAt);
  const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  return (
    <Modal title="Edit details" onClose={onClose}>
      <ActionForm submit="Save" onSubmit={async (f) => onSaved(await api.details(visit.id, {
        customer: String(f.get("customer")), address: String(f.get("address")), scheduledAt: new Date(String(f.get("at"))).toISOString(),
      }))}>
        <Labelled label="Customer"><input name="customer" required maxLength={120} defaultValue={visit.customer} className="field" /></Labelled>
        <Labelled label="Address"><input name="address" maxLength={200} defaultValue={visit.address} className="field" autoComplete="off" /></Labelled>
        <Labelled label="Date and time"><input name="at" type="datetime-local" required defaultValue={local} className="field" /></Labelled>
      </ActionForm>
    </Modal>
  );
}

/** Rare actions, so the header only shows what moves the visit forward. */
function MoreMenu({ children }: { children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("pointerdown", onPointer);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("pointerdown", onPointer);
      removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" className="btn px-2.5" aria-label="More actions" aria-expanded={open} onClick={() => setOpen(!open)}><Ellipsis size={20} aria-hidden /></button>
      {open && <div className="absolute z-20 mt-1 w-56 rounded-xl border border-line bg-white p-1.5 shadow-lg max-sm:left-0 sm:right-0">{children(() => setOpen(false))}</div>}
    </div>
  );
}
const menuItem = "flex min-h-10 w-full cursor-pointer items-center rounded-lg px-3 text-left text-sm hover:bg-canvas focus-within:outline-2 focus-within:outline-brand";

export function Review({ id, me, changes }: { id: string; me: Me; changes: number }) {
  const [visit, setVisit] = useState<Visit>();
  const [team, setTeam] = useState<Team>();
  const [error, setError] = useState("");
  const [chosenView, setView] = useState<string>();
  const [selected, setSelected] = useState("");
  const [requests, setRequests] = useState<Request[]>([]);
  const [dialog, setDialog] = useState<"send" | "approve" | "activity" | "details" | "materials">();
  const [draft, setDraft] = useState<Draft>();
  const [customerLink, setCustomerLink] = useState("");
  const lastIndex = useRef(0);
  const move = useRef((_: number) => {});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest("input:not([type=radio]):not([type=checkbox]), textarea, select, dialog");
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "j") move.current(1);
      if (e.key === "k") move.current(-1);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    let active = true;
    api.visit(id).then((v) => active && setVisit(v), (e: Error) => active && setError(e.message));
    return () => void (active = false);
  }, [id, changes]);
  useEffect(() => {
    api.team().then(setTeam, () => undefined);
  }, []);
  const run = useCallback(async (fn: () => Promise<Visit>) => {
    setError("");
    try {
      setVisit(await fn());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const data = useMemo(() => {
    if (!visit?.result) return undefined;
    const { items, slots, flags } = visit.result.stage3;
    const itemById = new Map(items.map((i) => [i.itemId, i]));
    const slotById = new Map(slots.map((s) => [s.partId, s]));
    const statusOf = (e: Entry): ItemStatus => (e.kind === "question" ? itemById.get(e.id)?.status : slotById.get(e.id)?.status) ?? "not_applicable";
    const steps = new Set(visit.steps.map((s) => s.id));
    const needsYou = (e: Entry) => {
      if (steps.has(e.id) || statusOf(e) === "stage_error") return true;
      const r = e.kind === "question" ? itemById.get(e.id) : undefined;
      return Boolean(r && (r.revalidationAlert || (!r.lockedByHuman && (r.status === "conflict" || r.status === "needs_human"))));
    };
    const sections = readChecklist(visit.checklist)
      .map((s) => ({ ...s, entries: s.entries.filter((e) => statusOf(e) !== "not_applicable") }))
      .filter((s) => s.entries.length > 0);
    return { sections, itemById, slotById, flags, statusOf, needsYou, attention: sections.flatMap((s) => s.entries).filter(needsYou) };
  }, [visit]);

  if (!visit) return <main className="p-8" role={error ? "alert" : "status"}>{error || "Loading visit…"}</main>;

  const { analysis } = visit;
  const editable = visit.status === "in_review";
  // Serious risks come first: they can change the whole plan.
  const view = chosenView ?? (data?.flags.some((f) => f.level === "high") ? "risks" : "attention");
  const shown = view === "attention" ? (data?.attention ?? []) : (data?.sections.find((s) => s.key === view)?.entries ?? []);
  // After a decision, the item leaves the queue. Its neighbour takes its place, so the planner keeps their position.
  const position = shown.findIndex((e) => e.id === selected);
  const index = position >= 0 ? position : Math.min(lastIndex.current, shown.length - 1);
  const current = shown[Math.max(0, index)];
  const openCount = data?.attention.length ?? 0;
  const select = (i: number) => {
    const next = shown[i];
    if (!next) return;
    lastIndex.current = i;
    setSelected(next.id);
    document.getElementById(`entry-${next.id}`)?.scrollIntoView({ block: "nearest" });
  };
  move.current = (step) => view !== "risks" && view !== "recordings" && select(index + step);
  const open = (key: string) => {
    lastIndex.current = 0;
    setSelected("");
    setView(key);
  };
  const request = (r: Omit<Request, "instructions">, instructions = "") =>
    setRequests((all) => (all.some((x) => x.targetId === r.targetId) ? all : [...all, { ...r, instructions }]));
  const isRequested = (targetId: string) => requests.some((r) => r.targetId === targetId);

  const title = (e: Entry) => (e.kind === "question" ? e.item.title : e.slot.title);
  const detail = (e: Entry) => {
    if (e.kind === "photo") {
      const s = data?.slotById.get(e.id);
      return s?.photoIds.length ? `${s.photoIds.length} ${s.photoIds.length === 1 ? "photo" : "photos"}` : s?.note || "No photo";
    }
    const r = data?.itemById.get(e.id);
    return (r && format(e.item, r.value)) || r?.note || "No answer";
  };
  const navClass = "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-white aria-[current=true]:bg-white aria-[current=true]:font-semibold";

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <header className="space-y-3 border-b border-line bg-white px-5 py-4 lg:px-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <a href="#/visits" className="mb-1 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft size={16} aria-hidden />Visits</a>
            <h1 className="text-2xl font-semibold">{visit.customer}</h1>
            <p className="text-sm text-muted">{[visit.address, visit.assignee?.name, new Date(visit.scheduledAt).toLocaleDateString()].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {editable && (
              <>
                {requests.length > 0 && <button type="button" className="btn-primary" onClick={() => setDialog("send")}><Send size={17} aria-hidden />Ask for {requests.length} {requests.length === 1 ? "thing" : "things"}</button>}
                <button type="button" className={openCount || requests.length ? "btn" : "btn-primary"} disabled={!analysis.current || analysis.running} onClick={() => {
                  api.approve(id, false).then(setVisit, (e: ApiError) => (typeof e.data?.openPoints === "number" ? setDialog("approve") : setError(e.message)));
                }}>{openCount ? `Approve with ${openCount} open` : "Approve"}</button>
              </>
            )}
            {visit.status === "approved" && <a className="btn-primary" href={api.exportUrl(id)} download><Download size={17} aria-hidden />Export checklist</a>}
            {visit.status !== "approved" && <button type="button" className="btn" onClick={() => setDialog("materials")}><Paperclip size={17} aria-hidden />Materials</button>}
            <MoreMenu>
              {(close) => (
                <>
                  <button type="button" className={menuItem} onClick={() => { close(); setDialog("activity"); }}>Activity</button>
                  {visit.status === "approved" ? (
                    <button type="button" className={menuItem} onClick={() => { close(); void run(() => api.act(id, "reopen")); }}>Reopen</button>
                  ) : (
                    <>
                      <button type="button" className={menuItem} onClick={() => { close(); setDialog("details"); }}>Edit details</button>
                      {visit.result && !analysis.running && <button type="button" className={menuItem} onClick={() => { close(); void run(() => api.act(id, "analyse")); }}>Analyse again</button>}
                    </>
                  )}
                </>
              )}
            </MoreMenu>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StatusPath status={visit.status} />
          <p role="status" className="flex items-center gap-2 text-sm text-muted">
            {(analysis.running || analysis.reading) && <RefreshCw size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />}
            {(analysis.reading ? "Reading recordings and documents" : analysis.running ? analysis.progress || "Waiting to start the analysis" : visit.result && !analysis.current ? "New files or answers aren't analysed yet" : "")}
          </p>
        </div>
        {error && <p role="alert" className="text-sm text-risk">{error}</p>}
        {(analysis.failed || analysis.transcriptionFailed) && !analysis.running && (
          <p role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
            {analysis.failed ? "The last analysis failed." : "A recording or document couldn't be read, so nothing is reported as missing. You can try again or delete it under Materials."}
            <button type="button" className="font-semibold underline" onClick={() => void run(() => api.act(id, "analyse"))}>Analyse again</button>
          </p>
        )}
        {visit.status === "needs_field" && (
          <p className="text-sm">Waiting for {visit.assignee?.name ?? "the field worker"}: {visit.tasks.filter((t) => t.status === "open" && !t.request_id).map((t) => t.title).join(", ")}</p>
        )}
        {visit.customerRequest && visit.status !== "approved" && (
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            {visit.customerRequest.status === "done" ? "The customer has sent their answers."
              : visit.customerRequest.expired ? "The customer's link has expired." : `Waiting for the customer (${visit.customerRequest.phone}).`}
            {visit.customerRequest.status === "open" && (
              <>
                <button type="button" className="min-h-8 font-medium text-brand hover:underline" onClick={() => {
                  api.newCustomerLink(id).then((r) => setCustomerLink(location.origin + r.path), (e: Error) => setError(e.message));
                }}>New link</button>
                <button type="button" className="min-h-8 font-medium text-risk hover:underline" onClick={() => void run(() => api.cancelCustomer(id))}>Cancel request</button>
              </>
            )}
          </p>
        )}
        {editable && visit.drafts.map((d) => (
          <div key={d.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-brand-soft px-3 py-2 text-sm">
            <p className="min-w-0 flex-1"><strong>{d.createdBy}</strong> suggests asking {d.audience === "customer" ? "the customer" : "the field worker"} for {d.tasks.length} {d.tasks.length === 1 ? "thing" : "things"}: {d.reason}</p>
            <div className="flex gap-2">
              <button type="button" className="btn" onClick={() => {
                const titles = new Map(data?.sections.flatMap((s) => s.entries).map((e) => [e.id, title(e)]));
                setRequests(d.tasks.map((t) => ({ ...t, title: titles.get(t.targetId) ?? (t.kind === "photo" ? "Photo" : "Question") })));
                setDraft(d);
                setDialog("send");
              }}>Review</button>
              <button type="button" className="btn" onClick={() => void run(() => api.dismissDraft(id, d.id))}>Dismiss</button>
            </div>
          </div>
        ))}
      </header>

      {!data || visit.status === "scheduled" || visit.status === "in_progress" ? (
        <div className="min-h-0 flex-1 lg:overflow-y-auto">
          {visit.status === "submitted" ? <p className="p-8 text-muted">The photos and conversations are being compared. The review opens by itself.</p> : <Before visit={visit} team={team} run={run} />}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 max-lg:content-start lg:grid-cols-[15rem_minmax(0,1fr)]">
          <div className="border-b border-line p-4 lg:hidden">
            <select aria-label="Checklist section" className="field font-medium" value={view} onChange={(e) => open(e.target.value)}>
              <option value="attention">Needs your decision ({openCount})</option>
              <option value="risks">Risks ({data.flags.length})</option>
              <option value="recordings">Recordings ({visit.assets.filter(isRecording).length})</option>
              {data.sections.map((s) => <option key={s.key} value={s.key}>{s.number} {s.name}</option>)}
            </select>
          </div>
          <nav aria-label="Checklist sections" className="space-y-0.5 border-r border-line p-3 max-lg:hidden lg:overflow-y-auto">
            <button type="button" aria-current={view === "attention"} className={navClass} onClick={() => open("attention")}>
              <span className="flex-1">Needs your decision</span><span className="tabular-nums">{data.attention.length}</span>
            </button>
            <button type="button" aria-current={view === "risks"} className={navClass} onClick={() => open("risks")}>
              <AlertTriangle size={17} className={data.flags.some((f) => f.level === "high") ? "text-risk" : "text-muted"} aria-hidden />
              <span className="flex-1">Risks</span><span className="tabular-nums">{data.flags.length}</span>
            </button>
            <button type="button" aria-current={view === "recordings"} className={navClass} onClick={() => open("recordings")}>
              <AudioLines size={17} className="text-muted" aria-hidden />
              <span className="flex-1">Recordings</span><span className="tabular-nums">{visit.assets.filter(isRecording).length}</span>
            </button>
            <div className="my-2 border-t border-line" />
            {data.sections.map((s) => {
              const todo = s.entries.filter(data.needsYou).length;
              return (
                <button key={s.key} type="button" aria-current={view === s.key} className={navClass} onClick={() => open(s.key)}>
                  <span className="w-7 shrink-0 text-muted tabular-nums">{s.number}</span>
                  <span className="min-w-0 flex-1">{s.name}</span>
                  {todo > 0 ? <span className="text-warn tabular-nums" aria-label={`${todo} open`}>{todo}</span> : <StatusMark status="filled" />}
                </button>
              );
            })}
          </nav>

          {view === "risks" ? (
            <section aria-label="Risks" className="p-5 lg:overflow-y-auto lg:p-8"><Risks visit={visit} flags={data.flags} canLookUp={me.features.rules} /></section>
          ) : view === "recordings" ? (
            <section aria-label="Recordings" className="p-5 lg:overflow-y-auto lg:p-8"><Recordings visitId={visit.id} assets={visit.assets} version={String(visit.analysis.current)} /></section>
          ) : !current ? (
            <p className="p-8">Nothing is open here. {editable && "You can approve this visit."}</p>
          ) : (
            <div className="grid min-h-0 lg:grid-cols-[18rem_minmax(0,1fr)]">
              <ul aria-label="Questions and photos" className="divide-y divide-line border-r border-line bg-white max-lg:max-h-64 max-lg:overflow-y-auto max-lg:border-b lg:overflow-y-auto">
                {shown.map((e, i) => (
                  <li key={e.id} id={`entry-${e.id}`}>
                    <button type="button" aria-current={e.id === current.id} onClick={() => select(i)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-canvas aria-[current=true]:bg-brand-soft">
                      <StatusMark status={data.statusOf(e)} locked={e.kind === "question" && data.itemById.get(e.id)?.lockedByHuman} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{title(e)}</span>
                        <span className="line-clamp-2 text-sm text-muted">{detail(e)}</span>
                      </span>
                      {e.kind === "photo" && <Camera size={16} className="mt-0.5 shrink-0 text-muted" aria-label="Photo" />}
                    </button>
                  </li>
                ))}
              </ul>
              <article key={current.id} aria-label={title(current)} className="space-y-5 p-5 lg:overflow-y-auto lg:p-6">
                <header className="flex items-start justify-between gap-4">
                  <div className="space-y-1.5">
                  <h2 className="text-xl font-semibold">{title(current)}</h2>
                  <StatusMark status={data.statusOf(current)} locked={current.kind === "question" && data.itemById.get(current.id)?.lockedByHuman} showLabel />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="mr-2 text-sm text-muted tabular-nums">{index + 1} of {shown.length}</span>
                    <button type="button" className="btn px-2.5" title="Previous (K)" aria-label="Previous" disabled={index <= 0} onClick={() => select(index - 1)}><ChevronUp size={18} aria-hidden /></button>
                    <button type="button" className="btn px-2.5" title="Next (J)" aria-label="Next" disabled={index >= shown.length - 1} onClick={() => select(index + 1)}><ChevronDown size={18} aria-hidden /></button>
                  </div>
                </header>
                {current.kind === "question"
                  ? <QuestionDetail visit={visit} item={current.item} result={data.itemById.get(current.id)!} editable={editable} run={run} setVisit={setVisit} />
                  : <SlotDetail visit={visit} slot={current.slot} result={data.slotById.get(current.id)!} flags={data.flags} />}
                {editable && (
                  <button type="button" className="btn" disabled={isRequested(current.id)} onClick={() => request({ kind: current.kind, targetId: current.id, title: title(current) },
                    current.kind === "photo" ? (data.slotById.get(current.id)?.rejected[0]?.reason ?? "") : "")}>
                    {isRequested(current.id) ? "Added to your request" : <><Plus size={17} aria-hidden />Ask for this</>}
                  </button>
                )}
              </article>
            </div>
          )}
        </div>
      )}

      {dialog === "send" && (
        <AskDialog visit={visit} canText={me.features.sms} draft={draft} requests={requests} onChange={setRequests}
          onClose={() => { setDialog(undefined); setDraft(undefined); }}
          onSent={(next, link) => {
            if (next) setVisit(next);
            else void api.visit(id).then(setVisit, (e: Error) => setError(e.message));
            setRequests([]);
            setDraft(undefined);
            setDialog(undefined);
            if (link) setCustomerLink(link);
          }} />
      )}
      {customerLink && <CustomerLink link={customerLink} onClose={() => setCustomerLink("")} />}
      {dialog === "materials" && <Materials visit={visit} onChange={setVisit} onClose={() => setDialog(undefined)} />}
      {dialog === "details" && <EditDetails visit={visit} onClose={() => setDialog(undefined)} onSaved={(v) => { setVisit(v); setDialog(undefined); }} />}
      {dialog === "approve" && (
        <Modal title="Approve with open points?" onClose={() => setDialog(undefined)}>
          <ActionForm submit="Approve anyway" onSubmit={async () => {
            setVisit(await api.approve(id, true));
            setDialog(undefined);
          }}>
            <p>Some questions or required photos are still open. They stay marked as open in the export, and your decision is recorded.</p>
          </ActionForm>
        </Modal>
      )}
      {dialog === "activity" && (
        <Modal title="Activity" onClose={() => setDialog(undefined)}>
          <ol className="space-y-3 text-sm">
            {visit.activity.filter((a) => a.type in ACTIVITY).map((a) => (
              <li key={a.id}>
                <strong>{a.actor}</strong> {ACTIVITY[a.type]}
                {typeof a.data.reason === "string" && `: ${String(a.data.title)} (${a.data.reason})`}
                {a.type === "visit.approved" && Number(a.data.openPoints) > 0 && ` with ${String(a.data.openPoints)} open points`}
                <span className="block text-muted">{new Date(a.created_at).toLocaleString()}</span>
              </li>
            ))}
          </ol>
        </Modal>
      )}
    </div>
  );
}

function QuestionDetail({ visit, item, result, editable, run, setVisit }: {
  visit: Visit; item: AnswerItem; result: ItemResult; editable: boolean; run: (fn: () => Promise<Visit>) => Promise<void>; setVisit: (v: Visit) => void;
}) {
  const evidence = [...result.evidence, ...result.candidates.flatMap((c) => c.evidence)];
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="space-y-4">
        {evidence.length ? <EvidencePanel key={item.itemId} visit={visit} evidence={evidence} /> : <p className="text-muted">There is no evidence for this question.</p>}
      </div>
      <div className="space-y-4 rounded-xl border border-line bg-white p-4 xl:sticky xl:top-0">
        <p className="text-sm text-muted">{RULES[result.rule] ?? result.rule}</p>
        {result.note && <p className="text-sm">{result.note}</p>}
        {result.revalidationAlert && <p role="alert" className="rounded-lg bg-warn-soft p-3 text-sm text-warn">{result.revalidationAlert}</p>}
        {editable ? (
          <AnswerForm key={`${item.itemId}:${JSON.stringify(result.value)}`} item={item} result={result}
            onSave={async (v) => setVisit(await api.setAnswer(visit.id, item.itemId, v))} onUnlock={() => run(() => api.unlock(visit.id, item.itemId))} />
        ) : <p className="font-semibold">{format(item, result.value) || "No answer"}</p>}
      </div>
    </div>
  );
}

function SlotDetail({ visit, slot, result, flags }: { visit: Visit; slot: Slot; result: SlotResult; flags: Flag[] }) {
  // A photo can fill its slot and still show a serious problem, such as an asbestos roof. Say so right here.
  const risks = flags.filter((f) => f.level === "high" && photosOf(f.evidence).some((p) => result.photoIds.includes(p)));
  return (
    <div className="max-w-3xl space-y-4">
      {slot.help && <p className="text-sm text-muted">{slot.help}</p>}
      {risks.map((f, i) => <p key={i} className="flex gap-2 rounded-lg bg-risk-soft p-3 text-sm text-risk"><AlertTriangle size={18} className="shrink-0" aria-hidden />{f.text}</p>)}
      {result.note && <p className="text-sm">{result.note}</p>}
      <PhotoViewer key={slot.partId} visit={visit} photos={result.photoIds} />
      {result.rejected.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Can't be used for this</h3>
          <PhotoViewer key={`${slot.partId}-rejected`} visit={visit} photos={result.rejected.map((r) => r.photoId)} />
          <ul className="text-sm text-warn">{result.rejected.map((r) => <li key={r.photoId}>{r.reason}</li>)}</ul>
        </section>
      )}
      {result.photoIds.length + result.rejected.length === 0 && <p className="text-muted">No photo for this {slot.required ? "required" : "optional"} slot.</p>}
    </div>
  );
}
