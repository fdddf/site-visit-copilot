import { ApiError, GoogleGenAI, ThinkingLevel } from "@google/genai";

let client: GoogleGenAI | undefined;

export function gemini(): GoogleGenAI {
  if (client) return client;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set (copy .env.example to .env)");
  client = new GoogleGenAI({ apiKey });
  return client;
}

export function requireModel(envVar: string): string {
  const m = process.env[envVar];
  if (!m) throw new Error(`${envVar} is not set. Run \`pnpm models\` to list available model ids.`);
  return m;
}

export type JsonCallResult = { json: unknown; inputTokens?: number; outputTokens?: number; latencyMs: number };

const RETRYABLE = new Set([429, 500, 502, 503, 504]);

/** One structured-output call with exponential backoff on rate limits and transient errors. */
export async function generateJson(opts: {
  model: string;
  parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
  schema: Record<string, unknown>;
  /** MINIMAL | LOW | MEDIUM | HIGH; omitted = model default */
  thinkingLevel?: string;
  maxRetries?: number;
}): Promise<JsonCallResult> {
  const maxRetries = opts.maxRetries ?? 5;
  for (let attempt = 0; ; attempt++) {
    const t0 = performance.now();
    try {
      const res = await gemini().models.generateContent({
        model: opts.model,
        contents: [{ role: "user", parts: opts.parts }],
        config: {
          responseMimeType: "application/json",
          responseJsonSchema: opts.schema,
          temperature: 0,
          ...(opts.thinkingLevel ? { thinkingConfig: { thinkingLevel: opts.thinkingLevel as ThinkingLevel } } : {}),
        },
      });
      const text = res.text;
      if (!text) throw new Error(`Empty response (finishReason=${res.candidates?.[0]?.finishReason ?? "?"})`);
      return {
        json: JSON.parse(text),
        inputTokens: res.usageMetadata?.promptTokenCount,
        outputTokens: res.usageMetadata?.candidatesTokenCount,
        latencyMs: Math.round(performance.now() - t0),
      };
    } catch (err) {
      const status = err instanceof ApiError ? err.status : undefined;
      const retryable = status === undefined ? err instanceof SyntaxError : RETRYABLE.has(status);
      if (!retryable || attempt >= maxRetries) throw err;
      const delay = Math.min(30_000, 1000 * 2 ** attempt) * (0.5 + Math.random());
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}
