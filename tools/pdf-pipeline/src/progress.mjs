// src/progress.mjs — line buffering and stage-marker parsing for child output.
//
// The ingest CLI logs `>>> S<d>-<name>` when a stage starts and
// `<<< S<d>-<name> done ...` when it finishes. Both markers mean "this stage is
// the current one"; the index is 1-based over the configured stage list.

export const TRUNCATION_MARKER = '...[truncated]';

export function createLineSplitter({ maxLineBytes = 65536 } = {}) {
  if (!Number.isInteger(maxLineBytes) || maxLineBytes < 1) {
    throw new TypeError('maxLineBytes must be a positive integer');
  }
  let buffer = '';
  let discarding = false;

  function truncate(line) {
    return line.length > maxLineBytes ? `${line.slice(0, maxLineBytes)}${TRUNCATION_MARKER}` : line;
  }

  return {
    // Feed one chunk, get back the complete lines it finished.
    push(chunk) {
      const lines = [];
      buffer += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        let line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (discarding) {
          // The rest of an already-reported over-long line.
          discarding = false;
        } else {
          lines.push(truncate(line));
        }
        newline = buffer.indexOf('\n');
      }
      if (!discarding && buffer.length > maxLineBytes) {
        lines.push(truncate(buffer));
        buffer = '';
        discarding = true;
      }
      return lines;
    },
    // End of stream: emit the unterminated remainder exactly once.
    flush() {
      const lines = [];
      if (buffer.length > 0 && !discarding) lines.push(truncate(buffer));
      buffer = '';
      discarding = false;
      return lines;
    },
  };
}

// The ingest CLI prefixes its own log lines (`[HH:MM:SS analyzed-pipeline] `),
// so the marker is matched anywhere in the line, not only at its start.
const STAGE_MARKER_RE = /(?:>>>|<<<)\s+(S\d+)-[A-Za-z0-9]/;

export function createProgressParser({ stages } = {}) {
  if (!Array.isArray(stages) || stages.length === 0) {
    throw new TypeError('createProgressParser requires a non-empty stages array');
  }
  const byCode = new Map();
  stages.forEach((name, index) => {
    const code = String(name).split('-')[0];
    if (!byCode.has(code)) byCode.set(code, { stage: name, stageIndex: index + 1 });
  });

  return {
    // null for arbitrary text, unknown stage codes and malformed markers.
    parse(line) {
      if (typeof line !== 'string') return null;
      const match = STAGE_MARKER_RE.exec(line);
      if (!match) return null;
      const resolved = byCode.get(match[1]);
      return resolved ? { ...resolved } : null;
    },
  };
}
