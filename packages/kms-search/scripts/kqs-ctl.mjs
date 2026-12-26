#!/usr/bin/env node
// scripts/kqs-ctl.mjs — start/stop the knowledge-query REST service in one command:
//   node scripts/kqs-ctl.mjs start|stop|restart|status|logs        (also: pnpm kqs <cmd>)
//
// Everything the service needs is decided in this file — no flags to remember:
//   bind 0.0.0.0 (LAN reachable; WI-O2 refuses a non-loopback bind without a token),
//   auth-token nop123, port 8120, config.default.yaml deep-merged with that LAN profile
//   into _tmp/kqs/config.yaml, state/pid in _tmp/kqs/state.json, service output in
//   _tmp/kqs/serve.log (+ the rotating KQS_LOG_DIR file next to it).
//
// Access: the console is opened as `/?token=nop123` (the page re-forwards it as a header);
// API clients may use `Authorization: Bearer nop123` or the same `?token=` query param.
// The request log records url.pathname only, so the token never reaches the log.
//
// Exit codes: start/stop/restart/logs -> 0 done, 1 failed.
//             status -> 0 ready, 1 running but not ready, 3 not running.
// KQS_CTL_{BIND,PORT,TOKEN,ROOT,CONFIG,STATE,WAIT_MS} override the built-ins for tests/ops.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dump as yamlDump, load as yamlLoad } from 'js-yaml';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(PKG, '..', '..');
const pick = (name, fallback) => process.env[name] || fallback;

export const CFG = {
  bind: pick('KQS_CTL_BIND', '0.0.0.0'),
  port: Number(pick('KQS_CTL_PORT', '8120')),
  token: pick('KQS_CTL_TOKEN', 'nop123'),
  root: pick('KQS_CTL_ROOT', REPO),
  userConfig: pick('KQS_CTL_CONFIG', ''),
  state: pick('KQS_CTL_STATE', path.join(PKG, '_tmp', 'kqs')),
  waitMs: Number(pick('KQS_CTL_WAIT_MS', '30000')),
};

const PID_FILE = path.join(CFG.state, 'state.json');
const LOG_FILE = path.join(CFG.state, 'serve.log');
const SERVE_CFG = path.join(CFG.state, 'config.yaml');
const DRAIN_MS = 15_000;
const LOOPBACK = /^(127\.|::1$|localhost$)/i;

// package-relative paths read better, but a temp state dir lives outside the package
const show = (file) => {
  const rel = path.relative(PKG, file);
  return rel.startsWith('..') ? file : rel;
};

const USAGE = `kqs-ctl — knowledge-query service lifecycle (all settings built in)

Usage:
  node scripts/kqs-ctl.mjs start     bind ${CFG.bind}, port ${CFG.port}, token ${CFG.token}, ready = health ok + index present
  node scripts/kqs-ctl.mjs stop      SIGTERM, drain up to ${DRAIN_MS / 1000}s, then SIGKILL
  node scripts/kqs-ctl.mjs restart
  node scripts/kqs-ctl.mjs status    exit 0 ready | 1 running but not ready | 3 not running
  node scripts/kqs-ctl.mjs logs      last 80 lines of ${show(LOG_FILE)}

Config: config.default.yaml + {server.bind, server.auth-token} -> ${show(SERVE_CFG)}.
Access: /?token=${CFG.token} in a browser, or Authorization: Bearer ${CFG.token} / ?token= for API calls.
Env overrides (tests/ops, not a CLI): KQS_CTL_BIND, KQS_CTL_PORT, KQS_CTL_TOKEN, KQS_CTL_ROOT,
KQS_CTL_CONFIG, KQS_CTL_STATE, KQS_CTL_WAIT_MS.
`;

const say = (...m) => console.log('kqs:', ...m);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sh(cmd, args) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

async function readState() {
  try {
    const parsed = JSON.parse(await readFile(PID_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const writeState = (state) => writeFile(PID_FILE, `${JSON.stringify(state, null, 2)}\n`);
const clearState = () => rm(PID_FILE, { force: true });

// A pid alone proves nothing after a reboot (pid reuse); only a command line that is this
// service's `server.ts serve` is a stop/adopt target. `ps` is unavailable in some sandboxes,
// so `pgrep -fl` is an equivalent argv source with the same exact-pid check.
export function kqsCommand(pid, runner = sh) {
  let cmd = runner('ps', ['-p', String(pid), '-o', 'command=']);
  if (!cmd) {
    for (const line of runner('pgrep', ['-fl', 'server.ts']).split('\n')) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (match && Number(match[1]) === pid) {
        cmd = match[2];
        break;
      }
    }
  }
  return /server\.ts\b/.test(cmd) && /\bserve\b/.test(cmd) ? cmd : '';
}

async function managedState() {
  const state = await readState();
  if (!state) return null;
  if (alive(state.pid) && kqsCommand(state.pid)) return state;
  if (alive(state.pid)) say(`stale state: pid ${state.pid} is not this service — dropping it`);
  await clearState();
  return null;
}

function listenerPids(port = CFG.port) {
  const found = new Set();
  for (const token of sh('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).split(/\s+/)) {
    if (/^\d+$/.test(token)) found.add(Number(token));
  }
  if (!found.size) {
    for (const hit of sh('ss', ['-ltnH', `sport = :${port}`]).matchAll(/pid=(\d+)/g)) {
      found.add(Number(hit[1]));
    }
  }
  return [...found];
}

// The state file owns the running instance's port — a later invocation without
// KQS_CTL_PORT must probe the port the service actually bound, not the default.
const portOf = (state) => (Number.isInteger(state?.port) ? state.port : CFG.port);

async function health(port = CFG.port, timeoutMs = 1500) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

const ready = (h) => Boolean(h?.ok && h?.index?.present);

function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list ?? []) {
      if (!iface.internal && iface.family === 'IPv4') return iface.address;
    }
  }
  return null;
}

function printEndpoint(h, port = CFG.port, bind = CFG.bind) {
  say(`local  http://127.0.0.1:${port}/?token=${CFG.token}`);
  const ip = lanIp();
  if (ip && !LOOPBACK.test(bind)) say(`lan    http://${ip}:${port}/?token=${CFG.token}`);
  say(`token  ${CFG.token} (Authorization: Bearer <token> or ?token=<token>)`);
  say(`log    ${show(LOG_FILE)}`);
  if (h) {
    say(
      `health ok=${h.ok} index.present=${h.index?.present} embedding.active=${h.embedding?.active} uptime_s=${h.uptime_s}`,
    );
  }
}

async function tailLog(lines = 40) {
  const text = await readFile(LOG_FILE, 'utf8').catch(() => '');
  const rows = text.split('\n').filter(Boolean);
  if (!rows.length) {
    say('no log output yet');
    return;
  }
  for (const row of rows.slice(-lines)) console.log('  |', row);
}

// index.root resolves against the package dir (src/config.ts resolvePath); an
// env-interpolated root is left to the service itself rather than guessed here.
async function indexPath() {
  const load = async (file) => {
    try {
      const parsed = yamlLoad(await readFile(file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const base = await load(path.join(PKG, 'config.default.yaml'));
  const user = CFG.userConfig ? await load(CFG.userConfig) : {};
  const root = user.index?.root ?? base.index?.root ?? 'index-data';
  if (String(root).includes('${')) return null;
  return path.isAbsolute(String(root)) ? String(root) : path.resolve(PKG, String(root));
}

async function writeServeConfig() {
  let base = {};
  if (CFG.userConfig) {
    const parsed = yamlLoad(await readFile(CFG.userConfig, 'utf8'));
    base = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  }
  const server =
    base.server && typeof base.server === 'object' && !Array.isArray(base.server)
      ? base.server
      : {};
  const merged = { ...base, server: { ...server, bind: CFG.bind, 'auth-token': CFG.token } };
  const text = yamlDump(merged, { lineWidth: 120, noRefs: true });
  const prev = await readFile(SERVE_CFG, 'utf8').catch(() => null);
  if (prev !== text) await writeFile(SERVE_CFG, text);
  return SERVE_CFG;
}

async function stopPid(pid) {
  try {
    process.kill(pid, 'SIGTERM');
  } catch (e) {
    if (e?.code !== 'ESRCH') say(`SIGTERM to ${pid} failed: ${e?.message ?? e}`);
  }
  const deadline = Date.now() + DRAIN_MS;
  while (alive(pid) && Date.now() < deadline) await sleep(200);
  if (alive(pid)) {
    say(`pid ${pid} still up after ${DRAIN_MS / 1000}s — SIGKILL`);
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
    const hard = Date.now() + 3000;
    while (alive(pid) && Date.now() < hard) await sleep(100);
  }
  return !alive(pid);
}

async function start() {
  const managed = await managedState();
  if (managed) {
    const port = portOf(managed);
    const bind = managed.bind ?? CFG.bind;
    const h = await health(port);
    say(`already running (pid ${managed.pid}, port ${port}${ready(h) ? '' : ', not ready'})`);
    printEndpoint(h, port, bind);
    if (port !== CFG.port) {
      say(`this invocation asked for port ${CFG.port}; the managed instance serves ${port}`);
      return 1;
    }
    return ready(h) ? 0 : 1;
  }

  const listeners = listenerPids();
  if (listeners.length) {
    for (const pid of listeners) {
      const cmd = kqsCommand(pid);
      say(
        `port ${CFG.port} busy: pid ${pid}${cmd ? ` (${cmd.slice(0, 90)})` : ' (not this service)'}`,
      );
    }
    say('run `node scripts/kqs-ctl.mjs stop` to take the port, or set KQS_CTL_PORT');
    return 1;
  }

  const indexDir = await indexPath();
  const db = indexDir && path.join(indexDir, 'kb.sqlite');
  if (db && !existsSync(db)) {
    say(`index not built at ${db} — run \`node index.ts\` first`);
    return 1;
  }

  await mkdir(CFG.state, { recursive: true });
  const config = await writeServeConfig();
  const log = await open(LOG_FILE, 'a');
  const child = spawn(
    process.execPath,
    ['server.ts', 'serve', '--root', CFG.root, '--config', config, '--port', String(CFG.port)],
    {
      cwd: PKG,
      detached: true,
      stdio: ['ignore', log.fd, log.fd],
      env: { ...process.env, KQS_LOG_DIR: CFG.state },
    },
  );
  await log.close();
  const pid = child.pid;
  if (!pid) {
    say('failed to spawn the service');
    return 1;
  }
  child.unref();
  await writeState({
    pid,
    port: CFG.port,
    bind: CFG.bind,
    config,
    startedAt: new Date().toISOString(),
  });

  let exited = null;
  child.on('exit', (code, signal) => {
    exited = { code, signal };
  });
  const deadline = Date.now() + CFG.waitMs;
  while (Date.now() < deadline) {
    if (exited) {
      say(`service exited during startup (code ${exited.code ?? `signal ${exited.signal}`})`);
      await tailLog();
      await clearState();
      return 1;
    }
    const h = await health();
    if (ready(h)) {
      say(`started pid=${pid} port=${CFG.port} bind=${CFG.bind}`);
      printEndpoint(h);
      return 0;
    }
    await sleep(250);
  }
  say(`not ready within ${Math.round(CFG.waitMs / 1000)}s — pid ${pid} kept, last log lines:`);
  await tailLog();
  say('inspect with `status`/`logs`, take it down with `stop`');
  return 1;
}

async function stop() {
  const state = await readState();
  const seen = new Set();
  const targets = [];
  const consider = (pid, why) => {
    if (!alive(pid) || seen.has(pid)) return;
    const cmd = kqsCommand(pid);
    if (!cmd) return;
    seen.add(pid);
    targets.push({ pid, cmd, why });
  };
  const port = portOf(state);
  if (state) consider(state.pid, 'state file');
  for (const pid of listenerPids(port)) consider(pid, `listening on ${port}`);

  if (!targets.length) {
    say(`not running (port ${port})`);
    await clearState();
    return 0;
  }
  let failed = 0;
  for (const target of targets) {
    say(`stopping pid ${target.pid} [${target.why}]: ${target.cmd.slice(0, 90)}`);
    if (!(await stopPid(target.pid))) {
      failed += 1;
      say(`pid ${target.pid} did not exit`);
    }
  }
  await clearState();
  if (failed || (await health(port))) {
    say('service still answering after stop');
    return 1;
  }
  say(`stopped ${targets.length} instance(s)`);
  return 0;
}

async function restart() {
  const stopCode = await stop();
  if (stopCode) return stopCode;
  return start();
}

async function status() {
  const managed = await managedState();
  if (!managed) {
    const listeners = listenerPids().filter((pid) => kqsCommand(pid));
    if (listeners.length) {
      say(`running but unmanaged: pid ${listeners.join(', ')} on port ${CFG.port}`);
      const loose = await health();
      say(loose ? `health ok=${loose.ok} index.present=${loose.index?.present}` : 'no response');
      say('run `stop` then `start` to bring it under this script (logs, state file, restart)');
      return 1;
    }
    say('not running');
    return 3;
  }
  const port = portOf(managed);
  const bind = managed.bind ?? CFG.bind;
  const h = await health(port);
  if (!h) {
    say(`running pid=${managed.pid} but no response on port ${port}`);
    return 1;
  }
  const ok = ready(h);
  say(
    `${ok ? 'ready' : 'running but not ready'} pid=${managed.pid} port=${port} bind=${bind} uptime_s=${h.uptime_s} index.present=${h.index?.present} embedding.active=${h.embedding?.active}`,
  );
  printEndpoint(h, port, bind);
  if (port !== CFG.port) {
    say(`note: KQS_CTL_PORT here is ${CFG.port}; the managed instance serves ${port}`);
  }
  return ok ? 0 : 1;
}

async function logs() {
  const text = await readFile(LOG_FILE, 'utf8').catch(() => '');
  const rows = text.split('\n').filter(Boolean);
  if (!rows.length) {
    say(`no log at ${show(LOG_FILE)}`);
    return 1;
  }
  process.stdout.write(`${rows.slice(-80).join('\n')}\n`);
  return 0;
}

const COMMANDS = { start, stop, restart, status, logs };

export async function main(argv = process.argv.slice(2)) {
  const [cmd, ...extra] = argv;
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stdout.write(USAGE);
    return 0;
  }
  if (!cmd || !COMMANDS[cmd]) {
    process.stdout.write(USAGE);
    if (cmd) console.error(`kqs: unknown command: ${cmd}`);
    return 1;
  }
  if (extra.length) say(`ignoring extra arguments: ${extra.join(' ')}`);
  return COMMANDS[cmd]();
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error('kqs-ctl error:', error?.stack || String(error));
      process.exitCode = 1;
    },
  );
}
