/** Lists the Gemini model ids this API key can call, so STAGE1_MODEL can be set to an exact id. */
import { gemini } from "@svc/core";
import "./env.js";

const pager = await gemini().models.list();
for await (const m of pager) {
  if (m.supportedActions?.includes("generateContent")) console.log(`${(m.name ?? "").replace(/^models\//, "").padEnd(40)} ${m.displayName ?? ""}`);
}
