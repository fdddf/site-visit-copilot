import { useEffect, useState } from "react";
import { Camera, MessageSquareText } from "lucide-react";
import QRCode from "qrcode";
import { api, type Draft, type Visit } from "./api.ts";
import type { Request } from "./Review.tsx";
import { ActionForm, CopyField, Labelled, Modal } from "./ui.tsx";

/** One list of what's missing. The planner decides who can answer it: often the customer can, and nobody has to drive back. */
export function AskDialog({ visit, canText, draft, requests, onChange, onClose, onSent }: {
  visit: Visit; canText: boolean; draft: Draft | undefined; requests: Request[];
  onChange: (r: Request[]) => void; onClose: () => void; onSent: (next: Visit | undefined, link?: string) => void;
}) {
  const customerBusy = visit.customerRequest?.status === "open";
  const customerBlocked = !canText ? "Text messages aren't set up." : customerBusy ? "The customer already has an open request." : "";
  const [audience, setAudience] = useState<"field" | "customer">(draft?.audience === "customer" && !customerBlocked ? "customer" : "field");
  const tasks = requests.map(({ kind, targetId, instructions }) => ({ kind, targetId, instructions }));
  const count = `${requests.length} ${requests.length === 1 ? "thing" : "things"}`;
  return (
    <Modal title={`Ask for ${count}`} onClose={onClose}>
      <ActionForm key={audience} submit={audience === "field" ? "Send to the field worker" : "Create the customer's link"} onSubmit={async (f) => {
        if (!tasks.length) throw new Error("Add at least one thing to ask for");
        if (audience === "field") return onSent(await api.sendBack(visit.id, tasks, draft?.id));
        const { path } = await api.askCustomer(visit.id, { phone: String(f.get("phone")), message: String(f.get("message")), tasks, draftId: draft?.id });
        onSent(undefined, location.origin + path);
      }}>
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">Who can answer this?</legend>
          {([["field", visit.assignee?.name ?? "Field worker", "Goes back to the house"], ["customer", "Customer", customerBlocked || "Answers on their phone, no visit needed"]] as const).map(([value, name, hint]) => (
            <label key={value} className="flex cursor-pointer gap-3 rounded-xl border border-line p-3 text-sm has-checked:border-brand has-checked:bg-brand-soft has-disabled:opacity-60">
              <input type="radio" name="audience" value={value} checked={audience === value} disabled={value === "customer" && Boolean(customerBlocked)} onChange={() => setAudience(value)} className="mt-0.5 size-4 accent-brand" />
              <span><strong className="block">{name}</strong><span className="text-muted">{hint}</span></span>
            </label>
          ))}
        </fieldset>
        <ul className="space-y-4">
          {requests.map((r) => (
            <li key={r.targetId} className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <p className="flex items-center gap-2 font-medium">{r.kind === "photo" ? <Camera size={17} aria-hidden /> : <MessageSquareText size={17} aria-hidden />}{r.title}</p>
                <button type="button" className="min-h-8 text-sm text-muted hover:text-ink" onClick={() => onChange(requests.filter((x) => x !== r))}>Remove</button>
              </div>
              <input aria-label={`Instructions for ${r.title}`} placeholder={audience === "field" ? "Instructions for the worker" : "Explain it in simple words"} maxLength={500} className="field" value={r.instructions}
                onChange={(e) => onChange(requests.map((x) => (x === r ? { ...r, instructions: e.target.value } : x)))} />
            </li>
          ))}
        </ul>
        {audience === "customer" && (
          <>
            <p className="rounded-lg bg-warn-soft p-3 text-sm text-warn">Customers should never open a meter cabinet, climb on a roof or touch wiring. Send those tasks to the field worker.</p>
            <Labelled label="Customer's mobile number"><input name="phone" type="tel" required placeholder="+49 170 1234567" maxLength={40} className="field" autoComplete="off" /></Labelled>
            <p className="-mt-2 text-sm text-muted">They confirm a code sent to this number before they see anything.</p>
            <Labelled label="Message (optional)"><textarea name="message" rows={2} maxLength={500} className="field" /></Labelled>
          </>
        )}
      </ActionForm>
    </Modal>
  );
}

export function CustomerLink({ link, onClose }: { link: string; onClose: () => void }) {
  const [qr, setQr] = useState("");
  useEffect(() => {
    void QRCode.toDataURL(link, { width: 480, margin: 1 }).then(setQr);
  }, [link]);
  return (
    <Modal title="Send this link to the customer" onClose={onClose}>
      <div className="space-y-4">
        <p>Use your usual channel, such as email. The link works for 7 days, and only together with a code sent to the customer's phone.</p>
        <CopyField label="Link (shown only once)" value={link} />
        {qr && <img src={qr} alt="QR code with the customer's link" className="mx-auto size-52" />}
      </div>
    </Modal>
  );
}
