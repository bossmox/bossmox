/* Numbers, sizes and times in words. */

export const count = (n) => ["No things", "One thing", "Two things", "Three things"][n] ?? `${n} things`;

export function ago(t) {
  const s = Math.max(0, Math.round(Date.now() / 1000 - (t ?? 0)));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hr ago`;
  return when(t);
}

export const when = (t) => (t ? new Date(t * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Time not recorded");

// Always a number, whatever arrives: the result goes straight into the page (CodeQL #2).
export const sizeWords = (raw) => sizeText(Number(raw));

const sizeText = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10} TB` : n > 0 && n < 0.1 ? "under 0.1 GB" : `${n >= 10 ? Math.round(n) : n} GB`);

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
