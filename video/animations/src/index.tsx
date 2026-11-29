import type { ComponentType } from "react";
import { Composition, registerRoot } from "remotion";
import { FPS, SceneContext, sceneOf, type Cut } from "./base";
import { Architecture, Close, Pipeline, Problem, Proof, Value, Wish, Workflow } from "./scenes";

const SCENES: Array<{ cut: Cut; id: string; scene: ComponentType }> = [
  { cut: "5min", id: "02_problem", scene: Problem }, { cut: "5min", id: "02b_workflow", scene: Workflow },
  { cut: "5min", id: "09_wish", scene: Wish }, { cut: "5min", id: "12a_architecture", scene: () => <Architecture /> },
  { cut: "5min", id: "12_pipeline", scene: Pipeline }, { cut: "5min", id: "13_proof", scene: Proof },
  { cut: "5min", id: "16_value", scene: Value }, { cut: "5min", id: "17_close", scene: Close },
  { cut: "2min", id: "09_wish", scene: Wish }, { cut: "2min", id: "12a_architecture_short", scene: () => <Architecture short /> },
  { cut: "2min", id: "12_pipeline", scene: Pipeline }, { cut: "2min", id: "13_proof", scene: Proof }, { cut: "2min", id: "17_close", scene: Close },
];

// Built once: a component created while rendering would be remounted, and its animation would restart.
const COMPOSITIONS = SCENES.map(({ cut, id, scene: Scene }) => {
  const timed = sceneOf(cut, id);
  const Timed = () => <SceneContext.Provider value={timed}><Scene /></SceneContext.Provider>;
  return { id: `${cut}-${id.replaceAll("_", "-")}`, component: Timed, durationInFrames: timed.frames };
});

registerRoot(() => <>{COMPOSITIONS.map((c) => <Composition key={c.id} {...c} fps={FPS} width={1920} height={1080} />)}</>);
