const CANONICAL = new Set<string>([
  '',
  '.', '..', '...',
  'you',
  'bye',
  'okay',
  'yeah',
  'yes',
  'no',
  'music',
  'silence',
  'applause',
  'laughter',
  'thanks',
  'thank you',
  'thank you so much',
  'thanks for watching',
  'thanks for watching this video',
  'thanks for listening',
  'subscribe',
  'please subscribe',
  'like and subscribe',
  'subtitles by the amaraorg community',
  'transcription by esohi',
  'i will see you in the next video',
  'see you in the next video',
  'see you in the next one',
]);

function normalize(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[.,!?;:"'`\[\]()\-–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripBracketed(s: string): string {
  return String(s || '').replace(/\[[^\]]*\]|\([^)]*\)/g, '').trim();
}

export function isHallucination(text: string, maxLenToCheck = 50): boolean {
  if (!text) { return true; }
  const trimmed = text.trim();
  if (!trimmed) { return true; }
  const n = normalize(trimmed);
  if (!n) { return true; }
  if (CANONICAL.has(n)) { return true; }
  if (trimmed.length > maxLenToCheck) { return false; }
  const stripped = stripBracketed(trimmed);
  if (stripped !== trimmed) {
    const ns = normalize(stripped);
    if (!ns || CANONICAL.has(ns)) { return true; }
  }
  return false;
}
