import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { AbsoluteFill, cancelRender, continueRender, delayRender, Easing, interpolate, staticFile, useCurrentFrame } from "remotion";
import timing from "./timing.json";

export const FPS = 30;
export const C = {
  ink: "#17211e", muted: "#56625e", line: "#b9c5be", brand: "#0d6455", soft: "#e1f0eb", side: "#12332c", canvas: "#f3f5f2",
  warn: "#8f4308", warnSoft: "#fdeedd", risk: "#a51d24", mint: "#8fe0c8",
};
export type Cut = "5min" | "2min";
type Timed = { frames: number; words: Array<{ text: string; start: number }> };
const scenes = timing as unknown as Record<Cut, Record<string, Timed>>;

export function sceneOf(cut: Cut, id: string): Timed {
  const scene = scenes[cut][id];
  if (!scene) throw new Error(`No voice-over for ${cut}/${id}. Run narrate.py and prepare.mjs.`);
  return scene;
}
/** In the order of the film. */
export const sceneIds = (cut: Cut) => Object.keys(scenes[cut]);
export const SceneContext = createContext<Timed>({ frames: 0, words: [] });

/** The frame at which a word is spoken. Fails if it's missing, or said more than once without saying which, so nothing appears at the wrong time unnoticed. */
export function useAt() {
  const { words } = useContext(SceneContext);
  return (word: string, nth?: number): number => {
    const plain = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
    const hits = words.filter((w) => plain(w.text) === plain(word));
    const hit = hits[(nth ?? 1) - 1];
    if (!hit) throw new Error(`"${word}" (${nth ?? 1}) isn't in the voice-over of this scene`);
    if (nth === undefined && hits.length > 1) throw new Error(`"${word}" is said ${hits.length} times: choose one`);
    return Math.round(hit.start * FPS);
  };
}

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const out = Easing.bezier(0.16, 1, 0.3, 1);
/** 0 → 1 from the given frame on. */
export const useIn = (from: number, length = 14) => interpolate(useCurrentFrame(), [from, from + length], [0, 1], { ...clamp, easing: out });

export function Reveal({ from, children, style, y = 28, length }: { from: number; children: ReactNode; style?: CSSProperties; y?: number; length?: number }) {
  const t = useIn(from, length);
  return <div style={{ ...style, opacity: t, translate: `0px ${(1 - t) * y}px` }}>{children}</div>;
}
export function Page({ children, dark = false }: { children: ReactNode; dark?: boolean }) {
  return (
    <AbsoluteFill style={{ background: dark ? C.side : C.canvas, color: dark ? "#fff" : C.ink, padding: 100, fontFamily: "'Avenir Next', 'Segoe UI', system-ui, sans-serif", fontSize: 40, lineHeight: 1.25 }}>
      {children}
    </AbsoluteFill>
  );
}
/** Says what a number or drawing is. Always visible, and large enough to read on a phone. */
export const Note = ({ children, dark = false }: { children: ReactNode; dark?: boolean }) => (
  <div style={{ position: "absolute", left: 100, right: 100, bottom: 56, fontSize: 32, fontWeight: 500, color: dark ? "#cfe3dc" : C.muted }}>{children}</div>
);
export const Title = ({ children }: { children: ReactNode }) => <div style={{ fontSize: 68, fontWeight: 600, letterSpacing: -1 }}>{children}</div>;

/** Shows one of our diagrams. Each group appears at its frame, and is outlined while it's being talked about. */
export function Diagram({ name, show, focus = [], hide = [], style }: {
  name: "architecture" | "workflow"; show: Record<string, number>; focus?: Array<{ id: string; from: number; to: number }>; hide?: string[]; style?: CSSProperties;
}) {
  const frame = useCurrentFrame();
  const [svg, setSvg] = useState("");
  const [handle] = useState(() => delayRender(`Loading ${name}`));
  useEffect(() => {
    fetch(staticFile(`${name}.svg`))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`${name}.svg is missing. Run prepare.mjs.`))))
      .then((text) => {
        for (const id of [...Object.keys(show), ...hide, ...focus.map((f) => f.id)])
          if (!text.includes(`<g id="${id}"`)) throw new Error(`${name}.svg has no group "${id}"`);
        setSvg(text);
        continueRender(handle);
      })
      .catch(cancelRender);
  }, [name, handle]);
  const css = [
    ...Object.entries(show).map(([id, from]) => {
      const t = interpolate(frame, [from, from + 14], [0, 1], { ...clamp, easing: out });
      return `#${id}{opacity:${t};transform:translateY(${(1 - t) * 18}px)}`;
    }),
    ...hide.map((id) => `#${id}{display:none}`),
    ...focus.map(({ id, from, to }) => {
      const t = interpolate(frame, [from, from + 8, to, to + 8], [0, 1, 1, 0], clamp);
      return t > 0 ? `#${id}>rect:first-of-type{stroke:#19a58b;stroke-width:${2 + t * 7}px}` : "";
    }),
  ].join("");
  return (
    <AbsoluteFill style={style}>
      <style>{css}</style>
      <div style={{ width: 1920, height: 1080 }} dangerouslySetInnerHTML={{ __html: svg }} />
    </AbsoluteFill>
  );
}
