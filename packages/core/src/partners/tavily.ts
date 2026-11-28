/**
 * Looks up public rules for a flag. Only these fixed, generic queries ever leave the server:
 * no customer data, no model output, no free text.
 */
const QUERIES: Record<string, string> = {
  asbestos_suspected: "Asbest Wellasbest Dach Photovoltaik Montage verboten TRGS 519 Gefahrstoffverordnung",
  old_meter_cabinet: "Zählerschrank Erneuerung Pflicht Photovoltaik Wärmepumpe VDE-AR-N 4100",
  screw_in_fuses: "Schraubsicherungen Zählerschrank Austausch Pflicht Photovoltaik VDE-AR-N 4100",
  no_free_meter_space: "Zählerschrank freier Zählerplatz Photovoltaik Wärmepumpe Anforderungen VDE-AR-N 4100",
  main_fuse_hidden: "Hausanschluss Hauptsicherung Wärmepumpe Wallbox Anmeldung Netzbetreiber Leistung",
  tight_outdoor_space: "Wärmepumpe Außeneinheit Abstand Nachbar TA Lärm Grenzabstand",
};

export const tavilyConfigured = () => Boolean(process.env.TAVILY_API_KEY);
export const hasRuleLookup = (flagType: string) => Object.hasOwn(QUERIES, flagType);

export type RuleSource = { title: string; url: string; excerpt: string };

export async function lookupRules(flagType: string): Promise<RuleSource[]> {
  if (!hasRuleLookup(flagType)) throw new Error("No rule lookup for this flag");
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.TAVILY_API_KEY ?? ""}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: QUERIES[flagType], max_results: 4, search_depth: "basic" }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Tavily search failed (${res.status})`);
  const json = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
  return (json.results ?? []).flatMap((r) =>
    r.url && /^https?:\/\//.test(r.url) ? [{ title: r.title || r.url, url: r.url, excerpt: (r.content ?? "").slice(0, 300) }] : [],
  );
}
