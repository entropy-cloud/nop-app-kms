#!/usr/bin/env node
// tests/acceptance/fake-model-server.mjs - the local dual-route model stub of the
// WI24 drill. No real model endpoint is touched.
//
// Routes (pinned by the WI24 plan):
//   POST /v1/systemone        the fixed decision envelope stages-nonpdf-e2e.test.mjs
//                             already uses (class A, genre ops-manual, S6 verdict accept).
//   POST /v1/chat/completions  by prompt shape:
//                             - the S4 image-classify prompt -> YAML `flow`, 0.9.
//                             - a Mermaid prompt (synthesis or repair) -> one valid flowchart.
//                             - anything else -> a plain paragraph.
//
// Every request is recorded as `{route, kind, bodyBytes, at}` (never the body: an
// image request carries megabytes of base64) so the drill can report which routes
// were exercised.
//
// Run standalone (prints one JSON line with the URL, stays up):
//   node packages/kms-ingest/tests/acceptance/fake-model-server.mjs
//
// Imported by multi-format-drill.mjs: `startFakeModelServer()` resolves once the
// server listens on an ephemeral loopback port.

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

/** The classifier envelope pinned by stages-nonpdf-e2e.test.mjs (class A). */
export const DECISION_ENVELOPE = Object.freeze({
  answers: {
    q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95 } },
    q_genre: { choice: 'ops-manual', confidence: 0.9, probabilities: {} },
    // S6's cross-verdict question; S1 ignores the extra answer.
    q_verdict: { choice: 'accept', confidence: 0.9, probabilities: { accept: 0.9 } },
  },
});

/** One chart every Mermaid diagram type hint accepts as a flowchart. */
export const MERMAID_FLOWCHART = 'flowchart TD\n  A[Source image] --> B[Drill diagram]';

/** The S4 triage answer: a convertible class with a confidence above the floor. */
export const VISION_CLASSIFICATION = 'classification: flow\nconfidence: 0.9\nrationale: drill';

/** The classify prompt's user-prefix marker (prompts/s4-image-classify.md). */
const CLASSIFY_MARKER = /classify the image below/i;

/** One plain paragraph for any generative prompt the drill does not shape. */
const PLAIN_PARAGRAPH =
  'The drill fake model answered with a plain paragraph: no Mermaid was requested.';

/** The user message text of an OpenAI-compatible request (string or multimodal parts). */
export function userText(body) {
  const message = body?.messages?.find?.((entry) => entry?.role === 'user');
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n');
}

/** Which pin a chat request gets, decided only by the prompt text. */
export function chatKind(text) {
  if (CLASSIFY_MARKER.test(text)) return 'vision-classify';
  if (/mermaid/i.test(text)) return 'mermaid';
  return 'chat';
}

/** The pinned chat answer for one prompt text. */
export function chatAnswer(text) {
  switch (chatKind(text)) {
    case 'vision-classify':
      return VISION_CLASSIFICATION;
    case 'mermaid':
      return MERMAID_FLOWCHART;
    default:
      return PLAIN_PARAGRAPH;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('error', reject);
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

function respondJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

/**
 * Start the fake model server on an ephemeral loopback port.
 * @returns {Promise<{url: string, port: number, requests: Array<object>, close: () => Promise<void>}>}
 */
export async function startFakeModelServer({ host = '127.0.0.1', port = 0 } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    void (async () => {
      const raw = await readBody(req);
      let body = null;
      try {
        body = raw.length ? JSON.parse(raw.toString('utf8')) : null;
      } catch {
        body = null;
      }
      const route = String(req.url ?? '').split('?')[0];
      let kind = 'unknown';
      let payload = null;
      if (route === '/v1/systemone' && req.method === 'POST') {
        kind = 'decision';
        payload = DECISION_ENVELOPE;
      } else if (route === '/v1/chat/completions' && req.method === 'POST') {
        kind = chatKind(userText(body));
        payload = { choices: [{ message: { content: chatAnswer(userText(body)) }, finish_reason: 'stop' }] };
      } else {
        requests.push({ route, kind, bodyBytes: raw.length, at: Date.now() });
        respondJson(res, 404, { error: { message: `no route: ${req.method} ${route}` } });
        return;
      }
      requests.push({ route, kind, bodyBytes: raw.length, at: Date.now() });
      respondJson(res, 200, payload);
    })().catch((error) => {
      respondJson(res, 500, { error: { message: String(error?.message ?? error) } });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : port;

  return {
    url: `http://${host}:${boundPort}`,
    port: boundPort,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fake = await startFakeModelServer();
  process.stdout.write(`${JSON.stringify({ url: fake.url })}\n`);
}
