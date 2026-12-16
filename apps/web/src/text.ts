/** Only same-app paths: `next` comes from the address bar, so never follow it off-site. */
export function safeNext(next: string | null): string {
  if (!next || /[\t\r\n]/.test(next) || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  return next;
}

/** Up to two letters for an avatar: first and last word, or the first two letters of one word. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0]![0], parts[parts.length - 1]![0]] : [parts[0]?.[0], parts[0]?.[1]];
  return letters.filter(Boolean).join("").toUpperCase() || "?";
}
