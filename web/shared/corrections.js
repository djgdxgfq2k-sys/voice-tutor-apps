// Shared (server + browser) correction-block parser.
// Primary path: the realtime model calls the `show_correction` tool.
// Fallback path: if the model writes an inline structured block instead, we
// extract it here and strip it from every displayed transcript.
// Supported inline forms:
//   [[CORRECTION {"original":"...","corrected":"...","rule":"..."}]]
//   <correction>{...}</correction>
//   <<UPGRADE {...}>>   /  [[UPGRADE {...}]]

const BLOCK_RE = /\[\[\s*(CORRECTION|UPGRADE)\s*:?\s*(\{[\s\S]*?\})\s*\]\]|<\s*(correction|upgrade)\s*>\s*(\{[\s\S]*?\})\s*<\s*\/\s*(?:correction|upgrade)\s*>|<<\s*(CORRECTION|UPGRADE)\s*:?\s*(\{[\s\S]*?\})\s*>>/gi;
// Unterminated block at the end of a streaming transcript: hide it while it streams.
const PARTIAL_RE = /(\[\[\s*(?:CORRECTION|UPGRADE)|<\s*(?:correction|upgrade)\s*>|<<\s*(?:CORRECTION|UPGRADE))[\s\S]*$/i;

function safeJson(s) {
  try { return JSON.parse(s); } catch { /* try lenient */ }
  try { return JSON.parse(s.replace(/[“”]/g, '"').replace(/,\s*}/g, '}')); } catch { return null; }
}

export function normalizeCorrection(obj, kindHint) {
  if (!obj || typeof obj !== 'object') return null;
  const original = String(obj.original ?? obj.wrong ?? obj.said ?? '').trim();
  const corrected = String(obj.corrected ?? obj.correct ?? obj.better ?? obj.upgrade ?? '').trim();
  if (!original || !corrected) return null;
  const kind = String(obj.kind ?? kindHint ?? 'correction').toLowerCase().includes('upgrade') ? 'upgrade' : 'correction';
  const toList = (v) => (Array.isArray(v) ? v : (v ? String(v).split(/\s*[,|]\s*/) : []))
    .map((x) => String(x).trim()).filter(Boolean).slice(0, 6);
  return {
    kind,
    original: original.slice(0, 500),
    corrected: corrected.slice(0, 500),
    rule: String(obj.rule ?? obj.reason ?? obj.explanation ?? '').trim().slice(0, 300),
    category: String(obj.category ?? (kind === 'upgrade' ? 'vocabulary' : 'grammar')).trim().toLowerCase().slice(0, 40),
    wrongWords: toList(obj.wrong_words ?? obj.wrongWords ?? obj.highlight_original),
    fixedWords: toList(obj.fixed_words ?? obj.fixedWords ?? obj.highlight_corrected),
  };
}

/** Extracts structured corrections and returns text that is safe to display. */
export function parseCorrections(text, { streaming = false } = {}) {
  const corrections = [];
  if (!text) return { clean: '', corrections };
  let clean = String(text).replace(BLOCK_RE, (_m, k1, j1, k2, j2, k3, j3) => {
    const c = normalizeCorrection(safeJson(j1 || j2 || j3), k1 || k2 || k3);
    if (c) corrections.push(c);
    return ' ';
  });
  if (streaming) clean = clean.replace(PARTIAL_RE, '');
  clean = clean
    .replace(/^\s*\[(?:[a-z ,'-]{1,40})\]\s*/i, '') // leading TTS steering tag e.g. "[warmly]"
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
  return { clean, corrections };
}

/** Marks which words differ between original and corrected (for highlight rendering). */
export function diffWords(original, corrected) {
  const a = String(original).split(/\s+/).filter(Boolean);
  const b = String(corrected).split(/\s+/).filter(Boolean);
  const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
  // LCS table
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = norm(a[i]) === norm(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const keepA = new Set(); const keepB = new Set();
  let i = 0; let j = 0;
  while (i < a.length && j < b.length) {
    if (norm(a[i]) === norm(b[j])) { keepA.add(i); keepB.add(j); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  return {
    original: a.map((w, k) => ({ w, changed: !keepA.has(k) })),
    corrected: b.map((w, k) => ({ w, changed: !keepB.has(k) })),
  };
}

function firstJsonObject(t) {
  const start = t.indexOf('{');
  if (start < 0) return null;
  let depth = 0; let inStr = false; let esc = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return safeJson(t.slice(start, i + 1)); }
  }
  return null;
}

/**
 * Parses one structured tutor turn:
 *   {"spoken_reply": "...", "correction": {original, corrected, explanation, ...} | null}
 * Robust to code fences, prose around the JSON, alternative key names and models that
 * ignore JSON mode (then inline [[CORRECTION …]] blocks are still extracted and stripped).
 * Guarantees the spoken text never contains card markup or raw JSON.
 */
export function parseTutorReply(raw, { allowCorrection = true } = {}) {
  const text = String(raw ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '').trim();
  let obj = safeJson(text);
  if (!obj || typeof obj !== 'object') obj = firstJsonObject(text);
  const SPOKEN_KEYS = ['spoken_reply', 'spokenReply', 'reply', 'response', 'text', 'say', 'correction', 'card'];
  if (obj && typeof obj === 'object' && !SPOKEN_KEYS.some((k) => k in obj)) obj = null; // e.g. an inline card's JSON
  let spoken = '';
  let correction = null;
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    spoken = String(obj.spoken_reply ?? obj.spokenReply ?? obj.reply ?? obj.response ?? obj.text ?? obj.say ?? '');
    const c = obj.correction ?? obj.card ?? null;
    if (c && typeof c === 'object') correction = normalizeCorrection(c, c.kind);
  } else {
    spoken = text;
  }
  const parsed = parseCorrections(spoken);
  if (!correction && parsed.corrections.length) correction = parsed.corrections[0];
  spoken = parsed.clean
    .replace(/\{[\s\S]*\}/g, ' ') // never speak stray JSON
    .replace(/[*_#`>]+/g, '') // markdown residue
    .replace(/\s{2,}/g, ' ')
    .trim();
  return { spoken, correction: allowCorrection ? correction : null };
}
