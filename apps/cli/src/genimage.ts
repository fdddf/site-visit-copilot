/**
 * Generate a synthetic site-visit photo for a test case.
 *   pnpm genimage --out fixtures/generated/<name>.jpg --prompt "..." [--model gemini-3-pro-image]
 * The prompt is saved next to the image (<name>.prompt.txt) so every test photo is reproducible.
 */
import { writeFile } from "node:fs/promises";
import { gemini } from "@svc/core";
import { opt } from "./env.js";

const out = opt("out");
const prompt = opt("prompt");
const model = opt("model") ?? process.env.IMAGE_MODEL ?? "gemini-3-pro-image";
if (!out || !prompt) throw new Error("usage: --out <file.jpg> --prompt <text>");

const style =
  "Photorealistic smartphone photo taken by a solar installer during a home site visit in Germany. Natural light, slightly imperfect framing, no text overlays, no watermark.";
const res = await gemini().models.generateContent({
  model,
  contents: [{ role: "user", parts: [{ text: `${style}\n\n${prompt}` }] }],
  config: { responseModalities: ["IMAGE"] },
});
const img = res.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
if (!img?.data) throw new Error(`No image returned (finishReason=${res.candidates?.[0]?.finishReason})`);
await writeFile(out, Buffer.from(img.data, "base64"));
await writeFile(out.replace(/\.\w+$/, ".prompt.txt"), `model: ${model}\n\n${style}\n\n${prompt}\n`);
console.log(`${out} (${img.mimeType}, ${Math.round((img.data.length * 3) / 4 / 1024)} KB)`);
