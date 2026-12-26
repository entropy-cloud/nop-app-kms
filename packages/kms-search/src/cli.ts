// src/cli.ts — shared CLI plumbing: argument parsing and the entrypoint bootstrap that
// every knowledge-query tool repeats (help passthrough, exit-code mapping, error printing).
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConfigError } from './config.ts';
import { stderrLine } from './log.ts';

export type CliArgs = Record<string, any> & { _: string[] };

// `--flag` names listed in flagNames are booleans and never consume the next token;
// every other `--key` takes the following token as its value (or true when trailing).
export function parseArgs(argv: string[], flagNames: string[] = []): CliArgs {
  const args: CliArgs = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help') args.help = true;
    else if (flagNames.includes(a)) args[a.slice(2)] = true;
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i] ?? true;
    else args._.push(a);
  }
  return args;
}

export function isEntrypoint(importMetaUrl: string): boolean {
  // realpath comparison: symlinked path components (/tmp → /private/tmp, …) must
  // not silently skip main in a copied/deployed tree (M2-WI3 deploy drill).
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(importMetaUrl));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(importMetaUrl);
  }
}

// Runs `main` only when the module is the process entrypoint: its numeric return value
// becomes the exit code (0 omitted), and a rejection prints ConfigError.message or the
// stack and sets errorExit (config/usage errors differ per tool).
export function runMain(
  main: () => Promise<number | undefined>,
  { errorExit = 1 }: { errorExit?: number } = {},
): void {
  main().then(
    (code) => {
      if (code) process.exitCode = code;
    },
    (e: unknown) => {
      stderrLine(e instanceof ConfigError ? e.message : (e as Error).stack || String(e));
      process.exitCode = errorExit;
    },
  );
}
