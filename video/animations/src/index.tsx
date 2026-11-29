import type { ComponentType } from "react";
import { Composition, Folder, registerRoot, Sequence } from "remotion";
import { FPS, SceneContext, sceneIds, sceneOf, type Cut } from "./base";
import { Capture, CaptureShort, Check, Connect, Customer, Decide, Fills, Hook, Leave, Limits, Materials, Measure, Privacy, Risk, Talk } from "./footage";
import mcp from "./mcp.json";
import { Architecture, Close, Pipeline, Problem, Proof, Value, Wish, Workflow } from "./scenes";

const SCENES: Record<string, ComponentType> = {
  "01_hook": Hook, "02_problem": Problem, "02b_workflow": Workflow, "03_capture": Capture, "03_capture_short": CaptureShort, "04_check": Check, "05_talk": Talk,
  "06_leave": Leave, "07_fills": Fills, "07b_materials": Materials, "08_risk": Risk, "09_wish": Wish, "09b_measure": Measure, "10_decide": Decide, "11_customer": Customer,
  "12a_architecture": () => <Architecture />, "12a_architecture_short": () => <Architecture short />, "12_pipeline": Pipeline, "13_proof": Proof, "14_limits": Limits,
  "15_connect": () => <Connect mcp={mcp} />, "15b_privacy": Privacy, "16_value": Value, "17_close": Close,
};

// Built once: a component created while rendering would be remounted, and its animation would restart.
const cuts = (["5min", "2min"] as Cut[]).map((cut) => {
  let start = 0;
  const parts = sceneIds(cut).map((id) => {
    const Scene = SCENES[id];
    if (!Scene) throw new Error(`There is no scene for ${id}`);
    const timed = sceneOf(cut, id);
    const component = () => <SceneContext.Provider value={timed}><Scene /></SceneContext.Provider>;
    const part = { id: `${cut}-${id.replaceAll("_", "-")}`, component, start, frames: timed.frames };
    start += timed.frames;
    return part;
  });
  const film = () => <>{parts.map((p) => <Sequence key={p.id} from={p.start} durationInFrames={p.frames}><p.component /></Sequence>)}</>;
  return { cut, parts, film, frames: start };
});

registerRoot(() => (
  <>
    {cuts.map((c) => (
      <Folder key={c.cut} name={c.cut}>
        <Composition id={`film-${c.cut}`} component={c.film} durationInFrames={c.frames} fps={FPS} width={1920} height={1080} />
        {c.parts.map((p) => <Composition key={p.id} id={p.id} component={p.component} durationInFrames={p.frames} fps={FPS} width={1920} height={1080} />)}
      </Folder>
    ))}
  </>
));
