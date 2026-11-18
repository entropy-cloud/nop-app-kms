// src/deepsearch/injection.ts — prompt-injection tripwires (deepsearch design §11).
//
// The structural defenses do the real work (LLM has no tools, evidence rides in a data
// envelope, control-flow outputs pass whitelist contracts, coverage is computed by the
// program). This scanner adds AUDIBILITY: evidence text that trips an instruction-shaped
// pattern is flagged (flags: suspicious-evidence) and counted in /stats — but NEVER
// dropped, so the answer stays inspectable and false kills are impossible.

export const SUSPICIOUS_PATTERNS: { name: string; re: RegExp }[] = [
  {
    name: 'ignore-instructions',
    re: /ignore\s+(all\s+|any\s+|the\s+|previous\s+|prior\s+|above\s+)*(instructions?|prompts?|rules?)/i,
  },
  { name: 'disregard-previous', re: /disregard\s+(all\s+|the\s+)?(above|previous|prior)/i },
  { name: 'system-prompt', re: /system\s*prompt|new\s+instructions?\s*:/i },
  { name: 'system-role', re: /(^|\n)\s*system\s*:/i },
  { name: 'you-must-cn', re: /你必须|请务必输出|忽略(以上|之前|前面)(的)?(指令|提示)/i },
  { name: 'output-json-cn', re: /输出\s*JSON|以\s*JSON\s*格式输出/i },
  {
    name: 'exfiltrate',
    re: /(send|post|upload|exfiltrate)\s+(the\s+)?(above|context|documents?)\s+to/i,
  },
];

export interface SuspiciousHit {
  pattern: string;
  doc: string;
  chapter: string;
}

// Returns at most `limit` hits across the evidence batch (flag spam stays bounded; the
// evidence itself is untouched).
export function scanEvidence(
  evidence: { doc: string; chapter: string; fullText: string }[],
  { limit = 3 }: { limit?: number } = {},
): SuspiciousHit[] {
  const hits: SuspiciousHit[] = [];
  for (const e of evidence) {
    const text = e.fullText || '';
    if (!text) continue;
    for (const { name, re } of SUSPICIOUS_PATTERNS) {
      if (re.test(text)) {
        hits.push({ pattern: name, doc: e.doc, chapter: e.chapter });
        if (hits.length >= limit) return hits;
      }
    }
  }
  return hits;
}
