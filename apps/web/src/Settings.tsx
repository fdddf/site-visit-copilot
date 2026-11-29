import { useCallback, useEffect, useState } from "react";
import { api, type CodeStep, type Integrations, type Me } from "./api.ts";
import { ActionForm, CodeInput, CopyField, Labelled, Modal } from "./ui.tsx";

function TwoStep({ me, reload }: { me: Me; reload: () => void }) {
  const [step, setStep] = useState<CodeStep>();
  const [codes, setCodes] = useState<string[]>([]);
  const isOn = Boolean(me.twoStep);
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Two-step sign-in</h2>
      <p>{me.twoStep ? `On. After your password, we text a code to ${me.twoStep.phone}. ${me.twoStep.recoveryCodes} recovery codes left.`
        : "Off. Protect photos of your customers' homes with a code on your phone as well as your password."}</p>
      {!me.features.sms && !isOn ? <p className="text-muted">Text messages aren't set up on this server.</p> : (
        <ActionForm key={String(isOn)} submit={isOn ? "Turn off" : "Send a code"} className="max-w-sm space-y-4" onSubmit={async (f) => {
          setStep(await api.twoStep(String(f.get("password")), isOn ? null : String(f.get("phone"))));
        }}>
          {!isOn && <Labelled label="Your mobile number"><input name="phone" type="tel" required placeholder="+49 170 1234567" autoComplete="tel" className="field" /></Labelled>}
          <Labelled label="Your password"><input name="password" type="password" required autoComplete="current-password" className="field" /></Labelled>
        </ActionForm>
      )}
      {step && (
        <Modal title="Enter the code" onClose={() => setStep(undefined)}>
          <p className="mb-4">{step.sent ? `We sent a code to ${step.phone}.` : "The text message couldn't be sent. Use a recovery code."}</p>
          <ActionForm submit="Confirm" onSubmit={async (f) => {
            const { recoveryCodes } = await api.confirmTwoStep(step.challenge, String(f.get("code")));
            setStep(undefined);
            setCodes(recoveryCodes);
            reload();
          }}><CodeInput /></ActionForm>
        </Modal>
      )}
      {codes.length > 0 && (
        <Modal title="Save your recovery codes" onClose={() => setCodes([])}>
          <div className="space-y-4">
            <p>Each code replaces one text message, for example if your phone is lost. They're only shown now.</p>
            <ul className="grid grid-cols-2 gap-2 rounded-xl bg-canvas p-4 text-center font-mono">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
            <button type="button" className="btn" onClick={() => void navigator.clipboard.writeText(codes.join("\n"))}>Copy all</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

const USES = {
  assistant: { label: "AI assistant (MCP)", hint: "Reads visits and drafts follow-ups. A planner sends them.", scopes: ["visits:read", "drafts:create"] },
  system: { label: "Business system (REST API)", hint: "Creates visits and collects approved results.", scopes: ["visits:create", "visits:read"] },
  readonly: { label: "Read only", hint: "For reports, or an assistant that only answers questions.", scopes: ["visits:read"] },
};

function Connections() {
  const [data, setData] = useState<Integrations>();
  const [error, setError] = useState("");
  const [secret, setSecret] = useState<{ title: string; label: string; value: string; mcp?: boolean }>();
  const load = useCallback(() => api.integrations().then(setData, (e: Error) => setError(e.message)), []);
  useEffect(() => void load(), [load]);
  const remove = (question: string, fn: () => Promise<unknown>) => {
    if (window.confirm(question)) fn().then(load, (e: Error) => setError(e.message));
  };
  const row = "flex flex-wrap items-center justify-between gap-3 py-3 text-sm";
  return (
    <>
      {error && <p role="alert" className="text-risk">{error}</p>}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Assistants and business systems</h2>
        <p className="max-w-prose">Connect an AI assistant to ask which visits aren't ready and why, or let your business software create visits. No connection can approve a visit or send a request.</p>
        <ul className="divide-y divide-line">
          {data?.tokens.map((t) => (
            <li key={t.id} className={row}>
              <span><strong>{t.name}</strong> <span className="text-muted">{t.scopes.includes("drafts:create") ? "reads and drafts" : t.scopes.includes("visits:create") ? "creates and reads" : "reads"}, {t.lastUsedAt ? `last used ${new Date(t.lastUsedAt).toLocaleString()}` : "not used yet"}</span></span>
              <button type="button" className="min-h-8 font-medium text-risk hover:underline" onClick={() => remove(`Disconnect ${t.name}? Its access ends immediately.`, () => api.revokeToken(t.id))}>Disconnect</button>
            </li>
          ))}
        </ul>
        <ActionForm submit="Connect" className="max-w-xl space-y-4" onSubmit={async (f) => {
          const use = String(f.get("use")) as keyof typeof USES;
          const { token } = await api.createToken(String(f.get("name")), USES[use].scopes);
          setSecret({ title: "Connection created", label: "Access token (shown only once)", value: token, mcp: use !== "system" });
          await load();
        }}>
          <Labelled label="Name"><input name="name" required maxLength={60} placeholder="Claude, or your CRM" className="field" /></Labelled>
          <fieldset className="space-y-1">
            <legend className="sr-only">Type of connection</legend>
            {Object.entries(USES).map(([key, u], i) => (
              <label key={key} className="flex cursor-pointer gap-3 rounded-lg px-2 py-2 text-sm hover:bg-white">
                <input type="radio" name="use" value={key} defaultChecked={i === 0} className="mt-0.5 size-4 accent-brand" />
                <span><strong className="block">{u.label}</strong><span className="text-muted">{u.hint}</span></span>
              </label>
            ))}
          </fieldset>
        </ActionForm>
      </section>
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Send approved visits automatically</h2>
        <p className="max-w-prose">When a visit is approved, its checklist and evidence are sent to this address, signed according to Standard Webhooks.</p>
        <ul className="divide-y divide-line">
          {data?.webhooks.map((w) => (
            <li key={w.id} className={row}>
              <span className="min-w-0"><strong className="break-all">{w.url}</strong>{" "}
                <span className={w.status === "failed" ? "text-risk" : "text-muted"}>
                  {!w.status ? "Nothing sent yet" : w.status === "pending" ? (w.lastResult ? `${w.lastResult}, will try again` : "Sending…") : `${w.lastResult}${w.lastSentAt ? `, ${new Date(w.lastSentAt).toLocaleString()}` : ""}`}
                </span></span>
              <button type="button" className="min-h-8 font-medium text-risk hover:underline" onClick={() => remove("Remove this address?", () => api.deleteWebhook(w.id))}>Remove</button>
            </li>
          ))}
        </ul>
        <ActionForm submit="Add address" className="flex flex-wrap items-end gap-3" onSubmit={async (f) => {
          const result = await api.createWebhook(String(f.get("url")));
          setSecret({ title: "Address added", label: "Signing secret (shown only once)", value: result.secret });
          await load();
        }}>
          <Labelled label="Address"><input name="url" type="url" required maxLength={500} placeholder="https://crm.example.com/hooks/site-visits" className="field w-96 max-w-full" /></Labelled>
        </ActionForm>
      </section>
      {secret && (
        <Modal title={secret.title} onClose={() => setSecret(undefined)}>
          <div className="space-y-4">
            <CopyField label={secret.label} value={secret.value} />
            {secret.mcp && (
              <>
                <CopyField label="MCP address" value={`${location.origin}/mcp`} />
                <p className="text-sm text-muted">Add the address to an assistant that supports MCP over HTTP, and send the token as a header: Authorization: Bearer …</p>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

export function Settings({ me, reload }: { me: Me; reload: () => void }) {
  return (
    <main className="max-w-4xl space-y-10 p-5 lg:p-8">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <TwoStep me={me} reload={reload} />
      {me.role === "admin" && <Connections />}
    </main>
  );
}
