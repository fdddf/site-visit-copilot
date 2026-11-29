import { useEffect, useRef, useState } from "react";
import { Mic, Play, Users } from "lucide-react";
import { api, type Asset, type Spoken } from "./api.ts";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export const isRecording = (a: Asset) => a.kind === "conversation" || a.kind === "voice";

/** Listening and reading belong together: click a sentence to hear it, and follow along while it plays. */
function Recording({ visitId, asset, version }: { visitId: string; asset: Asset; version: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [segments, setSegments] = useState<Spoken[]>();
  const [error, setError] = useState("");
  const [time, setTime] = useState(-1);
  useEffect(() => {
    if (!asset.read) return;
    let active = true;
    api.transcript(visitId, asset.id).then((r) => active && (setSegments(r.segments), setError("")), (e: Error) => active && setError(e.message));
    return () => void (active = false);
  }, [visitId, asset.id, asset.read, version]); // the speakers' roles arrive with the analysis
  const playing = segments?.findLastIndex((s) => s.timeSeconds <= time) ?? -1;
  const playFrom = (seconds: number) => {
    if (!audio.current) return;
    audio.current.currentTime = seconds;
    void audio.current.play().catch(() => setError("This recording can't be played in this browser"));
  };
  const Icon = asset.kind === "conversation" ? Users : Mic;
  return (
    <section className="space-y-4 border-b border-line pb-8 last:border-0">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Icon size={20} className="text-brand" aria-hidden />{asset.kind === "conversation" ? "Conversation" : "Voice note"}</h2>
        <p className="text-sm text-muted">
          {new Date(asset.capturedAt).toLocaleString()}
          {asset.consent && `. Agreement confirmed by ${asset.consent.confirmedBy}.`}
        </p>
      </div>
      <audio ref={audio} controls preload="metadata" src={api.assetUrl(visitId, asset.id)} className="h-10 w-full" aria-label={asset.kind === "conversation" ? "Conversation" : "Voice note"}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)} onEnded={() => setTime(-1)} onError={() => setError("This recording can't be loaded")} />
      {error && <p role="alert" className="text-sm text-risk">{error}</p>}
      {!asset.read ? <p className="text-muted">Turning speech into text…</p> : !segments ? !error && <p className="text-muted">Loading the text…</p>
        : segments.length === 0 ? <p className="text-muted">No speech was recognised.</p> : (
          <ol>
            {segments.map((s, i) => (
              <li key={i}>
                <button type="button" onClick={() => playFrom(s.timeSeconds)} aria-current={i === playing ? "true" : undefined}
                  className="group grid w-full grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 rounded-lg px-2 py-2 text-left hover:bg-white aria-[current=true]:bg-brand-soft">
                  <span className="flex items-center gap-1 self-start pt-0.5 text-sm text-muted tabular-nums">
                    <Play size={12} className="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden />{clock(s.timeSeconds)}
                  </span>
                  <span>
                    {asset.kind === "conversation" && segments[i - 1]?.speaker !== s.speaker && (
                      <strong className="block text-sm first-letter:uppercase">{s.role && s.role !== "other" ? `${s.role.replace("_", " ")} (${s.speaker})` : s.speaker}</strong>
                    )}
                    {s.text}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
    </section>
  );
}

export function Recordings({ visitId, assets, version }: { visitId: string; assets: Asset[]; version: string }) {
  const list = assets.filter(isRecording);
  return (
    <div className="max-w-3xl space-y-8">
      {list.map((a) => <Recording key={a.id} visitId={visitId} asset={a} version={version} />)}
      {list.length === 0 && <p className="text-muted">There are no recordings. Voice notes and conversations from the phone appear here. You can also add recordings under Materials.</p>}
    </div>
  );
}
