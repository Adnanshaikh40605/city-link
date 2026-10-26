export function levenshtein(a: string, b: string) {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  const prev = new Array(right.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= left.length; i += 1) {
    const curr = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= right.length; j += 1) prev[j] = curr[j];
  }
  return prev[right.length];
}

export function searchScore(query: string, ...fields: Array<string | null | undefined>) {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  let best = 0;
  for (const field of fields) {
    if (!field) continue;
    const value = field.toLowerCase();
    if (value === q) best = Math.max(best, 100);
    else if (value.startsWith(q)) best = Math.max(best, 86);
    else if (value.includes(q)) best = Math.max(best, 72);
    else {
      const tokens = value.split(/[\s._-]+/).filter(Boolean);
      for (const token of tokens) {
        const distance = levenshtein(q, token);
        const allowed = Math.max(1, Math.floor(token.length / 4));
        if (distance <= allowed) best = Math.max(best, 58 - distance * 6);
        if (token.startsWith(q) || q.startsWith(token)) best = Math.max(best, 50);
      }
      const distance = levenshtein(q, value.slice(0, Math.max(q.length, 12)));
      if (distance <= 2) best = Math.max(best, 44 - distance * 8);
    }
  }
  return best;
}
