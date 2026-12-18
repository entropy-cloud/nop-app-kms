// tests/mcp.test.ts — MCP stdio server driven as a real subprocess: full handshake
// (initialize -> tools/list -> tools/call) over stdin/stdout newline-delimited JSON-RPC.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as indexMain } from '../index.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');

class McpClient {
  declare proc: any;
  declare buffer: string;
  declare pending: any[];
  constructor(proc: any) {
    this.proc = proc;
    this.buffer = '';
    this.pending = [];
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: any) => {
      this.buffer += chunk;
      let at;
      while ((at = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, at).trim();
        this.buffer = this.buffer.slice(at + 1);
        if (!line) continue;
        this.pending.push(JSON.parse(line));
      }
    });
    proc.stderr.on('data', () => {
      /* server logs */
    });
  }

  send(message: any) {
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async next(timeoutMs = 5000) {
    const start = Date.now();
    while (!this.pending.length) {
      if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for MCP reply');
      await new Promise((r) => setTimeout(r, 25));
    }
    return this.pending.shift();
  }

  async request(id: any, method: any, params?: any) {
    this.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    for (;;) {
      const msg = await this.next();
      if (msg.id === id) return msg;
      // skip notifications
    }
  }
}

async function startServer(t: any, withIndex: boolean) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-mcp-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const cfgPath = path.join(root, 'config.yaml');
  if (withIndex) {
    const doc = path.join(root, 'org-b', 'fee-doc');
    const ch = path.join(doc, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(
      path.join(doc, 'state.yaml'),
      'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
    );
    writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
    writeFileSync(
      path.join(ch, '001-fee.md'),
      'The sync window table lists rates per program tier.',
    );
    writeFileSync(
      path.join(ch, '001-fee.yaml'),
      'seq: 1\nfile: 001-fee.md\ntitle: Sync Window Table\nsummary: fee rates\nkeywords: [fee]\nsource: { pages: [4] }\n',
    );
    await indexMain(['--root', root, '--config', writeCfg(root, cfgPath), '--json']);
  } else {
    writeCfg(root, cfgPath);
  }
  const proc = spawn(process.execPath, [
    path.join(PKG, 'server.ts'),
    'mcp',
    '--root',
    root,
    '--config',
    cfgPath,
  ]);
  t.after(() => {
    proc.kill('SIGTERM');
  });
  return new McpClient(proc);
}

function writeCfg(root: string, cfgPath: string) {
  // adapter: none keeps the test hermetic — otherwise it inherits the default
  // openai-compat endpoint and depends on whether a model happens to be running.
  writeFileSync(
    cfgPath,
    `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\n`,
  );
  return cfgPath;
}

void test('MCP handshake: initialize -> tools/list -> tools/call runs a real search', async (t) => {
  const client = await startServer(t, true);
  const init = await client.request(1, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
  });
  assert.equal(init.result.protocolVersion, '2024-11-05');
  assert.equal(init.result.serverInfo.name, 'knowledge-query');
  client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });

  const tools = await client.request(2, 'tools/list', {});
  assert.deepEqual(
    tools.result.tools.map((x: any) => x.name),
    [
      'search',
      'deepsearch',
      'domain',
      'chapter',
      'stats',
      'wiki_page',
      'wiki_claims',
      'wiki_status',
    ],
  );
  assert.equal(tools.result.tools[0].inputSchema.required[0], 'q');
  // tool descriptions are written for the agent: they say when to dig deeper
  assert.match(tools.result.tools[0].description, /dig_deeper/);

  const call = await client.request(3, 'tools/call', {
    name: 'search',
    arguments: { q: 'sync window table', limit: 3 },
  });
  assert.equal(call.result.content[0].type, 'text');
  const payload = JSON.parse(call.result.content[0].text);
  assert.ok(payload.results.length >= 1);
  assert.equal(payload.results[0].doc, 'org-b/fee-doc');
  assert.ok(payload.results[0].source.text_hash, 'provenance travels through MCP');
  assert.ok(payload.guidance, 'agentic search carries the guidance block');
  assert.equal(payload.guidance.dig_deeper[0].doc, 'org-b/fee-doc');

  const stats = await client.request(4, 'tools/call', { name: 'stats', arguments: {} });
  const statsPayload = JSON.parse(stats.result.content[0].text);
  assert.ok(statsPayload.coverage.chunks >= 1);

  const chapter = await client.request(5, 'tools/call', {
    name: 'chapter',
    arguments: { doc: 'org-b/fee-doc', file: '001-fee.md' },
  });
  const chapterPayload = JSON.parse(chapter.result.content[0].text);
  assert.match(chapterPayload.text, /sync window table/i);
  assert.deepEqual(chapterPayload.pages, [4]);

  const domain = await client.request(6, 'tools/call', {
    name: 'domain',
    arguments: { table: 'concepts' },
  });
  const domainPayload = JSON.parse(domain.result.content[0].text);
  assert.equal(domainPayload.table, 'concepts');

  const badDomain = await client.request(7, 'tools/call', {
    name: 'domain',
    arguments: { table: 'nope' },
  });
  assert.equal(badDomain.error.code, -32602);
});

void test('MCP: unknown tool and missing index produce JSON-RPC errors', async (t) => {
  const client = await startServer(t, false);
  await client.request(1, 'initialize', { protocolVersion: '2024-11-05' });
  const unknown = await client.request(2, 'tools/call', { name: 'nope', arguments: {} });
  assert.match(unknown.error.message, /unknown tool/);
  const noIndex = await client.request(3, 'tools/call', { name: 'search', arguments: { q: 'x' } });
  assert.equal(noIndex.error.code, -32002);
  assert.match(noIndex.error.message, /index\.ts/);
  const badMethod = await client.request(4, 'wat/method', {});
  assert.equal(badMethod.error.code, -32601);
});

// ---- WI-A2: scripted agent loop across 5 seed domains (roadmap completion check) ----
// The loop is the cookbook contract: search -> read guidance.dig_deeper -> chapter ->
// cite. No LLM: the agent follows the deterministic guidance mechanically, which is
// exactly how the 3-hop suite (WI-A3) validates the REST surface.

import { ServiceState } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import { createMcpHandler } from '../src/mcp.ts';

async function buildRichFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-mcp-agent-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-b', 'ops-manual');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/ops-manual\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  const chapters: [string, string, string, string][] = [
    [
      '001-fees.md',
      'Sync Window Rates',
      'The sync window applies to consumer accounts in europe.',
      'The sync window section lists rates per program tier and region for europe.',
    ],
    [
      '002-msg-0200.md',
      '0200 Financial Transaction Request',
      'The 0200 message carries the financial transaction request fields.',
      '0200 financial transaction request fields include REF, amount, and processing code.',
    ],
    [
      '003-code-05.md',
      'Response Code 05',
      'Response code 05 means do not honor by the consumer.',
      'Authorization response code 05 tells the provider the consumer declined: do not honor.',
    ],
    [
      '004-session-b-tcr.md',
      'TCR Session-B Records',
      'TCR records carry session-b data in the settlement file.',
      'The transaction session-b record TCR groups fee and sync data for settlement.',
    ],
    [
      '005-token-par.md',
      'PAR and Token Provisioning',
      'The payload account reference PAR links token provisioned credentials.',
      'Token provisioning returns a PAR payload account reference and a token unique reference.',
    ],
  ];
  for (const [file, title, summary, body] of chapters) {
    writeFileSync(path.join(ch, file), body);
    writeFileSync(
      path.join(ch, file.replace(/\.md$/, '.yaml')),
      `seq: 1\nfile: ${file}\ntitle: ${title}\nsummary: ${summary}\nkeywords: []\nsource: { pages: [1] }\n`,
    );
  }
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\n`,
  );
  await indexMain(['--root', root, '--config', cfgPath, '--json']);
  const config = await loadConfig({ userConfig: cfgPath });
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  t.after(() => {
    state.close();
  });
  const handle = createMcpHandler({ getState: () => state, log: () => {} });
  return {
    async call(name: string, args: any) {
      const reply: any = await handle({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      if (reply.error) throw new Error(`tool error: ${reply.error.message}`);
      return JSON.parse(reply.result.content[0].text);
    },
  };
}

void test('scripted agent loop completes one seed scenario per domain over MCP', async (t) => {
  const mcp = await buildRichFixture(t);
  const domains: [string, string, string][] = [
    ['fees', 'sync window rates europe', '001-fees.md'],
    ['messages', '0200 financial transaction request fields', '002-msg-0200.md'],
    ['codes', 'response code 05 do not honor', '003-code-05.md'],
    ['session-b', 'TCR session-b record settlement', '004-session-b-tcr.md'],
    ['tokenization', 'PAR payload account reference token provisioning', '005-token-par.md'],
  ];
  for (const [domain, q, expectedChapter] of domains) {
    const search = await mcp.call('search', { q, limit: 5 });
    assert.ok(search.results.length >= 1, `${domain}: search found hits`);
    assert.ok(search.results[0].source?.text_hash, `${domain}: provenance present`);
    // the agent reads guidance.dig_deeper mechanically and opens the top chapter
    const target =
      search.guidance?.dig_deeper?.find((d: any) => d.chapter === expectedChapter) ??
      search.guidance?.dig_deeper?.[0];
    assert.ok(target, `${domain}: guidance.dig_deeper offers a chapter`);
    const chapter = await mcp.call('chapter', { doc: target.doc, file: target.chapter });
    assert.ok(
      chapter.text.length > 0 && chapter.chapter_file === target.chapter,
      `${domain}: chapter deep-read lands (${chapter.chapter_file})`,
    );
    assert.equal(chapter.pages.length, 1, `${domain}: pages travel for citation`);
  }
});
