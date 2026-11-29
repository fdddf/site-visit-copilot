import { useCallback, useEffect, useState } from "react";
import { ClipboardCheck, FlaskConical, LogOut, Settings as SettingsIcon, Users } from "lucide-react";
import { api, ApiError, session, type CodeStep, type Me } from "./api.ts";
import { Board } from "./Board.tsx";
import { Lab } from "./Lab.tsx";
import { Review } from "./Review.tsx";
import { Settings } from "./Settings.tsx";
import { TeamPage } from "./TeamPage.tsx";
import examplePhoto from "./example.jpg";
import { ActionForm, CodeInput, Labelled } from "./ui.tsx";

function SignIn({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<CodeStep>();
  return (
    <main className="grid min-h-dvh md:grid-cols-2">
      <section className="flex flex-col justify-between gap-10 bg-side p-8 text-white md:p-14">
        <p className="font-semibold">Site Visit Copilot</p>
        <figure className="hidden max-w-lg md:block" aria-label="Example: a photo contradicts the conversation">
          <img src={examplePhoto} alt="Balcony with a plug-in solar kit" className="aspect-[16/10] w-full rounded-t-2xl object-cover" />
          <figcaption className="space-y-3 rounded-b-2xl bg-white p-5 text-ink">
            <p className="flex items-center justify-between gap-3 font-semibold">Existing PV system? <span className="text-sm text-warn">Conflict found</span></p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted">Customer said</dt><dd>No</dd>
              <dt className="text-muted">Photo shows</dt><dd className="font-semibold">Yes, a balcony solar kit</dd>
            </dl>
          </figcaption>
        </figure>
        <div>
        <h1 className="max-w-md text-4xl leading-tight font-semibold">Plan from evidence, not from memory.</h1>
        <p className="mt-4 max-w-md text-white/80">Every answer links to the photo or sentence behind it. Gaps are found while the team is still on site.</p>
        </div>
      </section>
      <section className="flex items-center p-8 md:p-14">
        <div className="w-full max-w-sm space-y-6">
          {step && (
            <>
              <h2 className="text-2xl font-semibold">Enter your code</h2>
              <p>{step.sent ? `We sent a code to ${step.phone}. It works for 5 minutes.` : "The text message couldn't be sent. Use one of your recovery codes."}</p>
              <ActionForm key="code" submit="Continue" onSubmit={async (f) => {
                await api.loginCode(step.challenge, String(f.get("code")));
                onDone();
              }}>
                <CodeInput label={step.sent ? "Code or recovery code" : "Recovery code"} />
              </ActionForm>
              <button type="button" className="text-sm font-medium text-brand hover:underline" onClick={() => setStep(undefined)}>Back</button>
            </>
          )}
          {!step && <h2 className="text-2xl font-semibold">Sign in</h2>}
          {!step && <ActionForm key="password" submit="Sign in" onSubmit={async (f) => {
            const next = await api.login(String(f.get("email")), String(f.get("password")));
            if ("challenge" in next) setStep(next);
            else onDone();
          }}>
            <Labelled label="Email"><input name="email" type="email" required autoComplete="username" className="field" /></Labelled>
            <Labelled label="Password"><input name="password" type="password" required autoComplete="current-password" className="field" /></Labelled>
          </ActionForm>}
        </div>
      </section>
    </main>
  );
}

/** Counts server changes that matter for the current page. EventSource reconnects by itself and resumes where it stopped. */
function useChanges(enabled: boolean, visitId?: string) {
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bump = () => {
      // Many events arrive together while files are uploaded, so reload at most every 400 ms.
      timer ??= setTimeout(() => {
        timer = undefined;
        setChanges((n) => n + 1);
      }, 400);
    };
    const source = new EventSource("/api/events");
    source.addEventListener("change", (e) => {
      const changed = (JSON.parse((e as MessageEvent<string>).data) as { visitId: string | null }).visitId;
      if (!visitId || changed === visitId) bump();
    });
    source.addEventListener("open", bump); // catches up after a lost connection
    return () => {
      source.close();
      clearTimeout(timer);
    };
  }, [enabled, visitId]);
  return changes;
}

const NAV = [
  { hash: "#/visits", label: "Visits", icon: ClipboardCheck },
  { hash: "#/team", label: "Team", icon: Users },
  { hash: "#/quality", label: "Quality", icon: FlaskConical },
  { hash: "#/settings", label: "Settings", icon: SettingsIcon },
];

export function App() {
  const [me, setMe] = useState<Me | null>();
  const [error, setError] = useState("");
  const [hash, setHash] = useState(location.hash || "#/visits");
  const load = useCallback(() => {
    api.me().then(setMe, (e: ApiError) => (e.status === 401 ? setMe(null) : setError(e.message)));
  }, []);
  useEffect(() => {
    session.onEnd = () => setMe(null);
    const onHash = () => setHash(location.hash || "#/visits");
    addEventListener("hashchange", onHash);
    load();
    return () => removeEventListener("hashchange", onHash);
  }, [load]);
  const visitId = hash.match(/^#\/visits\/([\w-]+)$/)?.[1];
  const changes = useChanges(Boolean(me), visitId);

  if (error) return <p role="alert" className="p-8">{error}</p>;
  if (me === undefined) return <p className="p-8 text-muted">Loading…</p>;
  if (me === null) return <SignIn onDone={load} />;
  return (
    <div className={`min-h-dvh lg:grid ${visitId ? "lg:grid-cols-[4.5rem_minmax(0,1fr)]" : "lg:grid-cols-[13rem_minmax(0,1fr)]"}`}>
      <aside className="flex items-center gap-1 bg-side p-3 text-white lg:sticky lg:top-0 lg:h-dvh lg:flex-col lg:items-stretch lg:p-4">
        <p className={`px-2 font-semibold max-lg:sr-only lg:mb-6 ${visitId ? "sr-only" : ""}`}>Site Visit Copilot</p>
        <nav aria-label="Main" className="flex gap-1 lg:flex-col">
          {NAV.map((n) => (
            <a key={n.hash} href={n.hash} title={visitId ? n.label : undefined} aria-current={hash.startsWith(n.hash) ? "page" : undefined} className="flex min-h-10 items-center gap-3 rounded-lg px-3 text-sm text-white/80 hover:text-white aria-[current=page]:bg-white/15 aria-[current=page]:font-semibold aria-[current=page]:text-white">
              <n.icon size={20} className="shrink-0" aria-hidden /><span className={visitId ? "lg:sr-only" : ""}>{n.label}</span>
            </a>
          ))}
        </nav>
        <div className="ml-auto lg:mt-auto lg:ml-0">
          <p className={`px-3 text-sm text-white/80 max-lg:sr-only ${visitId ? "sr-only" : ""}`}>{me.name}</p>
          <button type="button" className="flex min-h-10 items-center gap-3 px-3 text-sm text-white/80 hover:text-white" onClick={() => void api.logout().finally(() => setMe(null))}>
            <LogOut size={18} aria-hidden /><span className={`max-sm:sr-only ${visitId ? "lg:sr-only" : ""}`}>Sign out</span>
          </button>
        </div>
      </aside>
      {visitId ? <Review key={visitId} id={visitId} me={me} changes={changes} />
        : hash.startsWith("#/team") ? <TeamPage changes={changes} />
        : hash.startsWith("#/quality") ? <Lab />
        : hash.startsWith("#/settings") ? <Settings me={me} reload={load} />
        : <Board changes={changes} />}
    </div>
  );
}
