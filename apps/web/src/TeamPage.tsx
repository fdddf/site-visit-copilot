import { useCallback, useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import QRCode from "qrcode";
import { api, type Team } from "./api.ts";
import { ActionForm, Labelled, Modal } from "./ui.tsx";

function ConnectPhone({ userId, name, onClose }: { userId: string; name: string; onClose: () => void }) {
  const [pairing, setPairing] = useState<{ code: string; minutes: number; qr: string }>();
  const [error, setError] = useState("");
  const load = useCallback(() => {
    setPairing(undefined);
    api.pairingCode(userId)
      .then(async ({ code, minutes }) => {
        // The custom scheme can be claimed by other apps, so the link only carries the first two groups.
        // The last group is shown on screen and typed into the app, and the server needs the whole code.
        const link = `sitevisit://pair?${new URLSearchParams({ server: location.origin, code: code.slice(0, code.lastIndexOf("-")) })}`;
        setPairing({ code, minutes, qr: await QRCode.toDataURL(link, { width: 560, margin: 1, errorCorrectionLevel: "M" }) });
      })
      .catch((e: Error) => setError(e.message));
  }, [userId]);
  useEffect(load, [load]);
  return (
    <Modal title={`Connect ${name}'s phone`} onClose={onClose}>
      {error ? <p role="alert" className="text-risk">{error}</p> : !pairing ? <p className="text-muted">Creating a code…</p> : (
        <div className="space-y-4 text-center">
          <img src={pairing.qr} alt="QR code to connect the phone" className="mx-auto size-64" />
          <p>Scan this with the iPhone camera. The Site Visit app must be installed.</p>
          <p>Then type the last four characters in the app: <strong className="font-mono text-base text-ink">{pairing.code.slice(pairing.code.lastIndexOf("-") + 1)}</strong></p>
          <p className="text-sm text-muted">Or enter <strong className="font-mono text-base text-ink">{pairing.code}</strong> and the address <strong className="text-ink">{location.origin}</strong></p>
          <p className="text-sm text-muted">Works once, for {pairing.minutes} minutes.</p>
          <button type="button" className="btn" onClick={load}>New code</button>
          {location.protocol !== "https:" && <p className="rounded-lg bg-warn-soft p-3 text-sm text-warn">A real phone needs a secure (https) address. This local address only works in the simulator.</p>}
        </div>
      )}
    </Modal>
  );
}

export function TeamPage({ changes }: { changes: number }) {
  const [team, setTeam] = useState<Team>();
  const [error, setError] = useState("");
  const [connecting, setConnecting] = useState<{ id: string; name: string }>();
  const load = useCallback(() => api.team().then(setTeam, (e: Error) => setError(e.message)), []);
  useEffect(() => void load(), [load, changes]);
  if (!team) return <main className="p-8 text-muted">{error || "Loading team…"}</main>;
  return (
    <main className="max-w-4xl space-y-8 p-5 lg:p-8">
      <h1 className="text-2xl font-semibold">Team</h1>
      {error && <p role="alert" className="text-risk">{error}</p>}
      <ul className="divide-y divide-line rounded-xl border border-line bg-white">
        {team.people.map((p) => (
          <li key={p.id} className="space-y-3 p-4">
            <div className="flex items-center justify-between gap-3">
              <div><p className="font-semibold">{p.name}</p><p className="text-sm text-muted">{p.role === "field" ? "Field worker" : "Planning"}</p></div>
              {p.role === "field" && <button type="button" className="btn" onClick={() => setConnecting(p)}><Smartphone size={17} aria-hidden />Connect a phone</button>}
            </div>
            {team.devices.filter((d) => d.userId === p.id).map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-3 rounded-lg bg-canvas px-3 py-2 text-sm">
                <span>{d.name} <span className="text-muted">{d.lastSeenAt ? `last seen ${new Date(d.lastSeenAt).toLocaleString()}` : "not used yet"}</span></span>
                <button type="button" className="font-medium text-risk hover:underline" onClick={() => {
                  if (!window.confirm(`Disconnect ${d.name}? Files that haven't been sent stay on the phone.`)) return;
                  api.revokeDevice(d.id).then(load, (e: Error) => setError(e.message));
                }}>Disconnect</button>
              </div>
            ))}
          </li>
        ))}
      </ul>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Add a field worker</h2>
        <ActionForm submit="Add worker" className="flex flex-wrap items-end gap-3" onSubmit={async (form) => {
          const name = String(form.get("name"));
          const { id } = await api.addWorker(name);
          await load();
          setConnecting({ id, name });
        }}>
          <Labelled label="Name"><input name="name" required maxLength={80} className="field w-72" /></Labelled>
        </ActionForm>
      </section>
      {connecting && <ConnectPhone userId={connecting.id} name={connecting.name} onClose={() => { setConnecting(undefined); void load(); }} />}
    </main>
  );
}
