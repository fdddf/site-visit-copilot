import { useEffect, useRef, useState } from "react";
import { Camera, CircleCheck } from "lucide-react";
import { preparePhoto } from "./media.ts";
import { ActionForm, CodeInput } from "./ui.tsx";

type Task = { id: string; kind: "photo" | "question"; title: string; instructions: string; answered: boolean; check: null | { ok: boolean | null; message: string } };
type View = { company: string; message: string; tasks: Task[] };

class RequestError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
async function call<T>(method: string, path: string, body?: object | Blob): Promise<T> {
  const raw = body instanceof Blob;
  const res = await fetch(`/api/customer${path}`, {
    method, body: raw ? body : body && JSON.stringify(body), headers: { "x-requested-with": "svc", "content-type": raw ? "image/jpeg" : "application/json" },
  }).catch(() => {
    throw new RequestError(0, "No connection. Please check your internet and try again.");
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  // The confirmation has expired. (A wrong code also answers with 401, but there the page stays as it is.)
  if (res.status === 401 && path !== "/verify") dispatchEvent(new Event("confirm-again"));
  if (!res.ok) throw new RequestError(res.status, data.error ?? "Something went wrong. Please try again.");
  return data;
}

function PhotoTask({ task, onView }: { task: Task; onView: (v: View) => void }) {
  const [state, setState] = useState("");
  const [error, setError] = useState("");
  // The same id for every attempt with the same photo, so a lost answer can't add it twice.
  const pending = useRef<{ id: string; file: File }>(undefined);
  const upload = async () => {
    if (!pending.current) return;
    setError("");
    setState("Sending…");
    try {
      onView(await call<View>("PUT", `/tasks/${task.id}/photo?upload=${pending.current.id}`, pending.current.file));
      pending.current = undefined;
    } catch (e) {
      setError((e as Error).message);
    }
    setState("");
  };
  return (
    <div className="space-y-3">
      {task.check?.ok === null && <p role="status" className="text-muted">Photo sent. Checking it…</p>}
      {task.check?.ok === true && <p role="status" className="flex items-center gap-2 font-medium text-brand"><CircleCheck size={20} aria-hidden />This photo works, thank you.</p>}
      {task.check?.ok === false && <p role="status" className="rounded-lg bg-warn-soft p-3 text-warn">Could you take another one? {task.check.message}</p>}
      {error && <p role="alert" className="text-risk">{error}</p>}
      {error && pending.current ? <button type="button" className="btn-primary min-h-12 w-full" onClick={() => void upload()}>Try again</button> : (
        <label className={`${task.check?.ok ? "btn" : "btn-primary"} min-h-12 w-full cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand`}>
          <Camera size={20} aria-hidden />{state || (task.answered ? "Take another photo" : "Take a photo")}
          <input type="file" accept="image/*" className="sr-only" disabled={Boolean(state)} onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setState("Preparing…");
            preparePhoto(file).then((ready) => {
              pending.current = { id: crypto.randomUUID(), file: ready };
              return upload();
            }).catch((err: Error) => { setState(""); setError(err.message); });
          }} />
        </label>
      )}
    </div>
  );
}

function QuestionTask({ task, onView }: { task: Task; onView: (v: View) => void }) {
  const [editing, setEditing] = useState(false);
  const uploadId = useRef(crypto.randomUUID());
  if (task.answered && !editing)
    return (
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 font-medium text-brand"><CircleCheck size={20} aria-hidden />Answer saved</p>
        <button type="button" className="min-h-10 font-medium text-brand underline" onClick={() => setEditing(true)}>Add something</button>
      </div>
    );
  return (
    <ActionForm submit="Save answer" className="space-y-3" onSubmit={async (f) => {
      onView(await call<View>("POST", `/tasks/${task.id}/answer`, { upload: uploadId.current, text: String(f.get("text")) }));
      uploadId.current = crypto.randomUUID();
      setEditing(false);
    }}>
      <textarea name="text" aria-label={task.title} required rows={3} maxLength={2000} className="field text-base" onChange={() => (uploadId.current = crypto.randomUUID())} />
    </ActionForm>
  );
}

/** What a customer sees on their own phone. No account, and only the points they were asked about. */
export function CustomerPage() {
  const token = useRef(location.hash.slice(1)).current;
  const [intro, setIntro] = useState<{ company: string; phone: string; done: boolean }>();
  const [challenge, setChallenge] = useState("");
  const [view, setView] = useState<View>();
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    document.title = "Your solar or heat pump project";
    call<NonNullable<typeof intro>>("POST", "/open", { token }).then((i) => { setIntro(i); setDone(i.done); }, (e: Error) => setError(e.message));
  }, [token]);
  useEffect(() => {
    const confirmAgain = () => {
      setView(undefined);
      setChallenge("");
    };
    addEventListener("confirm-again", confirmAgain);
    return () => removeEventListener("confirm-again", confirmAgain);
  }, []);
  const checking = view?.tasks.some((t) => t.check?.ok === null) ?? false;
  useEffect(() => {
    if (!checking || done) return;
    const timer = setInterval(() => {
      call<View>("GET", "/request").then(setView, () => undefined); // tries again in three seconds
    }, 3000);
    return () => clearInterval(timer);
  }, [checking, done]);
  // After an hour, or with a new link, the code has to be confirmed again. Everything already sent stays saved.
  const sendCode = async () => setChallenge((await call<{ challenge: string }>("POST", "/code", { token })).challenge);

  const hasAny = view?.tasks.some((t) => t.answered) ?? false;
  const answered = view?.tasks.filter((t) => t.answered && t.check?.ok !== false).length ?? 0;
  return (
    <main className="mx-auto min-h-dvh max-w-lg space-y-6 bg-white p-6 text-base sm:my-8 sm:min-h-0 sm:rounded-2xl sm:p-8">
      {error ? <p role="alert">{error}</p> : !intro ? <p className="text-muted">Loading…</p> : done ? (
        <div className="space-y-4 py-10 text-center">
          <CircleCheck size={52} className="mx-auto text-brand" aria-hidden />
          <h1 className="text-2xl font-semibold">Thank you!</h1>
          <p>{intro.company} has received your answers. You can close this page.</p>
        </div>
      ) : !view ? (
        <>
          <p className="font-semibold text-brand">{intro.company}</p>
          <h1 className="text-2xl font-semibold">A few details are missing for your project</h1>
          <p>You can add them here, so nobody has to come back for them.</p>
          {!challenge ? (
            <ActionForm key="send" submit="Text me a code" onSubmit={sendCode}><p>First, we'll send a code to your phone number ending in {intro.phone.slice(-3)}.</p></ActionForm>
          ) : (
            <>
              <ActionForm key={challenge} submit="Continue" onSubmit={async (f) => setView(await call<View>("POST", "/verify", { token, challenge, code: String(f.get("code")) }))}>
                <CodeInput label="Enter the 6-digit code from the text message" />
              </ActionForm>
              <button type="button" className="min-h-10 font-medium text-brand underline" onClick={() => setChallenge("")}>I didn't get a code</button>
            </>
          )}
        </>
      ) : (
        <>
          <p className="font-semibold text-brand">{view.company}</p>
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold">What we still need</h1>
            {view.message && <p className="whitespace-pre-line">{view.message}</p>}
            <p className="text-muted">{answered} of {view.tasks.length} done</p>
          </div>
          <p className="rounded-lg bg-canvas p-3 text-sm">Please don't open a meter cabinet, climb on the roof or touch any wiring. If you can't do something safely, skip it.</p>
          <ol className="space-y-8">
            {view.tasks.map((t) => (
              <li key={t.id} className="space-y-3">
                <h2 className="text-lg font-semibold">{t.title}</h2>
                {t.instructions && <p>{t.instructions}</p>}
                {t.kind === "photo" ? <PhotoTask task={t} onView={setView} /> : <QuestionTask task={t} onView={setView} />}
              </li>
            ))}
          </ol>
          <div className="border-t border-line pt-6">
            <ActionForm submit={answered < view.tasks.length ? "Send what I have" : "Send everything"} onSubmit={async () => {
              if (!hasAny) throw new Error("Please add at least one photo or answer first");
              await call("POST", "/finish");
              setDone(true);
            }}><p className="text-sm text-muted">You can't change your answers after sending them.</p></ActionForm>
          </div>
        </>
      )}
    </main>
  );
}
