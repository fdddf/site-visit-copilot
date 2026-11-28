import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AnswerItem, Checklist, ItemResult, ItemStatus, SlotResult } from "@svc/core";
import { api, type Config, type Rule, type VisitSummary, type VisitView } from "./api.ts";
import { Detail, formatValue } from "./Detail.tsx";
import { Lab } from "./Lab.tsx";
import { photosForm, record, type Recording } from "./media.ts";
import { NewVisit } from "./NewVisit.tsx";
import { EvidenceList, LevelChip, Modal, PhotoThumb, StatusChip } from "./ui.tsx";

/** The browser's view of the checklist. The server's helpers live in @svc/core, which needs Node. */
function indexChecklist(checklist: Checklist) {
  const items: AnswerItem[] = [];
  const slots = new Map<string, { title: string; where: string }>();
  for (const block of checklist.blocks)
    for (const segment of block.segments)
      for (const item of segment.items) {
        if (item.type === "Radio" || item.type === "Checkbox" || item.type === "Freetext")
          items.push({
            itemId: item.id, type: item.type, blockName: block.name, segmentName: segment.name, title: item.title, description: item.description,
            options: item.type === "Freetext" ? [] : item.parts.map((p) => ({ partId: p.id, text: p.text })),
          });
        if (item.type === "Image") for (const p of item.parts) slots.set(p.id, { title: p.title || item.title, where: `${block.name} › ${segment.name}` });
      }
  return { items, slots };
}

const URGENCY: Partial<Record<ItemStatus, number>> = { stage_error: 0, conflict: 1, needs_human: 2, missing: 3 };
const TABS = ["Needs you", "Checklist", "Photos", "Flags"] as const;
type Tab = (typeof TABS)[number];
const RULE_TYPES = new Set(["asbestos_suspected", "old_meter_cabinet", "screw_in_fuses", "no_free_meter_space", "main_fuse_hidden", "tight_outdoor_space"]);

function RuleLookup({ type }: { type: string }) {
  const [rules, setRules] = useState<Rule[]>();
  const [state, setState] = useState("");
  if (rules)
    return rules.length === 0 ? <p className="text-sm text-muted">No sources found.</p> : (
      <ul className="space-y-1 text-sm">
        {rules.map((r) => <li key={r.url}><a className="text-brand underline" href={r.url} target="_blank" rel="noreferrer">{r.title}</a></li>)}
        <li className="text-xs text-muted">Web search results. Check them before relying on them.</li>
      </ul>
    );
  return (
    <div className="flex items-center gap-2 text-sm">
      <button type="button" className="btn" disabled={state === "Searching…"} onClick={() => {
        setState("Searching…");
        api.rules(type).then(setRules, (e: Error) => setState(e.message));
      }}>Look up the rules</button>
      <span role="status">{state}</span>
    </div>
  );
}

function VisitPage({ id, config }: { id: string; config: Config }) {
  const [visit, setVisit] = useState<VisitView>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [tab, setTab] = useState<Tab>("Needs you");
  const [selected, setSelected] = useState<string>();
  const [photo, setPhoto] = useState<string>();
  const [recording, setRecording] = useState<Recording>();
  const detailRef = useRef<HTMLElement>(null);

  const load = useCallback(() => api.visit(id).then(setVisit, (e: Error) => setError(e.message)), [id]);
  useEffect(() => void load(), [load]);
  const running = visit?.run.running ?? false;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 1000);
    return () => clearInterval(timer);
  }, [running, load]);

  async function act(label: string, fn: () => Promise<VisitView | void>) {
    setBusy(label);
    setError("");
    setMessage("");
    try {
      const next = await fn();
      if (next) setVisit(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  const index = useMemo(() => visit && indexChecklist(visit.checklist), [visit]);
  if (!visit || !index) return <p className="p-6" role={error ? "alert" : "status"}>{error || "Loading visit…"}</p>;

  const s3 = visit.result?.stage3;
  const results = new Map(s3?.items.map((r) => [r.itemId, r]));
  const rows = index.items.flatMap((item) => {
    const result = results.get(item.itemId);
    return result ? [{ item, result }] : [];
  });
  const needsYou = (r: ItemResult) => Boolean(r.revalidationAlert) || (!r.lockedByHuman && r.status in URGENCY);
  const urgency = (r: ItemResult) => (r.revalidationAlert ? 1 : (URGENCY[r.status] ?? 9));
  const queue = rows.filter((r) => needsYou(r.result)).sort((a, b) => urgency(a.result) - urgency(b.result));
  const openSlots = (s3?.slots ?? []).filter((s) => s.status in URGENCY && (s.required || s.status !== "missing"));
  const highFlags = (s3?.flags ?? []).filter((f) => f.level === "high");
  const visible = rows.filter((r) => r.result.status !== "not_applicable");
  const current = rows.find((r) => r.item.itemId === selected);
  const counts: Record<Tab, number> = { "Needs you": queue.length + openSlots.length, Checklist: visible.length, Photos: visit.photos.length, Flags: s3?.flags.length ?? 0 };

  const uploadPhotos = (files: FileList | null) => {
    if (!files?.length) return;
    const list = [...files];
    void act("photos", async () => api.addPhotos(id, await photosForm(list)));
  };
  async function voiceNote() {
    if (recording) return recording.stop();
    let rec: Recording;
    setError("");
    try {
      rec = await record();
    } catch (e) {
      return setError((e as Error).message);
    }
    setRecording(rec);
    await act("note", async () => {
      const wav = await rec.wav.finally(() => setRecording(undefined));
      const { text } = await api.addNote(id, wav);
      setMessage(`Voice note added: “${text}”`);
      await load();
    });
  }
  const readiness = () =>
    act("readiness", async () => {
      const { text } = await api.readiness(id);
      setMessage(text);
      if (!config.gradium) return;
      const url = URL.createObjectURL(await api.readinessAudio(id));
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play().catch(() => undefined); // The text is on screen if the browser blocks playback.
    });

  const select = (itemId: string) => {
    setSelected(itemId);
    if (window.innerWidth < 1024) requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: "start" }));
  };
  const itemRow = ({ item, result }: { item: AnswerItem; result: ItemResult }) => (
    <li key={item.itemId}>
      <button
        type="button" onClick={() => select(item.itemId)} aria-current={selected === item.itemId}
        className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-brand-soft aria-current:bg-brand-soft"
      >
        <StatusChip status={result.status} />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{item.title}</span>
          <span className="line-clamp-2 text-sm text-muted">{formatValue(item, result.value) || result.note || "No answer"}</span>
        </span>
        {result.revalidationAlert ? <span className="text-xs font-semibold text-orange-800">New evidence</span>
          : result.lockedByHuman && <span className="text-xs text-muted">Locked</span>}
      </button>
    </li>
  );
  const slotRow = (s: SlotResult) => (
    <li key={s.partId} className="flex items-start gap-3 px-3 py-2.5">
      <StatusChip status={s.status} />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm font-medium">{index.slots.get(s.partId)?.title} <span className="font-normal text-muted">{index.slots.get(s.partId)?.where}</span></p>
        {s.note && <p className="text-sm text-muted">{s.note}</p>}
        {(s.photoIds.length > 0 || s.rejected.length > 0) && (
          <div className="flex flex-wrap gap-2">
            {[...s.photoIds, ...s.rejected.map((r) => r.photoId)].map((p) => <PhotoThumb key={p} visitId={id} photoId={p} onOpen={setPhoto} />)}
          </div>
        )}
      </div>
    </li>
  );
  const list = "divide-y divide-line overflow-hidden rounded-lg border border-line bg-white";
  const photoInfo = visit.result?.stage1.find((p) => p.photoId === photo);

  return (
    <main className="mx-auto max-w-7xl space-y-4 px-4 py-5">
      <header className="space-y-3">
        <h1 className="text-xl font-semibold">{visit.title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary" disabled={running || Boolean(busy)} onClick={() => void act("run", () => api.run(id))}>
            {visit.result ? "Run again" : "Analyse visit"}
          </button>
          <label className="btn focus-within:outline-2 focus-within:outline-brand">
            {busy === "photos" ? "Uploading…" : "Add photos"}
            <input type="file" accept="image/*" multiple className="sr-only" disabled={Boolean(busy)} onChange={(e) => { uploadPhotos(e.target.files); e.target.value = ""; }} />
          </label>
          <button type="button" className="btn" disabled={!config.gradium || (Boolean(busy) && !recording)} title={config.gradium ? undefined : "Needs GRADIUM_API_KEY"} onClick={() => void voiceNote()}>
            {recording ? <><span className="size-2 animate-pulse rounded-full bg-red-600" /> Stop recording</> : busy === "note" ? "Transcribing…" : "Record voice note"}
          </button>
          <button type="button" className="btn" disabled={!visit.result || running || Boolean(busy)} onClick={() => void readiness()}>Check before leaving</button>
          {visit.isDemo && visit.result && <button type="button" className="btn" disabled={running || Boolean(busy)} onClick={() => void act("reset", async () => { setSelected(undefined); return api.reset(id); })}>Reset demo</button>}
          <p role="status" className="text-sm text-muted">{running ? `${visit.run.progress}…` : ""}</p>
        </div>
        {(error || visit.run.error) && <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">{error || visit.run.error}</p>}
        {message && <p role="status" className="rounded-md bg-brand-soft px-3 py-2 text-sm">{message}</p>}
        {visit.sources.some((s) => s.kind === "voice_note") && <p className="text-sm text-muted">Includes {visit.sources.filter((s) => s.kind === "voice_note").map((s) => s.name.toLowerCase()).join(", ")}.</p>}
        {visit.result?.summary.length ? (
          <details className="max-w-4xl text-sm"><summary className="font-medium">Summary of the conversation</summary>{visit.result.summary.map((t, i) => <p key={i} className="mt-2">{t}</p>)}</details>
        ) : null}
      </header>

      {!visit.result ? (
        <section className="space-y-3">
          <p className="text-sm text-muted">{visit.photos.length} photos and {visit.sources.length} conversation{visit.sources.length === 1 ? "" : "s"}, not analysed yet.</p>
          <div className="flex flex-wrap gap-2">{visit.photos.map((p) => <PhotoThumb key={p.photoId} visitId={id} photoId={p.photoId} onOpen={setPhoto} />)}</div>
        </section>
      ) : (
        <>
          <nav aria-label="Views" className="flex gap-1 overflow-x-auto border-b border-line">
            {TABS.map((t) => (
              <button key={t} type="button" aria-current={tab === t ? "page" : undefined} onClick={() => setTab(t)}
                className="border-b-2 border-transparent px-3 py-2 text-sm font-medium whitespace-nowrap text-muted aria-[current=page]:border-brand aria-[current=page]:text-ink">
                {t} <span className="tabular-nums">{counts[t]}</span>
              </button>
            ))}
          </nav>
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_26rem]">
            <div className="min-w-0 space-y-5">
              {tab === "Needs you" && (
                <>
                  {highFlags.length > 0 && (
                    <button type="button" onClick={() => setTab("Flags")} className="w-full space-y-1.5 rounded-lg border border-red-200 bg-red-50 p-3 text-left text-sm hover:border-red-400">
                      {highFlags.map((f, i) => <span key={i} className="flex items-start gap-3"><LevelChip level="high" /><span>{f.text}</span></span>)}
                    </button>
                  )}
                  {queue.length > 0 && <section><h2 className="mb-2 font-semibold">Answers</h2><ul className={list}>{queue.map(itemRow)}</ul></section>}
                  {openSlots.length > 0 && <section><h2 className="mb-2 font-semibold">Photos</h2><ul className={list}>{openSlots.map(slotRow)}</ul></section>}
                  {queue.length + openSlots.length === 0 && <p className="text-sm">Nothing is open. Every question and required photo is covered.</p>}
                </>
              )}
              {tab === "Checklist" && visit.checklist.blocks.map((block, b) =>
                block.segments.map((segment, s) => {
                  const ids = new Set(segment.items.map((i) => i.id));
                  const group = visible.filter((r) => ids.has(r.item.itemId));
                  return group.length > 0 && <section key={`${b}.${s}`}><h2 className="mb-2 font-semibold"><span className="font-normal text-muted">{block.name} ›</span> {segment.name}</h2><ul className={list}>{group.map(itemRow)}</ul></section>;
                }),
              )}
              {tab === "Photos" && <ul className={list}>{(s3?.slots ?? []).filter((s) => s.status !== "not_applicable").map(slotRow)}</ul>}
              {tab === "Flags" && (
                <ul className={list}>
                  {(s3?.flags ?? []).map((f, i) => (
                    <li key={i} className="flex items-start gap-3 px-3 py-3">
                      <LevelChip level={f.level} />
                      <div className="min-w-0 flex-1 space-y-2">
                        <p className="text-sm">{f.text}</p>
                        <EvidenceList visitId={id} evidence={f.evidence} segments={visit.result!.segments} onOpenPhoto={setPhoto} />
                        {config.tavily && RULE_TYPES.has(f.type) && <RuleLookup type={f.type} />}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <aside ref={detailRef} aria-label="Selected question" className="rounded-lg border border-line bg-white p-4 lg:sticky lg:top-16 lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto">
              {current ? (
                <Detail
                  key={`${current.item.itemId}:${JSON.stringify(current.result.value)}`}
                  visit={visit} item={current.item} result={current.result} busy={Boolean(busy)} onOpenPhoto={setPhoto}
                  onSave={(value) => void act("save", () => api.setAnswer(id, current.item.itemId, value))}
                  onUnlock={() => void act("save", () => api.unlock(id, current.item.itemId))}
                />
              ) : <p className="text-sm text-muted">Select a question to see its evidence and change the answer.</p>}
            </aside>
          </div>
        </>
      )}

      {photo && (
        <Modal label={`Photo ${photo}`} onClose={() => setPhoto(undefined)}>
          <img src={api.photoUrl(id, photo)} alt={photoInfo?.output?.caption ?? photo} className="max-h-[78dvh] w-auto" />
          <div className="max-w-3xl space-y-1 p-4 text-sm">
            <p>{photoInfo?.output?.caption ?? photoInfo?.error ?? photo}</p>
            {photoInfo?.output && !photoInfo.output.quality.usable && <p className="text-red-800">Can't be used: {photoInfo.output.quality.note}</p>}
          </div>
        </Modal>
      )}
    </main>
  );
}

export function App() {
  const [config, setConfig] = useState<Config>();
  const [visits, setVisits] = useState<VisitSummary[]>([]);
  const [id, setIdState] = useState<string | undefined>(() => decodeURIComponent(location.hash.slice(1)) || undefined);
  // Keep the visit in the URL, so a reload stays on it.
  const setId = useCallback((next: string) => {
    history.replaceState(null, "", `#${encodeURIComponent(next)}`);
    setIdState(next);
  }, []);
  const [page, setPage] = useState<"visit" | "lab">("visit");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([api.config(), api.visits()]).then(
      ([c, v]) => {
        setConfig(c);
        setVisits(v);
        setIdState((old) => (v.some((x) => x.id === old) ? old : v[0]?.id));
      },
      (e: Error) => setError(e.message),
    );
  }, []);

  return (
    <>
      <header className="sticky top-0 z-10 border-b border-line bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-2 px-4 py-2">
          <strong className="mr-2 text-brand">Site Visit Copilot</strong>
          <select aria-label="Visit" className="field max-w-sm min-w-0 flex-1" value={id ?? ""} onChange={(e) => { setId(e.target.value); setPage("visit"); }}>
            {visits.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
          </select>
          <button type="button" className="btn" onClick={() => setCreating(true)}>New visit</button>
          <button type="button" className="btn ml-auto" onClick={() => setPage(page === "lab" ? "visit" : "lab")}>{page === "lab" ? "Back to visit" : "Test results"}</button>
        </div>
      </header>
      {error ? <p role="alert" className="p-6">{error}</p>
        : page === "lab" ? <Lab />
        : config && id ? <VisitPage key={id} id={id} config={config} />
        : <p className="p-6 text-muted">{config ? "No visits yet. Create one to start." : "Loading…"}</p>}
      {creating && (
        <NewVisit
          onClose={() => setCreating(false)}
          onCreated={(newId) => {
            setCreating(false);
            setId(newId);
            setPage("visit");
            api.visits().then(setVisits, (e: Error) => setError(e.message));
          }}
        />
      )}
    </>
  );
}
