// Exact tokens, preserving punctuation and whitespace. A readable difference is
// evidence to review, never a semantic claim that two decisions contradict.
export type Delta = { kind: 'equal' | 'removed' | 'added'; value: string };
export function compare(before: string, after: string): Delta[] {
  const tokenize = (s: string) =>
    s.trim().match(/[\p{L}\p{N}\p{M}_]+|\s+|[^\p{L}\p{N}\p{M}_\s]/gu) ?? [];
  const a = tokenize(before),
    b = tokenize(after);
  if (a.length > 650 || b.length > 650) throw Error('Decision too long.');
  const counts = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      counts[i]![j] =
        a[i] === b[j] ? 1 + counts[i + 1]![j + 1]! : Math.max(counts[i + 1]![j]!, counts[i]![j + 1]!);
    }
  const parts: Delta[] = [];
  function append(kind: Delta['kind'], value: string) {
    const last = parts.at(-1);
    if (last?.kind === kind) last.value += value;
    else parts.push({ kind, value });
  }
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      append('equal', a[i++]!);
      j++;
    } else if (i === a.length || (j < b.length && counts[i]![j + 1]! > counts[i + 1]![j]!))
      append('added', b[j++]!);
    else append('removed', a[i++]!);
  }
  return parts;
}
