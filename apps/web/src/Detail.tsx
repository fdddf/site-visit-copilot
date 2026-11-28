import { useState } from "react";
import type { AnswerItem, AnswerValue, ItemResult } from "@svc/core";
import type { VisitView } from "./api.ts";
import { EvidenceList, RULES, StatusChip } from "./ui.tsx";

export function formatValue(item: AnswerItem, value: AnswerValue | null): string {
  if (!value) return "";
  return value.text || item.options.filter((o) => value.partIds.includes(o.partId)).map((o) => o.text).join(" + ");
}

/** Remounted (via key) whenever the item or its saved answer changes, so the form always starts from the current value. */
export function Detail(props: {
  visit: VisitView;
  item: AnswerItem;
  result: ItemResult;
  busy: boolean;
  onSave: (value: AnswerValue | null) => void;
  onUnlock: () => void;
  onOpenPhoto: (photoId: string) => void;
}) {
  const { visit, item, result, busy } = props;
  const [draft, setDraft] = useState<AnswerValue>(result.value ?? { partIds: [], text: "" });
  const segments = visit.result?.segments ?? [];
  const evidence = { visitId: visit.id, segments, onOpenPhoto: props.onOpenPhoto };
  const open = result.status === "conflict" || result.status === "needs_human" || Boolean(result.revalidationAlert);
  const toggle = (partId: string, checked: boolean) =>
    setDraft({
      text: "",
      partIds: item.type === "Radio" ? [partId] : checked ? [...draft.partIds, partId] : draft.partIds.filter((p) => p !== partId),
    });

  return (
    <div className="space-y-5">
      <header>
        <p className="text-xs text-muted">{item.blockName} › {item.segmentName}</p>
        <h2 className="mt-1 text-lg leading-snug font-semibold">{item.title}</h2>
        <div className="mt-2 flex items-start gap-2">
          <StatusChip status={result.status} />
          <p className="text-sm text-muted">{RULES[result.rule] ?? result.rule}</p>
        </div>
        {result.note && <p className="mt-2 text-sm">{result.note}</p>}
        {result.revalidationAlert && <p role="alert" className="mt-2 rounded-md bg-orange-100 px-3 py-2 text-sm text-orange-950">{result.revalidationAlert}</p>}
      </header>

      {open && result.candidates.length > 0 ? (
        <section aria-label="Possible answers" className="space-y-3">
          {result.candidates.map((c) => (
            <div key={c.source} className="space-y-2 border-l-4 border-brand pl-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm">
                  <span className="text-muted">{c.source === "photo" ? "Photos" : "Conversation"}:</span> <strong>{formatValue(item, c)}</strong>
                </p>
                {(item.type !== "Radio" || c.partIds.length === 1) && (
                  <button type="button" className="btn" disabled={busy} onClick={() => props.onSave({ partIds: c.partIds, text: c.text })}>Use this</button>
                )}
              </div>
              <EvidenceList {...evidence} evidence={c.evidence} />
            </div>
          ))}
        </section>
      ) : (
        result.evidence.length > 0 && (
          <section>
            <h3 className="mb-2 text-sm font-semibold">Evidence</h3>
            <EvidenceList {...evidence} evidence={result.evidence} />
          </section>
        )
      )}

      <form
        className="space-y-3 border-t border-line pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          const value = { ...draft, text: draft.text.trim() };
          props.onSave(value.text || value.partIds.length ? value : null);
        }}
      >
        <fieldset className="space-y-1" disabled={busy}>
          <legend className="mb-1 text-sm font-semibold">Your answer</legend>
          {item.type === "Freetext" ? (
            <textarea aria-label={item.title} rows={4} maxLength={5000} className="field" value={draft.text} onChange={(e) => setDraft({ partIds: [], text: e.target.value })} />
          ) : (
            item.options.map((o) => (
              <label key={o.partId} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 text-sm hover:bg-brand-soft">
                <input
                  type={item.type === "Radio" ? "radio" : "checkbox"} name={item.itemId} className="size-4 accent-brand"
                  checked={draft.partIds.includes(o.partId)} onChange={(e) => toggle(o.partId, e.target.checked)}
                />
                {o.text}
              </label>
            ))
          )}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn-primary" disabled={busy}>Save and lock</button>
          {result.value && <button type="button" className="btn" disabled={busy} onClick={() => props.onSave(null)}>Clear answer</button>}
          {result.lockedByHuman && <button type="button" className="btn" disabled={busy} onClick={props.onUnlock}>Unlock</button>}
        </div>
      </form>
    </div>
  );
}
