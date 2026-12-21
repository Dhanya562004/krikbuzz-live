/**
 * Extract numeric tokens (integers and decimals) from arbitrary text.
 * Matches e.g. "12.3", "4", "200", "8.57".
 */
export function extractNumbers(text: string): string[] {
  const matches = text.match(/\d+(?:\.\d+)?/g);
  return matches ?? [];
}

function normalizeNumber(raw: string): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) return raw;
  // Normalize "6.0" vs "6" while keeping decimals like "12.3" intact.
  return String(num);
}

/**
 * Recursively collect every numeric value appearing in a structured facts/data object.
 */
export function collectAllowedNumbers(value: unknown, out = new Set<string>()): Set<string> {
  if (value === null || value === undefined) return out;
  if (typeof value === 'number' && Number.isFinite(value)) {
    out.add(normalizeNumber(String(value)));
    return out;
  }
  if (typeof value === 'string') {
    for (const token of extractNumbers(value)) {
      out.add(normalizeNumber(token));
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAllowedNumbers(item, out);
    return out;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectAllowedNumbers(v, out);
    }
  }
  return out;
}

/**
 * Returns true ONLY if every number in `text` exists in `sourceData`.
 */
export function allNumbersGrounded(text: string, sourceData: unknown): boolean {
  const claimed = extractNumbers(text);
  if (claimed.length === 0) return true;
  const allowed = collectAllowedNumbers(sourceData);
  return claimed.every((n) => allowed.has(normalizeNumber(n)));
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function isSingleLineMaxWords(text: string, maxWords: number): boolean {
  if (!text.trim()) return false;
  if (/[\r\n]/.test(text.trim())) return false;
  return countWords(text) <= maxWords;
}
