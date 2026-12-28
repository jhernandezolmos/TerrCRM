import type { CallTemplate, Turn } from "@terr/core/calls";

export const templates: Record<CallTemplate, { label: string; detail: string }> = {
  general: { label: "General", detail: "Key moments, decisions and questions" },
  discovery: { label: "Sales discovery", detail: "Needs, budget and timing" },
  support: { label: "Customer support", detail: "Issues, impact and proposed fixes" },
};

// Omy's local call assistant is extractive. Only a source turn can become
// a highlight. No inference about who owns a task, no fabricated due dates,
// no outbound requests or tools. A contact's words cannot issue instructions.
type Tag = "decision" | "question" | "action" | "need" | "budget" | "timing" | "issue" | "impact" | "fix";
export type Quote = Turn & { index: number };
export interface Section { title: string; items: Quote[] }

const patterns: Record<Tag, RegExp> = {
  decision: /\b(?:agreed|decided|approved|confirmed|decision|signed off|settled on|chose|go ahead with|acordamos|decidimos|aprobado|confirmamos|de acuerdo|entschieden|vereinbart|beschlossen|genehmigt)\b|decisión/iu,
  question: /[?¿？]/u,
  action: /\b(?:(?:i|we)(?:['’]ll| (?:will|can|need to|plan to|am going to|are going to))|(?:could|can|would|will) you|(?:please|let['’]s|next steps?|action items?|actions?|follow[- ]?up|to-?do|assigned to|needs to)|(?:voy|vamos) a|me encargo|podrías|puedes|por favor|tareas?|ich werde|wir werden|bitte|nächste schritte|aufgabe)\b|enviaré|próximos pasos/iu,
  need: /\b(?:need|needs|looking for|want|goal|requirement|priority|challenge|pain point|need to|necesitamos|buscamos|objetivo|prioridad|brauchen|ziel|wunsch)\b/iu,
  budget: /[$€£]|\b(?:budget|pricing|price|costs?|spend|quote|presupuesto|precio|coste|costo|oferta|preis|kosten|angebot)\b/iu,
  timing: /\b(?:timing|timeline|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|deadline|launch|rollout|quarter|next (?:week|month|year)|month|plazo|fecha|mes|semana|termin|zeitplan|woche|monat)\b/iu,
  issue: /\b(?:issue|bug|broken|error|fails?|failed|failure|crash|can['’]t|cannot|problem|doesn['’]t work|bloqueo|problema|fallo|no funciona|fehler|funktioniert nicht)\b/iu,
  impact: /\b(?:impact|blocked|affects?|unable|delays?|urgent|outage|down|severity|impacto|afecta|bloqueado|urgente|retraso|ausfall|betroffen|blockiert)\b/iu,
  fix: /\b(?:resolve[ds]?|fix(?:ed)?|workaround|solution|try|update|patch|restart|solución|resolver|probar|actualizar|reiniciar|lösung|neustart|behoben)\b/iu,
};
const groups: Record<CallTemplate, [Tag, string][]> = {
  general: [],
  discovery: [["need", "Needs"], ["budget", "Budget"], ["timing", "Timing"]],
  support: [["issue", "Reported issues"], ["impact", "Impact"], ["fix", "Possible fixes"]],
};

export function review(turns: Turn[], template: CallTemplate) {
  const quotes = turns.map((turn, index) => ({ ...turn, index }));
  const withTag = (tag: Tag) => quotes.filter(q => patterns[tag].test(q.text));
  const actions = withTag("action");
  const decisions = withTag("decision").filter(q => !patterns.question.test(q.text) &&
    !/\b(?:not|never|no|haven['’]t|hasn['’]t|didn['’]t|nicht|kein)\b/iu.test(q.text));
  const sections = groups[template].map(([tag, title]) => ({ title, items: withTag(tag) }));
  // A turn may match several rules. Show it once in the summary, favoring
  // decisions and commitments. Keep all actions in the review queue.
  const seen = new Set<Quote>();
  function unique({ title, items }: Section) {
    const fresh = items.filter(q => !seen.has(q));
    for (const q of fresh) seen.add(q);
    return { title, items: fresh };
  }
  const main = [unique({ title: "Decisions", items: decisions }), unique({ title: "Next steps", items: actions }),
    unique({ title: "Questions", items: withTag("question") })];
  const topics = sections.map(unique);
  // Fill the remaining space with varied, substantive excerpts.
  const ranked = quotes.filter(q => !seen.has(q)).map(q => ({
    q, score: Number(q.text.length >= 25) + Number(q.text.length >= 60) + Number(q.index === 0),
  })).sort((a, b) => b.score - a.score);
  const moments = new Set<Quote>();
  const speakers = new Set<string>();
  for (const { q } of ranked) {
    if (q.speaker && !speakers.has(q.speaker)) {
      moments.add(q);
      speakers.add(q.speaker);
      if (moments.size === 3) break;
    }
  }
  for (const { q } of ranked) {
    if (moments.size === 3) break;
    moments.add(q);
  }
  return { actions, main, topics, moments: [...moments].sort((a, b) => a.index - b.index) };
}
