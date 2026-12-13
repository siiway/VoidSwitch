export function upstreamScore(query: string, fields: string[]): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const values = fields.filter(Boolean).map((s) => s.toLowerCase());
  if (values.includes(q)) return 0;
  if (values.some((s) => s.startsWith(q))) return 1;
  const terms = q.split(/\s+/);
  const words = values.flatMap((s) => s.split(/[^\p{L}\p{N}]+/u));
  if (terms.every((term) => values.includes(term) || words.includes(term))) return 2;
  if (terms.every((term) => values.some((s) => s.includes(term)))) return 3;
  return Infinity;
}
