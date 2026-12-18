import type { Part } from '@/lib/opencode/model';

const lineages = new WeakMap<Part | Part[], object>();

export function isPartAppend(previous: Part | Part[], next: Part | Part[]) {
  const key = lineages.get(previous);
  return key !== undefined && key === lineages.get(next);
}
