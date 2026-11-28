import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, Camera, Download, ImagePlus, MessageSquareText, Plus, RefreshCw, Undo2 } from "lucide-react";
import type { AnswerItem, AnswerValue, Checklist, Evidence, Flag, ItemResult, ItemStatus, SlotResult } from "@svc/core";
import { api, ApiError, type Me, type Rule, type Status, type Step, type Team, type Visit } from "./api.ts";
import { preparePhoto } from "./media.ts";
import { ActionForm, LEVEL, Modal, Quote, RULES, StatusMark, VISIT_STATUS } from "./ui.tsx";

type Slot = { partId: string; title: string; help: string; required: boolean };
type Entry = { kind: "question"; id: string; item: AnswerItem } | { kind: "photo"; id: string; slot: Slot };
type Section = { key: string; number: string; block: string; name: string; entries: Entry[] };
type Request = { kind: Step["kind"]; targetId: string; title: string; instructions: string };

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
const ACTIVITY: Record<string, string> = {
  "visit.created": "planned the visit", "visit.assigned": "changed the field worker", "asset.added": "added a file", "visit.check_requested": "started a check",
  "visit.submitted": "submitted the visit", "visit.analysed": "finished the analysis", "visit.sent_back": "sent the visit back", "task.skipped": "couldn't do a task",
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
      {quotes.map((q) => <Quote key={q.claimId} evidence={q} segments={visit.result?.segments ?? []} />)}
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
          <p className="text-sm"><span className="text-muted">{c.source === "photo" ? "Photos say" : "Conversation says"}</span><br /><strong>{format(item, c)}</strong></p>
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
        <button type="button" className="font-medium text-brand hover:underline" onClick={() => {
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
    <ul className="space-y-6">
      {flags.map((f, i) => (
        <li key={i} className="grid gap-4 border-b border-line pb-6 last:border-0 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-3">
            <span className={`inline-block rounded-md border px-2 py-0.5 text-xs font-semibold ${LEVEL[f.level].style}`}>{LEVEL[f.level].label}</span>
            <p className="text-base">{f.text}</p>
            {f.evidence.map((e) => e.type === "transcript" && <Quote key={e.claimId} evidence={e} segments={visit.result?.segments ?? []} />)}
            {canLookUp && RULE_TYPES.has(f.type) && <RuleLookup type={f.type} />}
          </div>
          <PhotoViewer visit={visit} photos={photosOf(f.evidence)} compact />
        </li>
      ))}
      {flags.length === 0 && <li className="text-muted">No risks found in the photos or conversations.</li>}
    </ul>
  );
}

function SendBack({ requests, onChange, onSend, onClose }: {
  requests: Request[]; onChange: (r: Request[]) => void; onSend: () => Promise<void>; onClose: () => void;
}) {
  return (
    <Modal title="Send back to the field worker" onClose={onClose}>
      <ActionForm submit={`Send ${requests.length} ${requests.length === 1 ? "task" : "tasks"}`} onSubmit={onSend}>
        <ul className="space-y-4">
          {requests.map((r) => (
            <li key={r.targetId} className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <p className="flex items-center gap-2 font-medium">{r.kind === "photo" ? <Camera size={17} aria-hidden /> : <MessageSquareText size={17} aria-hidden />}{r.title}</p>
                <button type="button" className="text-sm text-muted hover:text-ink" onClick={() => onChange(requests.filter((x) => x !== r))}>Remove</button>
              </div>
              <input aria-label={`Instructions for ${r.title}`} placeholder="Instructions for the worker" maxLength={500} className="field" value={r.instructions}
                onChange={(e) => onChange(requests.map((x) => (x === r ? { ...r, instructions: e.target.value } : x)))} />
            </li>
          ))}
        </ul>
      </ActionForm>
    </Modal>
  );
}

function Before({ visit, team, run }: { visit: Visit; team: Team | undefined; run: (fn: () => Promise<Visit>) => Promise<void> }) {
  const photos = visit.assets.filter((a) => a.kind === "photo");
  return (
    <div className="max-w-5xl space-y-6 p-5 lg:p-8">
      <section className="flex flex-wrap items-end gap-4">
        <label className="space-y-1.5 text-sm font-medium"><span className="block">Field worker</span>
          <select className="field w-64" value={visit.assignee?.id ?? ""} onChange={(e) => void run(() => api.assign(visit.id, e.target.value || null))}>
            <option value="">Not assigned</option>
            {team?.people.filter((p) => p.role === "field").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {!visit.assignee && <p className="text-sm text-warn">The visit appears on a phone once it's assigned.</p>}
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{photos.length ? `${photos.length} photos so far` : "No photos yet"}</h2>
        <p className="text-muted">{photos.length ? "They arrive here while the worker is on site. The review starts after the visit is submitted." : "Photos and voice notes appear here while the worker is on site."}</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {photos.map((p) => (
            <figure key={p.id} className="space-y-1">
              <img src={api.assetUrl(visit.id, p.id)} alt={p.name} loading="lazy" className="aspect-square w-full rounded-lg object-cover" />
              {p.check && p.check.verdict !== "ok" && <figcaption className="text-xs text-warn">{p.check.message}</figcaption>}
            </figure>
          ))}
        </div>
      </section>
    </div>
  );
}

export function Review({ id, me, changes }: { id: string; me: Me; changes: number }) {
  const [visit, setVisit] = useState<Visit>();
  const [team, setTeam] = useState<Team>();
  const [error, setError] = useState("");
  const [chosenView, setView] = useState<string>();
  const [selected, setSelected] = useState("");
  const [requests, setRequests] = useState<Request[]>([]);
  const [dialog, setDialog] = useState<"send" | "approve" | "activity">();
  const [uploading, setUploading] = useState("");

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
  const current = shown.find((e) => e.id === selected) ?? shown[0];
  const request = (r: Omit<Request, "instructions">, instructions = "") =>
    setRequests((all) => (all.some((x) => x.targetId === r.targetId) ? all : [...all, { ...r, instructions }]));
  const isRequested = (targetId: string) => requests.some((r) => r.targetId === targetId);

  async function addPhotos(files: File[]) {
    setError("");
    try {
      for (const [i, file] of files.entries()) {
        setUploading(`Adding photo ${i + 1} of ${files.length}`);
        await api.addPhoto(id, await preparePhoto(file));
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setUploading("");
    await api.visit(id).then(setVisit, (e: Error) => setError(e.message));
  }
  async function addTranscript(file: File) {
    let transcript: unknown;
    try {
      transcript = JSON.parse(await file.text());
    } catch {
      return setError("The transcript file isn't valid JSON");
    }
    await run(() => api.addTranscript(id, file.name, transcript));
  }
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
      <header className="space-y-4 border-b border-line bg-white px-5 py-4 lg:px-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <a href="#/visits" className="mb-1 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft size={16} aria-hidden />Visits</a>
            <h1 className="text-2xl font-semibold">{visit.customer}</h1>
            <p className="text-sm text-muted">{[visit.address, visit.assignee?.name, new Date(visit.scheduledAt).toLocaleDateString()].filter(Boolean).join(", ")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn" onClick={() => setDialog("activity")}>Activity</button>
            {visit.status !== "approved" && (
              <>
                <label className="btn cursor-pointer focus-within:outline-2 focus-within:outline-brand"><ImagePlus size={17} aria-hidden />Add photos
                  <input type="file" accept="image/*" multiple className="sr-only" disabled={Boolean(uploading)} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) void addPhotos(f); }} />
                </label>
                <label className="btn cursor-pointer focus-within:outline-2 focus-within:outline-brand"><MessageSquareText size={17} aria-hidden />Add transcript
                  <input type="file" accept="application/json,.json" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addTranscript(f); }} />
                </label>
              </>
            )}
            {editable && (
              <>
                <button type="button" className="btn" disabled={requests.length === 0} title={requests.length ? undefined : "Choose missing points with “Ask the worker” first"} onClick={() => setDialog("send")}>
                  <Undo2 size={17} aria-hidden />Send back{requests.length > 0 && ` (${requests.length})`}
                </button>
                <button type="button" className="btn-primary" disabled={!analysis.current || analysis.running} onClick={() => {
                  api.approve(id, false).then(setVisit, (e: ApiError) => (typeof e.data?.openPoints === "number" ? setDialog("approve") : setError(e.message)));
                }}>Approve</button>
              </>
            )}
            {visit.status === "approved" && (
              <>
                <button type="button" className="btn" onClick={() => void run(() => api.act(id, "reopen"))}>Reopen</button>
                <a className="btn-primary" href={api.exportUrl(id)} download><Download size={17} aria-hidden />Export checklist</a>
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StatusPath status={visit.status} />
          <p role="status" className="flex items-center gap-2 text-sm text-muted">
            {(analysis.running || uploading) && <RefreshCw size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />}
            {uploading || (analysis.running ? analysis.progress || "Waiting to start the analysis" : visit.result && !analysis.current ? "New files or answers aren't analysed yet" : "")}
          </p>
        </div>
        {error && <p role="alert" className="text-sm text-risk">{error}</p>}
        {(analysis.failed || analysis.transcriptionFailed) && !analysis.running && (
          <p role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
            {analysis.failed ? "The last analysis failed." : "A voice note couldn't be turned into text, so nothing is reported as missing."}
            <button type="button" className="font-semibold underline" onClick={() => void run(() => api.act(id, "analyse"))}>Analyse again</button>
          </p>
        )}
        {visit.status === "needs_field" && (
          <p className="text-sm">Waiting for {visit.assignee?.name ?? "the field worker"}: {visit.tasks.filter((t) => t.status === "open").map((t) => t.title).join(", ")}</p>
        )}
      </header>

      {!data || visit.status === "scheduled" || visit.status === "in_progress" ? (
        <div className="lg:overflow-y-auto">
          {visit.status === "submitted" ? <p className="p-8 text-muted">The photos and conversations are being compared. The review opens by itself.</p> : <Before visit={visit} team={team} run={run} />}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 lg:grid-cols-[17rem_minmax(0,1fr)]">
          <nav aria-label="Checklist sections" className="space-y-1 border-b border-line p-3 lg:overflow-y-auto lg:border-r lg:border-b-0">
            <button type="button" aria-current={view === "attention"} className={navClass} onClick={() => setView("attention")}>
              <span className="flex-1">Needs your decision</span><span className="tabular-nums">{data.attention.length}</span>
            </button>
            <button type="button" aria-current={view === "risks"} className={navClass} onClick={() => setView("risks")}>
              <AlertTriangle size={17} className={data.flags.some((f) => f.level === "high") ? "text-risk" : "text-muted"} aria-hidden />
              <span className="flex-1">Risks</span><span className="tabular-nums">{data.flags.length}</span>
            </button>
            <div className="my-2 border-t border-line" />
            {data.sections.map((s) => {
              const open = s.entries.filter(data.needsYou).length;
              return (
                <button key={s.key} type="button" aria-current={view === s.key} className={navClass} onClick={() => setView(s.key)}>
                  <span className="w-7 shrink-0 text-muted tabular-nums">{s.number}</span>
                  <span className="min-w-0 flex-1">{s.name}</span>
                  {open > 0 ? <span className="text-warn tabular-nums" aria-label={`${open} open`}>{open}</span> : <StatusMark status="filled" />}
                </button>
              );
            })}
          </nav>

          {view === "risks" ? (
            <section aria-label="Risks" className="p-5 lg:overflow-y-auto lg:p-8"><Risks visit={visit} flags={data.flags} canLookUp={me.features.rules} /></section>
          ) : !current ? (
            <p className="p-8">Nothing is open here. {editable && "You can approve this visit."}</p>
          ) : (
            <div className="grid min-h-0 xl:grid-cols-[minmax(18rem,26rem)_minmax(0,1fr)]">
              <ul aria-label="Questions and photos" className="divide-y divide-line border-r border-line bg-white max-xl:max-h-80 max-xl:overflow-y-auto xl:overflow-y-auto">
                {shown.map((e) => (
                  <li key={e.id}>
                    <button type="button" aria-current={e.id === current.id} onClick={() => setSelected(e.id)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-canvas aria-[current=true]:bg-brand-soft">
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
              <article aria-label={title(current)} className="space-y-5 p-5 lg:overflow-y-auto lg:p-8">
                <header className="space-y-2">
                  <h2 className="text-xl font-semibold">{title(current)}</h2>
                  <StatusMark status={data.statusOf(current)} locked={current.kind === "question" && data.itemById.get(current.id)?.lockedByHuman} showLabel />
                </header>
                {current.kind === "question"
                  ? <QuestionDetail visit={visit} item={current.item} result={data.itemById.get(current.id)!} editable={editable} run={run} setVisit={setVisit} />
                  : <SlotDetail visit={visit} slot={current.slot} result={data.slotById.get(current.id)!} flags={data.flags} />}
                {editable && (
                  <button type="button" className="btn" disabled={isRequested(current.id)} onClick={() => request({ kind: current.kind, targetId: current.id, title: title(current) },
                    current.kind === "photo" ? (data.slotById.get(current.id)?.rejected[0]?.reason ?? "") : "")}>
                    {isRequested(current.id) ? "Added to send back" : <><Plus size={17} aria-hidden />Ask the worker</>}
                  </button>
                )}
              </article>
            </div>
          )}
        </div>
      )}

      {dialog === "send" && (
        <SendBack requests={requests} onChange={setRequests} onClose={() => setDialog(undefined)} onSend={async () => {
          setVisit(await api.sendBack(id, requests.map(({ kind, targetId, instructions }) => ({ kind, targetId, instructions }))));
          setRequests([]);
          setDialog(undefined);
        }} />
      )}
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
    <div className="grid gap-8 2xl:grid-cols-[minmax(0,1.3fr)_minmax(18rem,1fr)]">
      <div className="space-y-4">
        {evidence.length ? <EvidencePanel key={item.itemId} visit={visit} evidence={evidence} /> : <p className="text-muted">There is no evidence for this question.</p>}
      </div>
      <div className="space-y-4">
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
