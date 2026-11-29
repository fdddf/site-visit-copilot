import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { C, Diagram, Note, Page, Reveal, Title, useAt, useIn } from "./base";

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

// ---- 02_problem
const PILE = ["Photo", "Voice note", "Photo", "Meter reading", "Photo", "Gas bill", "Photo", "Measurement", "Photo", "Checklist", "Photo", "Notes", "Photo", "Checklist"];
export function Problem() {
  const at = useAt();
  const frame = useCurrentFrame();
  const start = at("Every", 1);
  return (
    <Page>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 760px", gap: 80, height: "100%", alignItems: "center" }}>
        <div style={{ fontSize: 88, fontWeight: 600, letterSpacing: -2, lineHeight: 1.12 }}>
          <Reveal from={at("energy")}><span style={{ color: C.muted }}>Not short of customers.</span></Reveal>
          <Reveal from={at("It's")} style={{ color: C.brand, marginTop: 24 }}>Short of installer time.</Reveal>
          <div style={{ fontSize: 50, fontWeight: 500, letterSpacing: 0, marginTop: 70, lineHeight: 1.4 }}>
            <Reveal from={at("second")}>Every second visit</Reveal>
            <Reveal from={at("hour")}>Every hour of copying notes</Reveal>
            <Reveal from={at("not")} style={{ color: C.warn, fontWeight: 600 }}>is time not spent installing.</Reveal>
          </div>
        </div>
        <div style={{ position: "relative", height: 800 }}>
          {PILE.map((label, i) => {
            const from = start - 30 + i * 9;
            const t = interpolate(frame, [from, from + 12], [0, 1], clamp);
            return (
              <div key={i} style={{
                position: "absolute", left: 60 + ((i * 137) % 230), top: 640 - i * 46, width: 400, height: 120, opacity: t,
                translate: `0px ${(1 - t) * -160}px`, rotate: `${((i * 53) % 13) - 6}deg`, background: "#fff", border: `3px solid ${C.line}`, borderRadius: 18,
                padding: "30px 34px", boxSizing: "border-box", fontSize: 40, fontWeight: 500, boxShadow: "0 8px 22px rgb(18 51 44 / 0.10)",
              }}>{label}</div>
            );
          })}
        </div>
      </div>
    </Page>
  );
}

// ---- 02b_workflow
export function Workflow() {
  const at = useAt();
  const plan = at("plans") - 12, app = at("app"), check = at("Gemini"), ask = at("If"), worker = at("worker"), customer = at("customer"), approve = at("planner"), end = at("Get");
  const closing = useIn(end, 16);
  return (
    <AbsoluteFill style={{ background: C.canvas }}>
      <Diagram name="workflow" hide={["footer"]} style={{ opacity: 1 - closing * 0.88 }}
        show={{ "step-plan": plan, "step-capture": app, "step-leave": app + 14, "step-check": check, "step-decide": ask - 10, "step-ask": ask, "step-worker": worker, "step-customer": customer, "step-approve": approve }}
        focus={[
          { id: "box-plan", from: plan, to: app }, { id: "box-capture", from: app, to: check }, { id: "box-check", from: check, to: ask },
          { id: "box-ask", from: ask, to: approve }, { id: "box-approve", from: approve, to: end },
        ]} />
      <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: "'Avenir Next', system-ui, sans-serif", fontSize: 124, fontWeight: 600, letterSpacing: -3, color: C.brand, opacity: closing, scale: String(0.96 + closing * 0.04) }}>
        Get it right on the first visit
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

// ---- 09_wish: the quotes are from Reonic's fictional transcript 2 (segments 272–275).
const TALK = [
  { who: "Family", text: "We don't have an electric car." }, { who: "Consultant", text: "Is one coming?" },
  { who: "Family", text: "Maybe. Not right now." }, { who: "Consultant", text: "I'll put a wallbox in anyway." },
];
export function Wish() {
  const at = useAt();
  const pitch = at("sales"), final = at("Your", 1);
  const closing = useIn(final, 14);
  const highlighted = useIn(pitch, 10);
  const checks = [
    { from: at("code"), question: "Who suggested it?", answer: "Consultant" },
    { from: at("customer"), question: "Did the customer ask for it?", answer: "No" },
    { from: at("clearly"), question: "Did they clearly agree?", answer: "No" },
  ];
  return (
    <Page>
      <div style={{ display: "grid", gridTemplateColumns: "900px 1fr", gap: 70, opacity: 1 - closing }}>
        <div style={{ display: "grid", gap: 14, alignContent: "start" }}>
          <Title>What was said</Title>
          {TALK.map((line, i) => {
            const isConsultant = line.who === "Consultant";
            const isPitch = i === TALK.length - 1;
            return (
              <Reveal key={i} from={i * 9} style={{ justifySelf: isConsultant ? "end" : "start" }}>
                <div style={{ fontSize: 30, fontWeight: 600, color: C.muted, margin: "0 8px 4px", textAlign: isConsultant ? "right" : "left" }}>{line.who}</div>
                <div style={{
                  background: isConsultant ? C.side : "#fff", color: isConsultant ? "#fff" : C.ink, borderRadius: 26, padding: "16px 32px", fontSize: 44, fontWeight: 500,
                  border: `5px solid ${isPitch && highlighted > 0.5 ? "#e08a3c" : isConsultant ? C.side : C.line}`,
                }}>{line.text}</div>
              </Reveal>
            );
          })}
          <Reveal from={pitch} style={{ justifySelf: "end", color: C.warn, fontSize: 46, fontWeight: 600 }}>A sales pitch, not a wish</Reveal>
        </div>
        <div style={{ display: "grid", gap: 34, alignContent: "start" }}>
          <Title>What gets checked</Title>
          {checks.map((c) => (
            <Reveal key={c.question} from={c.from} style={{ borderBottom: `3px solid ${C.line}`, paddingBottom: 24 }}>
              <div style={{ fontSize: 42 }}>{c.question}</div>
              <div style={{ fontSize: 56, fontWeight: 600, color: C.warn }}>{c.answer}</div>
            </Reveal>
          ))}
          <Reveal from={at("agree")} style={{ background: C.soft, color: C.brand, borderRadius: 22, padding: "26px 34px", fontSize: 50, fontWeight: 600 }}>Not recorded as a wish</Reveal>
        </div>
      </div>
      <AbsoluteFill style={{ opacity: closing, justifyContent: "center", padding: 130, fontSize: 112, fontWeight: 600, letterSpacing: -3, lineHeight: 1.12, color: C.side }}>
        <div>Never put words in your <span style={{ color: C.brand }}>customer's mouth.</span></div>
      </AbsoluteFill>
      <Note>Illustration with quotes from a fictional conversation (Fischer test visit)</Note>
    </Page>
  );
}

// ---- 12a_architecture
export function Architecture({ short = false }: { short?: boolean }) {
  const at = useAt();
  const names = ["Gemini", "Gradium", "Vonage", "ClickHouse", "Tavily"] as const;
  const apps = short ? 0 : at("iPhone");
  const cloud = short ? 0 : at("service");
  const first = at("Gemini");
  const last = short ? at("Our", 2) : at("And", 3);
  const end = 100_000;
  return (
    <AbsoluteFill style={{ background: C.canvas }}>
      <Diagram name="architecture"
        show={{
          "label-people": apps, "box-phone": apps, "box-planner": short ? 4 : at("planner"), "box-customer": short ? 8 : at("customer"), "box-software": short ? 12 : cloud,
          cloud, "box-server": cloud + 4, "box-pipeline": cloud + 10, "box-data": cloud + 16, "wire-apps": cloud + 8, "wire-inside": cloud + 18,
          "label-partners": first - 6, "wire-partners": first - 4, "wire-live": at("Gradium") + 10,
          ...Object.fromEntries(names.flatMap((n) => [[`box-${n.toLowerCase()}`, at(n)], [`wire-${n.toLowerCase()}`, at(n) + 4]])),
        }}
        focus={[
          ...names.map((n, i) => ({ id: `box-${n.toLowerCase()}`, from: at(n), to: names[i + 1] ? at(names[i + 1]!) : last })),
          { id: "box-server", from: last, to: end },
        ]} />
    </AbsoluteFill>
  );
}

// ---- 12_pipeline
export function Pipeline() {
  const at = useAt();
  const second = at("second"), final = at("model");
  const steps = [
    { from: at("Gemini"), title: "One photo, one call", lines: [[at("separately"), "Each photo on its own"], [at("findings"), "Findings stay with their photo"]], by: "Gemini 4 Hydrogen" },
    { from: at("It", 2), title: "Who said what?", lines: [[at("speakers"), "Tells speakers apart"], [at("documents"), "Reads documents"]], by: "Gemini 4 Hydrogen" },
    { from: at("Then"), title: "Code takes over", lines: [[at("quote"), "Every quote is checked"], [at("conditions"), "Checklist conditions"], [at("rules"), "Our rules"]], by: "Tested TypeScript" },
    { from: second - 14, title: "Second AI check", lines: [[at("reject"), "Can reject an answer"], [at("never"), "Can never change one"]], by: "Every choice it fills in" },
  ] as const;
  const closing = useIn(final - 4, 12);
  return (
    <Page>
      <div style={{ opacity: 1 - closing }}>
        <Reveal from={0}><Title>Not one giant prompt</Title></Reveal>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 30, marginTop: 80 }}>
          {steps.map((s, i) => {
            const isCode = i === 2;
            return (
              <Reveal key={s.title} from={s.from} style={{ background: isCode ? C.side : "#fff", color: isCode ? "#fff" : C.ink, border: `3px solid ${isCode ? C.side : C.line}`, borderRadius: 26, padding: 34, height: 620, boxSizing: "border-box", display: "flex", flexDirection: "column" }}>
                <div style={{ fontSize: 48, fontWeight: 600, lineHeight: 1.1, minHeight: 112 }}>{s.title}</div>
                <div style={{ display: "grid", gap: 26, marginTop: 34, fontSize: 38, lineHeight: 1.2 }}>
                  {s.lines.map(([from, text]) => <Reveal key={text} from={from}>{text}</Reveal>)}
                </div>
                <div style={{ marginTop: "auto", fontSize: 30, fontWeight: 600, color: isCode ? C.mint : C.brand }}>{s.by}</div>
              </Reveal>
            );
          })}
        </div>
      </div>
      <AbsoluteFill style={{ background: C.side, color: "#fff", opacity: closing, justifyContent: "center", padding: 130, fontSize: 140, fontWeight: 600, letterSpacing: -4, lineHeight: 1.15 }}>
        <div>
          <Reveal from={final}>The model proposes.</Reveal>
          <Reveal from={at("Code", 2)} style={{ color: C.mint }}>Code decides.</Reveal>
        </div>
      </AbsoluteFill>
    </Page>
  );
}

// ---- 13_proof
function Score({ from, value, total, label }: { from: number; value: number; total: number; label: string }) {
  const t = useIn(from, 24);
  return (
    <Reveal from={from}>
      <div style={{ fontSize: 150, fontWeight: 600, letterSpacing: -5, lineHeight: 1, color: C.brand, fontVariantNumeric: "tabular-nums" }}>
        {Math.round(t * value)}<span style={{ fontSize: 76, color: C.muted, letterSpacing: -1 }}> / {total}</span>
      </div>
      <div style={{ fontSize: 46, fontWeight: 500, marginTop: 18 }}>{label}</div>
    </Reveal>
  );
}
export function Proof() {
  const at = useAt();
  const hard = at("Then"), first = at("First");
  const second = useIn(hard, 14);
  return (
    <Page>
      <div style={{ opacity: 1 - second }}>
        <Title>Three development visits</Title>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 60, marginTop: 130 }}>
          <Score from={at("fifty-one")} value={51} total={53} label="answers" />
          <Score from={at("thirty-one")} value={31} total={31} label="photo slots" />
          <Score from={at("eight")} value={8} total={8} label="expected risks" />
        </div>
        <Reveal from={at("risks")} style={{ marginTop: 110, color: C.warn, fontSize: 50, fontWeight: 600 }}>1 wrong fill, shown on our Quality page</Reveal>
        <Note>Also used for tuning. A regression test, not an accuracy score.</Note>
      </div>
      <AbsoluteFill style={{ opacity: second, padding: 100 }}>
        <div>
          <Title>The harder test</Title>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 70, marginTop: 70 }}>
            <div style={{ display: "grid", gap: 34, alignContent: "start", fontSize: 50, fontWeight: 500 }}>
              <Reveal from={at("two")}>1. Two new conversations</Reveal>
              <Reveal from={at("expected", 2)}>2. Expected answers saved
                <div style={{ fontFamily: "Menlo, monospace", fontSize: 36, color: C.brand, marginTop: 12 }}>commit f571bf5</div>
              </Reveal>
              <Reveal from={at("before")}>3. Then the model saw them</Reveal>
            </div>
            <div>
              <Reveal from={first} style={{ fontSize: 56, fontWeight: 600 }}>First run</Reveal>
              <Reveal from={at("Thirteen", 1)} style={{ fontSize: 280, fontWeight: 600, letterSpacing: -10, lineHeight: 1.1, color: C.brand, whiteSpace: "nowrap" }}>13 / 13</Reveal>
            </div>
          </div>
        </div>
        <Note>Two short conversations we wrote ourselves. Reruns after rule changes are no longer blind.</Note>
      </AbsoluteFill>
    </Page>
  );
}

// ---- 16_value
export function Value() {
  const at = useAt();
  const result = at("ten");
  const part = (from: number, big: string, small: string) => (
    <Reveal from={from}>
      <div style={{ fontSize: 170, fontWeight: 600, letterSpacing: -5, lineHeight: 1 }}>{big}</div>
      <div style={{ fontSize: 46, fontWeight: 500, color: "#cfe3dc", marginTop: 14 }}>{small}</div>
    </Reveal>
  );
  return (
    <Page dark>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 70, marginTop: 40 }}>
        {part(at("thirty"), "30", "minutes saved per visit")}
        <Reveal from={at("at")} style={{ fontSize: 120, color: C.mint, lineHeight: 1.4 }}>×</Reveal>
        {part(at("twenty"), "20", "visits a week")}
      </div>
      <Reveal from={result} style={{ marginTop: 90, fontSize: 210, fontWeight: 600, letterSpacing: -7, lineHeight: 1, color: C.mint }}>10 hours back</Reveal>
      <div style={{ display: "flex", gap: 50, marginTop: 34, fontSize: 60, fontWeight: 600 }}>
        <Reveal from={at("Every")}>Every week.</Reveal>
        <Reveal from={at("more")} style={{ fontWeight: 500 }}>More than a full working day.</Reveal>
      </div>
      <Note dark>Example calculation, not a measured result</Note>
    </Page>
  );
}

// ---- 17_close
const PARTNERS = ["Gemini", "Gradium", "Vonage", "ClickHouse", "Tavily"];
export function Close() {
  const at = useAt();
  const name = at("Site");
  const closing = useIn(name - 4, 14);
  return (
    <Page dark>
      <div style={{ opacity: 1 - closing, display: "grid", gap: 30, alignContent: "center", height: "100%", fontSize: 112, fontWeight: 600, letterSpacing: -3 }}>
        <Reveal from={at("native")}>Native iPhone app</Reveal>
        <Reveal from={at("live")}>Live cloud service</Reveal>
        <Reveal from={at("public")}>Public code</Reveal>
      </div>
      <AbsoluteFill style={{ opacity: closing, padding: 100, justifyContent: "center" }}>
        <div style={{ fontSize: 138, fontWeight: 600, letterSpacing: -4, lineHeight: 1.1 }}>Site Visit Copilot</div>
        <Reveal from={at("Get")} style={{ fontSize: 76, fontWeight: 500, color: C.mint, marginTop: 24 }}>Get it right on the first visit</Reveal>
        <Reveal from={at("Get") + 14} style={{ marginTop: 100, fontSize: 48, fontWeight: 600 }}>{PARTNERS.join("  ·  ")}</Reveal>
        <Reveal from={at("Get") + 22} style={{ marginTop: 22, fontSize: 38, color: "#cfe3dc" }}>
          Security scan: Aikido. Runs on Google Cloud.<br />github.com/fdddf/site-visit-copilot
        </Reveal>
      </AbsoluteFill>
    </Page>
  );
}
