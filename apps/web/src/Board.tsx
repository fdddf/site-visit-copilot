import { useEffect, useState } from "react";
import { AlertTriangle, Camera, GitCompareArrows, ListTodo, Plus } from "lucide-react";
import { api, type Status, type Team, type VisitCard } from "./api.ts";
import { ActionForm, Labelled, Modal, VISIT_STATUS } from "./ui.tsx";

const COLUMNS: Array<{ title: string; statuses: Status[]; empty: string }> = [
  { title: "Planned", statuses: ["scheduled"], empty: "No planned visits" },
  { title: "On site", statuses: ["needs_field", "in_progress"], empty: "Nobody is on site" },
  { title: "To review", statuses: ["in_review", "submitted"], empty: "Nothing to review" },
  { title: "Approved", statuses: ["approved"], empty: "No approved visits yet" },
];
const when = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function Card({ visit: v }: { visit: VisitCard }) {
  return (
    <a href={`#/visits/${v.id}`} className="block space-y-2.5 rounded-xl border border-line bg-white p-4 hover:border-brand">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold">{v.customer}</h3>
        {(v.status === "needs_field" || v.status === "submitted") && (
          <span className={`text-xs font-medium ${v.status === "needs_field" ? "text-warn" : "text-muted"}`}>{VISIT_STATUS[v.status]}</span>
        )}
      </div>
      {v.address && <p className="text-sm text-muted">{v.address}</p>}
      <p className="text-sm">{when.format(new Date(v.scheduledAt))}<span className="text-muted">, {v.assignee ?? "not assigned"}</span></p>
      {v.total > 0 && (
        <div className="flex items-center gap-2 text-xs text-muted tabular-nums">
          <progress max={v.total} value={v.filled} aria-label="Answers filled" className="h-1.5 flex-1 appearance-none overflow-hidden rounded-full [&::-moz-progress-bar]:bg-brand [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-brand" />
          {v.filled} of {v.total}
        </div>
      )}
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium">
        {v.highRisks > 0 && <li className="flex items-center gap-1 text-risk"><AlertTriangle size={14} aria-hidden />{v.highRisks} high risk</li>}
        {v.conflicts > 0 && <li className="flex items-center gap-1 text-warn"><GitCompareArrows size={14} aria-hidden />{v.conflicts} in conflict</li>}
        {v.open + v.openTasks > 0 && <li className="flex items-center gap-1 text-muted"><ListTodo size={14} aria-hidden />{v.status === "needs_field" ? v.openTasks : v.open} open</li>}
        {v.total === 0 && v.photos > 0 && <li className="flex items-center gap-1 text-muted"><Camera size={14} aria-hidden />{v.photos} photos</li>}
      </ul>
    </a>
  );
}

function PlanVisit({ onClose }: { onClose: () => void }) {
  const [team, setTeam] = useState<Team>();
  useEffect(() => {
    api.team().then(setTeam, () => setTeam({ people: [], devices: [] }));
  }, []);
  return (
    <Modal title="Plan a visit" onClose={onClose}>
      <ActionForm submit="Plan visit" onSubmit={async (form) => {
        const file = form.get("checklist");
        let checklist: unknown;
        if (file instanceof File && file.size > 0) {
          try {
            checklist = JSON.parse(await file.text());
          } catch {
            throw new Error("The checklist file isn't valid JSON");
          }
        }
        const { id } = await api.createVisit({
          customer: String(form.get("customer")), address: String(form.get("address")), assigneeId: String(form.get("assignee")) || null,
          scheduledAt: new Date(String(form.get("at"))).toISOString(), checklist,
        });
        location.hash = `#/visits/${id}`;
      }}>
        <Labelled label="Customer"><input name="customer" required maxLength={120} className="field" /></Labelled>
        <Labelled label="Address"><input name="address" maxLength={200} className="field" autoComplete="off" /></Labelled>
        <div className="grid gap-4 sm:grid-cols-2">
          <Labelled label="Date and time"><input name="at" type="datetime-local" required className="field" /></Labelled>
          <Labelled label="Field worker">
            <select name="assignee" className="field" disabled={!team}>
              <option value="">Assign later</option>
              {team?.people.filter((p) => p.role === "field").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Labelled>
        </div>
        <details className="text-sm">
          <summary className="min-h-8 text-muted">Use a different checklist</summary>
          <Labelled label="Reonic checklist file"><input name="checklist" type="file" accept="application/json,.json" className="field" /></Labelled>
        </details>
      </ActionForm>
    </Modal>
  );
}

export function Board({ changes }: { changes: number }) {
  const [visits, setVisits] = useState<VisitCard[]>();
  const [error, setError] = useState("");
  const [planning, setPlanning] = useState(false);
  useEffect(() => {
    let active = true;
    api.visits().then((v) => active && (setVisits(v), setError("")), (e: Error) => active && setError(e.message));
    return () => void (active = false);
  }, [changes]);

  return (
    <main className="p-5 lg:p-8">
      <header className="mb-6 flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">Visits</h1>
        <button type="button" className="btn-primary" onClick={() => setPlanning(true)}><Plus size={18} aria-hidden />Plan a visit</button>
      </header>
      {error && <p role="alert" className="mb-4 text-risk">{error}</p>}
      {!visits ? !error && <p className="text-muted">Loading visits…</p> : (
        <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-4">
          {COLUMNS.map((col) => {
            const cards = visits.filter((v) => col.statuses.includes(v.status)).sort((a, b) => col.statuses.indexOf(a.status) - col.statuses.indexOf(b.status));
            return (
              <section key={col.title} aria-label={col.title} className="space-y-3">
                <h2 className="flex justify-between text-sm font-semibold">{col.title}<span className="text-muted tabular-nums">{cards.length}</span></h2>
                {cards.map((v) => <Card key={v.id} visit={v} />)}
                {cards.length === 0 && <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">{col.empty}</p>}
              </section>
            );
          })}
        </div>
      )}
      {planning && <PlanVisit onClose={() => setPlanning(false)} />}
    </main>
  );
}
