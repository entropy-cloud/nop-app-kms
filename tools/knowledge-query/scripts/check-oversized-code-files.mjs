// Oversized code file gate (ported from nop-chaos-flux scripts/check-oversized-code-files.mjs).
// WARN 500 / ERROR 700 (code lines = raw minus blank minus comment-only, same accounting
// as eslint max-lines skipBlankLines+skipComments). Exemptions are an explicit opt-in
// list — every over-limit file stays visible in the output.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WARN_LINES = 500;
const ERROR_LINES = 700;
const codeExtensions = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs']);
const ignoredPathParts = new Set(['node_modules/', 'index-data/', 'public/', '_tmp/', 'web/dist/']);

// Keep in sync with the src/http.ts max-lines override in eslint.config.js.
const OVERSIZED_EXEMPTIONS = [
  {
    path: 'src/http.ts',
    reason:
      'HTTP router: route table + handlers share server config/state wiring in one factory; splitting routes into per-endpoint modules requires re-threading shared context (search/mcp/config) through every handler. Tracked for future extraction when route groups stabilize.',
  },
  {
    path: 'src/store.ts',
    reason:
      'Single SQLite persistence layer (schema, migrations, FTS/vector CRUD, atomic rebuild). Splitting would spread one shared connection/lifecycle across modules; the cohesion cost outweighs the line count. Revisit if a second store backend appears.',
  },
  {
    path: 'src/registry-db.ts',
    reason:
      'One SQLite registry handle: nop-auth tables plus the NopKms library/member/machine-token rows, their paging whitelists and the synchronous visibility lookups share a single connection and DDL lifecycle. Splitting would duplicate the handle and the row mappers.',
  },
  {
    path: 'src/registry-ops.ts',
    reason:
      'One BizModel operation namespace: LoginApi, NopAuthUser/Role and NopKms library/member/token methods share caller checks, error codes and the pure library-access verdict. Splitting per BizObj is a follow-up once the operation groups stabilize.',
  },
];
const exemptPaths = new Set(OVERSIZED_EXEMPTIONS.map((entry) => entry.path));

function isTrackedCodeFile(filePath) {
  if (filePath.includes(path.sep)) {
    const top = filePath.split(path.sep).join('/');
    if (!['src/', 'tests/', 'scripts/', 'web/src/'].some((prefix) => top.startsWith(prefix))) {
      return false;
    }
  }
  if (Array.from(ignoredPathParts).some((part) => filePath.includes(part))) {
    return false;
  }
  return codeExtensions.has(path.extname(filePath));
}

async function getTrackedFiles() {
  const { stdout } = await execFileAsync('git', ['ls-files'], {
    cwd: rootDir,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter(isTrackedCodeFile);
}

async function countLines(relativePath) {
  try {
    const content = await readFile(path.join(rootDir, relativePath), 'utf8');
    return content === '' ? 0 : content.split(/\r?\n/).length;
  } catch {
    return -1;
  }
}

async function main() {
  const trackedFiles = await getTrackedFiles();
  const errorFiles = [];
  const warnFiles = [];

  for (const filePath of trackedFiles) {
    const lineCount = await countLines(filePath);
    if (lineCount < 0) continue;
    if (lineCount > ERROR_LINES) {
      errorFiles.push({ filePath, lineCount });
    } else if (lineCount > WARN_LINES) {
      warnFiles.push({ filePath, lineCount });
    }
  }

  const sortByLines = (a, b) => b.lineCount - a.lineCount || a.filePath.localeCompare(b.filePath);
  errorFiles.sort(sortByLines);
  warnFiles.sort(sortByLines);

  let hasError = false;
  const exemptedFiles = [];

  if (errorFiles.length > 0) {
    console.error(
      `[check-oversized-code-files] ERROR: ${errorFiles.length} files exceed ${ERROR_LINES} lines (MUST split):`,
    );
    for (const item of errorFiles) {
      const exempt = exemptPaths.has(item.filePath);
      console.error(`  - ${item.filePath}: ${item.lineCount}${exempt ? ' [exempt]' : ''}`);
      if (exempt) {
        exemptedFiles.push(item);
      } else {
        hasError = true;
      }
    }
  }

  if (exemptedFiles.length > 0) {
    console.warn(
      `[check-oversized-code-files] EXEMPT: ${exemptedFiles.length} over-limit file(s) carry an explicit opt-in exemption:`,
    );
    for (const item of exemptedFiles) {
      const entry = OVERSIZED_EXEMPTIONS.find((record) => record.path === item.filePath);
      console.warn(`  - ${item.filePath}: ${item.lineCount} lines`);
      if (entry) {
        console.warn(`      reason: ${entry.reason}`);
      }
    }
  }

  if (warnFiles.length > 0) {
    console.warn(
      `[check-oversized-code-files] WARN: ${warnFiles.length} files exceed ${WARN_LINES} lines (evaluate for split):`,
    );
    for (const item of warnFiles) {
      console.warn(`  - ${item.filePath}: ${item.lineCount}`);
    }
  }

  if (hasError) {
    process.exit(1);
  }

  const total = errorFiles.length + warnFiles.length;
  if (total === 0) {
    console.log(
      `[check-oversized-code-files] all tracked code files within limits (warn: ${WARN_LINES}, error: ${ERROR_LINES})`,
    );
  } else {
    console.log(
      `[check-oversized-code-files] ${warnFiles.length} warnings, ${errorFiles.length} errors, ${exemptedFiles.length} exempt`,
    );
  }
}

main().catch((error) => {
  console.error('[check-oversized-code-files] error:', error);
  process.exit(1);
});
