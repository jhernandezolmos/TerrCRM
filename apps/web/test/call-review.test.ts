import { describe, expect, it } from "vitest";
import { parseTranscript } from "@terr/core/calls";
import { review } from "../src/pages/calls/omy.js";

describe("Omy local call review", () => {
  it("only cites the original turn and skips negative decisions", () => {
    const source = parseTranscript("Jo: Hello!\n00:03 Eva: We agreed to pilot in July.\nSam: We have not approved expansion.\nDoes it work?\nJo: I’ll send the plan.").turns!;
    const out = review(source, "general");
    expect(out.main[0]!.items).toEqual([{ ...source[1], index: 1 }]);
    expect(out.main[2]!.items).toEqual([{ ...source[3], index: 3 }]);
    expect(out.actions).toEqual([{ ...source[4], index: 4 }]);
    for (const { index, ...quote } of out.moments) expect(quote).toEqual(source[index]);
    const all = [...out.main.flatMap(s => s.items), ...out.moments].map(q => q.index);
    expect(new Set(all).size).toBe(all.length);
  });
  it("changes topics with the template and finds multilingual follow-ups", () => {
    const source = parseTranscript("Ana: Necesitamos un plan.\nJo: Budget is set.\n00:24 Max: Ich werde das Angebot senden.\nAna: Me encargo del envío.\nAna: El plazo está abierto.\nMika: Error on restart.").turns!;
    const out = review(source, "discovery");
    expect(out.topics.map(s => s.items[0]?.index)).toEqual([0, 1, 4]);
    expect(out.actions.map(q => q.index)).toEqual([2, 3]);
    expect(review(source, "support").topics[0]?.items[0]?.index).toBe(5);
  });
  it("does not invent actions or decisions for a quiet conversation", () => {
    const out = review(parseTranscript("Good morning").turns!, "general");
    expect(out.moments).toHaveLength(1);
    expect(out.main.every(s => !s.items.length)).toBe(true);
    expect(out.actions).toEqual([]);
  });
});
