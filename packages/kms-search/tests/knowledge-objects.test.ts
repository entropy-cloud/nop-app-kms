// tests/knowledge-objects.test.ts — WI1 proof: envelope round-trip (incl. Chinese
// titles), content-addressed idempotency, write-time type/status validation, link
// validation with the honest-envelope unresolved path, required provenance, and the
// Phase 2 FTS integration (object rows in a rebuilt index, type filter narrowing).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BlobStore, sha256Hex } from '../src/blobs.ts';
import {
  KnowledgeObjectStore,
  deriveObjectId,
  indexObject,
  isKoId,
  isWellFormedAnchorRef,
  objectChunk,
  objectDocTarget,
  TYPED_LINK_TYPES,
  type KnowledgeObjectInput,
} from '../src/knowledge-objects.ts';
import { openStore, rebuildAtomically, type Store } from '../src/store.ts';
import { compileFilter } from '../src/filter-compile.ts';

function tmpDir(t: any, prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function tmpKoStore(t: any): KnowledgeObjectStore {
  const dir = tmpDir(t, 'kqs-ko-');
  return new KnowledgeObjectStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
}

const baseInput = (over: Partial<KnowledgeObjectInput> = {}): KnowledgeObjectInput => ({
  type: 'requirement',
  title: '需求 R-12：跨域覆盖度查询',
  status: 'draft',
  provenance: {
    sourcePath: 'docs/requirements/r-12.md',
    contentHash: sha256Hex('r-12 source'),
    capturedAt: '2026-12-18T00:00:00Z',
    producer: 'executor-wi1',
  },
  body: '需求 R-12 对应哪些实现符号和测试？测试缺失的是哪一段？',
  ...over,
});

void test('put/get round-trips the envelope including provenance, anchors and links', (t) => {
  const kos = tmpKoStore(t);
  const input = baseInput({
    anchors: [
      {
        kind: 'code-symbol',
        ref: 'nop-code:io.nop.kms.TraceabilityBizModel',
        confidence: 'heuristic',
      },
    ],
  });
  const { object, created } = kos.put(input);
  assert.ok(created);
  assert.ok(isKoId(object.id));
  const got = kos.get(object.id)!;
  assert.equal(got.title, '需求 R-12：跨域覆盖度查询');
  assert.equal(got.body, input.body);
  assert.equal(got.bodyHash, sha256Hex(input.body));
  assert.deepEqual(got.provenance, input.provenance);
  assert.deepEqual(got.anchors, input.anchors);
  assert.deepEqual(got.unresolvedLinks, []);
  // body bytes live content-addressed in the blob store: blobs/<2-hex>/<sha256>
  const blobPath = kos.blobs.pathFor(object.bodyHash);
  assert.equal(path.basename(path.dirname(blobPath)), object.bodyHash.slice(0, 2));
  assert.ok(statSync(blobPath).isFile());
});

void test('duplicate put is a no-op with the identical id; blob writes are idempotent', (t) => {
  const kos = tmpKoStore(t);
  const input = baseInput();
  const first = kos.put(input);
  const second = kos.put({ ...input });
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.object.id, first.object.id);
  assert.equal(kos.count(), 1);
  const blobs = new BlobStore(path.join(tmpDir(t, 'kqs-blobs-'), 'blobs'));
  const one = blobs.put('同一份正文内容');
  const two = blobs.put('同一份正文内容');
  assert.equal(one.hash, two.hash);
  assert.equal(one.path, two.path);
  assert.equal(one.created, true);
  assert.equal(two.created, false);
});

void test('invalid type, status, link type, anchor ref and missing provenance fail with clear errors', () => {
  const kosTry = (run: (kos: KnowledgeObjectStore) => void) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kqs-ko-'));
    const kos = new KnowledgeObjectStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
    try {
      run(kos);
    } finally {
      kos.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
  kosTry((kos) => {
    assert.throws(() => kos.put(baseInput({ type: 'artifact' as any })), /unknown type 'artifact'/);
  });
  kosTry((kos) => {
    assert.throws(
      () => kos.put(baseInput({ status: 'published' as any })),
      /unknown status 'published'/,
    );
  });
  kosTry((kos) => {
    assert.throws(
      () => kos.put(baseInput({ links: [{ type: 'mentions' as any, to: 'nop-code:X' }] })),
      /unknown link type 'mentions'/,
    );
  });
  kosTry((kos) => {
    assert.throws(
      () =>
        kos.put(
          baseInput({
            anchors: [{ kind: 'code-symbol', ref: 'http://example.com/x', confidence: 'exact' }],
          }),
        ),
      /must be nop-code:<symbolId> or vfs:<path>/,
    );
  });
  kosTry((kos) => {
    const bad: any = baseInput();
    delete bad.provenance.capturedAt;
    assert.throws(() => kos.put(bad), /provenance\.capturedAt/);
  });
  kosTry((kos) => {
    assert.throws(
      () => kos.put(baseInput({ links: [{ type: 'cites', to: 'not-a-scheme:ref' }] })),
      /must be a ko_ id or a nop-code:\/vfs: anchor ref/,
    );
  });
});

void test('honest envelope: links to missing ko ids are recorded as unresolved, never dropped', (t) => {
  const kos = tmpKoStore(t);
  const req = kos.put(baseInput());
  // a link to a ko id that does not exist yet
  const missingTarget = 'ko_' + 'a'.repeat(32);
  const testResult = kos.put(
    baseInput({
      type: 'test-result',
      title: 'R-12 e2e 覆盖测试',
      links: [
        { type: 'verifies', to: req.object.id },
        { type: 'verifies', to: missingTarget },
      ],
    }),
  );
  const unresolved = testResult.object.unresolvedLinks;
  assert.equal(unresolved.length, 1);
  assert.equal(unresolved[0].to, missingTarget);
  assert.equal(unresolved[0].reason, 'target-not-found');
  assert.equal(unresolved[0].type, 'verifies');
  const stored = kos.get(testResult.object.id)!;
  assert.equal(stored.links.length, 2, 'both links kept on the object');
  assert.deepEqual(
    stored.links.map((l) => [l.to, l.resolved]),
    [
      [req.object.id, true],
      [missingTarget, false],
    ],
  );
  const linkRows = kos.db
    .prepare('SELECT resolved FROM knowledge_object_links WHERE from_id = ? ORDER BY to_ref')
    .all(testResult.object.id) as unknown as Array<{ resolved: number }>;
  assert.deepEqual(
    linkRows.map((r) => r.resolved).sort(),
    [0, 1],
    'unresolved link persisted with resolved=0',
  );
  // anchor-ref targets never need ko resolution
  const anchored = kos.put(
    baseInput({ type: 'design', links: [{ type: 'implements', to: 'nop-code:Foo.bar' }] }),
  );
  assert.deepEqual(anchored.object.unresolvedLinks, []);
  assert.equal(anchored.object.links[0].resolved, true);
  // self-link: the id is predictable (deriveObjectId is deterministic), so a caller can
  // link an object to itself — recorded as unresolved, not dropped. Unique identity so
  // this is a fresh object, not a duplicate put of `req`.
  const selfInput = baseInput({
    title: '自引用对象',
    links: [{ type: 'derived-from', to: '' }],
  });
  selfInput.links![0].to = deriveObjectId(selfInput, sha256Hex(selfInput.body));
  const self = kos.put(selfInput);
  assert.deepEqual(self.object.unresolvedLinks, [
    { type: 'derived-from', to: self.object.id, reason: 'self-link' },
  ]);
});

void test('list/query helpers filter by type, status and link target', (t) => {
  const kos = tmpKoStore(t);
  const req = kos.put(baseInput({ status: 'accepted' }));
  kos.put(baseInput({ type: 'decision', title: '决策：复用 blobs 存储', status: 'accepted' }));
  kos.put(baseInput({ type: 'decision', title: '决策：另一条', status: 'draft' }));
  kos.put(
    baseInput({
      type: 'test-result',
      links: [{ type: 'verifies', to: req.object.id }],
    }),
  );
  assert.equal(kos.list({ type: 'decision' }).length, 2);
  assert.equal(kos.list({ type: 'decision', status: 'accepted' }).length, 1);
  assert.equal(kos.list({ status: 'accepted' }).length, 2);
  const byTarget = kos.list({ linkTarget: req.object.id });
  assert.equal(byTarget.length, 1);
  assert.equal(byTarget[0].type, 'test-result');
  assert.equal(kos.list({ linkTarget: 'ko_' + 'b'.repeat(32) }).length, 0);
});

void test('objectChunk adapter: one synthetic doc per object, target encodes type', (t) => {
  const kos = tmpKoStore(t);
  const obj = kos.put(baseInput()).object;
  const chunk = objectChunk(obj);
  assert.equal(chunk.kind, 'text');
  assert.equal(chunk.title, obj.title);
  assert.ok(chunk.text.startsWith(obj.title));
  assert.ok(chunk.text.includes(obj.body));
  assert.equal(objectDocTarget(obj), `ko/requirement/${obj.id}`);
});

void test('rebuild includes object rows in FTS and the type filter narrows correctly', async (t) => {
  const dir = tmpDir(t, 'kqs-ko-index-');
  const dbPath = path.join(dir, 'kb.sqlite');
  const kos = tmpKoStore(t);
  const req = kos.put(
    baseInput({
      body: '跨域覆盖度查询需求正文 traceability gaps',
    }),
  ).object;
  const decision = kos.put(
    baseInput({
      type: 'decision',
      title: '决策：blob 布局复用',
      body: 'blob 布局决策正文 blob layout decision',
    }),
  ).object;
  assert.notEqual(req.type, decision.type);

  await rebuildAtomically(
    dbPath,
    (store: Store) => {
      // the PDF path coexists unchanged
      store.upsertDoc({
        target: 'org/pdf-doc',
        docClass: 'C',
        s5At: 's5',
        chunks: [
          {
            chapterFile: '001.md',
            kind: 'text',
            ord: 0,
            title: 'PDF 章节',
            text: 'pdf chapter body 同步窗口',
          },
        ],
      });
      indexObject(store, req);
      indexObject(store, decision);
      return Promise.resolve();
    },
    { tokenizer: 'trigram' },
  );

  const fresh = openStore(dbPath, { tokenizer: 'trigram' });
  t.after(() => {
    fresh.close();
  });
  // object rows are retrievable through the FTS path
  const fts = (q: string) =>
    (
      fresh.db
        .prepare('SELECT COUNT(*) n FROM chunks_fts WHERE chunks_fts MATCH ?')
        .get(q) as unknown as { n: number }
    ).n;
  assert.equal(fts('"traceability gaps"'), 1, 'object body searchable via FTS');
  assert.equal(fts('"同步窗口"'), 1, 'PDF chunk still indexed');
  assert.equal(fts('"blob layout decision"'), 1);
  // type as a filter dimension: ko/<type>/<id> targets through the whitelisted filters
  const params: string[] = [];
  const orgKo = compileFilter({ field: 'org', operator: '=', value: 'ko' }, params);
  const sysReq = compileFilter({ field: 'system', operator: '=', value: 'requirement' }, params);
  const rows = fresh.db
    .prepare(`SELECT doc FROM chunks WHERE (${orgKo}) AND (${sysReq}) AND kind = 'text'`)
    .all(...params) as unknown as Array<{ doc: string }>;
  assert.deepEqual(
    rows.map((r) => r.doc),
    [`ko/requirement/${req.id}`],
  );
  // second slice: decision rows under org=ko system=decision (fresh params per query)
  const paramsDec: string[] = [];
  const orgKoDec = compileFilter({ field: 'org', operator: '=', value: 'ko' }, paramsDec);
  const sysDecision = compileFilter(
    { field: 'system', operator: '=', value: 'decision' },
    paramsDec,
  );
  const rows2 = fresh.db
    .prepare(`SELECT doc FROM chunks WHERE (${orgKoDec}) AND (${sysDecision})`)
    .all(...paramsDec) as unknown as Array<{ doc: string }>;
  assert.deepEqual(
    rows2.map((r) => r.doc),
    [`ko/decision/${decision.id}`],
  );
  assert.equal(fresh.docCount(), 3, 'two object docs + one pdf doc');
});

void test('isWellFormedAnchorRef accepts the design schemes only', () => {
  assert.ok(isWellFormedAnchorRef('nop-code:io.nop.Kms'));
  assert.ok(isWellFormedAnchorRef('vfs:/app/nop-entropy/meta'));
  assert.equal(isWellFormedAnchorRef('ko_abc'), false);
  assert.equal(isWellFormedAnchorRef('nop-code:'), false);
  assert.equal(isWellFormedAnchorRef(''), false);
});

void test('deriveObjectId is deterministic and content-sensitive', () => {
  const a = deriveObjectId(baseInput(), sha256Hex('body'));
  const b = deriveObjectId(baseInput(), sha256Hex('body'));
  const c = deriveObjectId(baseInput({ title: '另一个标题' }), sha256Hex('body'));
  const d = deriveObjectId(baseInput(), sha256Hex('其他正文'));
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(a, d);
  assert.match(a, /^ko_[0-9a-f]{32}$/);
});

// ---- T1 logical key (requirements-traceability design §2.2) --------------------

import { KnowledgeObjectStore as KoStore, LogicalKeyError, validateLogicalKey } from '../src/knowledge-objects.ts';

void test('logicalKey round-trips and does not change the content-addressed ko id', (t) => {
  const kos = tmpKoStore(t);
  const keyed = baseInput({ logicalKey: 'nop.kms:R-12' });
  const { object, created } = kos.put(keyed);
  assert.ok(created);
  assert.equal(object.logicalKey, 'nop.kms:R-12');
  assert.equal(kos.get(object.id)!.logicalKey, 'nop.kms:R-12');
  // identity: the same content under a different key derives the SAME id
  assert.equal(deriveObjectId(keyed, sha256Hex(keyed.body)), deriveObjectId(baseInput(), sha256Hex(keyed.body)));
  // a key-less twin keeps logicalKey absent (stored null → not surfaced)
  const bare = kos.put(baseInput({ title: '另一条需求', provenance: keyed.provenance }));
  assert.equal(bare.object.logicalKey, undefined);
});

void test('logicalKey syntax rejections carry field and code detail', () => {
  const invalid = ['NOP:K', 'UPPER:x', 'no-colon', ':key', 'a: ', 'a:has space', 'a:tab\tkey', `a:${'k'.repeat(257)}`];
  for (const key of invalid) {
    assert.throws(
      () => validateLogicalKey(key),
      (e: unknown) => {
        assert.ok(e instanceof LogicalKeyError);
        assert.equal((e as LogicalKeyError).code, 'logical-key-invalid');
        assert.deepEqual((e as LogicalKeyError).detail, { field: 'logicalKey', code: 'logical-key-invalid' });
        assert.match((e as LogicalKeyError).message, /authority/);
        return true;
      },
      `expected rejection for '${key}'`,
    );
  }
  // the boundary is inclusive: exactly 256 key characters are legal
  validateLogicalKey(`a:${'k'.repeat(256)}`);
});

void test('put enforces the T1 key rules: idempotent, one-time attach, immutable conflict', (t) => {
  const kos = tmpKoStore(t);
  const first = kos.put(baseInput());
  assert.ok(first.created);
  // stored null + provided key → one-time attach through put, same id
  const attach = kos.put(baseInput({ logicalKey: 'acme:req.1' }));
  assert.equal(attach.created, false);
  assert.equal(attach.object.logicalKey, 'acme:req.1');
  // same key again → idempotent, unchanged
  const again = kos.put(baseInput({ logicalKey: 'acme:req.1' }));
  assert.equal(again.created, false);
  assert.equal(again.object.logicalKey, 'acme:req.1');
  // different key on a keyed object → rejected, never silently replaced
  assert.throws(
    () => kos.put(baseInput({ logicalKey: 'acme:req.2' })),
    (e: unknown) => {
      assert.ok(e instanceof LogicalKeyError);
      assert.equal((e as LogicalKeyError).code, 'logical-key-immutable');
      assert.deepEqual((e as LogicalKeyError).detail, { field: 'logicalKey', code: 'logical-key-immutable' });
      return true;
    },
  );
  assert.equal(kos.get(first.object.id)!.logicalKey, 'acme:req.1', 'stored key untouched');
  // invalid syntax is rejected on both the new and the existing-id path
  assert.throws(() => kos.put(baseInput({ title: '新需求', provenance: { ...baseInput().provenance, contentHash: 'other' }, logicalKey: 'BAD:x' })), LogicalKeyError);
  assert.throws(() => kos.put(baseInput({ logicalKey: 'BAD:x' })), LogicalKeyError);
});

// ---- T4 depends-on link (requirements-traceability design §5.5) ----------------

void test('depends-on writes: legal resolution and the three unresolved reasons', (t) => {
  const kos = tmpKoStore(t);
  const target = kos.put(baseInput({ title: 'R-B 依赖目标' })).object;
  // legal write: requirement → existing requirement resolves
  const src = kos.put(
    baseInput({ title: 'R-A 依赖方', links: [{ type: 'depends-on', to: target.id }] }),
  ).object;
  assert.deepEqual(src.unresolvedLinks, []);
  assert.equal(src.links[0].resolved, true);
  // missing ko target → target-not-found, stored honestly
  const missing = kos.put(
    baseInput({
      title: 'R-C 缺失目标',
      links: [{ type: 'depends-on', to: 'ko_' + 'a'.repeat(32) }],
    }),
  ).object;
  assert.deepEqual(missing.unresolvedLinks, [
    { type: 'depends-on', to: 'ko_' + 'a'.repeat(32), reason: 'target-not-found' },
  ]);
  // existing but non-requirement target → wrong-target-type (new closed-set reason)
  const decision = kos.put(
    baseInput({ type: 'decision', title: '决策对象', status: 'accepted' }),
  ).object;
  const wrongType = kos.put(
    baseInput({ title: 'R-D 类型错误', links: [{ type: 'depends-on', to: decision.id }] }),
  ).object;
  assert.deepEqual(wrongType.unresolvedLinks, [
    { type: 'depends-on', to: decision.id, reason: 'wrong-target-type' },
  ]);
  // self-link → self-link
  const selfInput = baseInput({ title: 'R-E 自链' });
  selfInput.links = [{ type: 'depends-on', to: '' }];
  selfInput.links![0].to = deriveObjectId(selfInput, sha256Hex(selfInput.body));
  const self = kos.put(selfInput).object;
  assert.deepEqual(self.unresolvedLinks, [
    { type: 'depends-on', to: self.id, reason: 'self-link' },
  ]);
  // addLink path mirrors the same rules
  const late = kos.put(baseInput({ title: 'R-F 后挂链接' })).object;
  const added = kos.addLink(late.id, { type: 'depends-on', to: target.id });
  assert.equal(added.link.resolved, true);
  assert.equal(added.created, true);
  const wrongLate = kos.addLink(late.id, { type: 'depends-on', to: decision.id });
  assert.equal(wrongLate.link.resolved, false);
  assert.deepEqual(kos.get(late.id)!.unresolvedLinks, [
    { type: 'depends-on', to: decision.id, reason: 'wrong-target-type' },
  ]);
});

void test('depends-on write rejections: non-requirement source, anchor ref, illegal type', (t) => {
  const kos = tmpKoStore(t);
  const target = kos.put(baseInput({ title: 'R-B 依赖目标' })).object;
  // source not a requirement → rejected at put
  assert.throws(
    () =>
      kos.put(
        baseInput({
          type: 'design',
          title: '设计对象带依赖',
          links: [{ type: 'depends-on', to: target.id }],
        }),
      ),
    /depends-on links are only allowed on requirement objects/,
  );
  // source not a requirement → rejected at addLink
  const design = kos.put(baseInput({ type: 'design', title: '纯设计对象' })).object;
  assert.throws(
    () => kos.addLink(design.id, { type: 'depends-on', to: target.id }),
    /depends-on links are only allowed on requirement objects/,
  );
  // anchor-ref target → rejected (not stored unresolved)
  assert.throws(
    () =>
      kos.put(
        baseInput({ title: 'R-G 锚点目标', links: [{ type: 'depends-on', to: 'nop-code:svc:x' }] }),
      ),
    /depends-on link target 'nop-code:svc:x' must be a ko_ id/,
  );
  assert.throws(
    () => kos.addLink(target.id, { type: 'depends-on', to: 'vfs:/a/b' }),
    /depends-on target 'vfs:\/a\/b' must be a ko_ id/,
  );
  // illegal (non-ko, non-anchor) type → rejected
  assert.throws(
    () => kos.put(baseInput({ title: 'R-H 非法目标', links: [{ type: 'depends-on', to: 'ko_abc' }] })),
    /must be a ko_ id/,
  );
  assert.equal(kos.get(target.id)!.unresolvedLinks.length, 0, 'rejected writes store nothing');
});

void test('existing link types regress nothing under the extended closed set', (t) => {
  const kos = tmpKoStore(t);
  const req = kos.put(baseInput({ status: 'accepted' })).object;
  const tr = kos.put(
    baseInput({ type: 'test-result', title: 'TR 回归', links: [{ type: 'verifies', to: req.id }] }),
  ).object;
  assert.deepEqual(tr.unresolvedLinks, []);
  const anchored = kos.put(
    baseInput({ type: 'design', title: '锚点实现', links: [{ type: 'implements', to: 'nop-code:Foo.bar' }] }),
  ).object;
  assert.equal(anchored.links[0].resolved, true);
  assert.deepEqual([...(TYPED_LINK_TYPES as readonly string[])].sort(), [
    'affects',
    'annotates',
    'cites',
    'covered-by',
    'covers',
    'depends-on',
    'derived-from',
    'documented-in',
    'evidence-for',
    'evidenced-by',
    'implements',
    'supersedes',
    'tracked-by',
    'tracks',
    'verifies',
  ]);
});

void test('attachLogicalKey covers the three branches', (t) => {
  const kos = tmpKoStore(t);
  const bare = kos.put(baseInput()).object;
  const first = kos.attachLogicalKey(bare.id, 'acme:r1');
  assert.deepEqual(first, { logicalKey: 'acme:r1', created: true });
  const noop = kos.attachLogicalKey(bare.id, 'acme:r1');
  assert.deepEqual(noop, { logicalKey: 'acme:r1', created: false });
  assert.throws(() => kos.attachLogicalKey(bare.id, 'acme:r2'), (e: unknown) => (e as LogicalKeyError).code === 'logical-key-immutable');
  assert.throws(() => kos.attachLogicalKey(bare.id, 'BAD:x'), (e: unknown) => (e as LogicalKeyError).code === 'logical-key-invalid');
  assert.throws(() => kos.attachLogicalKey('ko_' + '0'.repeat(32), 'acme:r9'), /not found/);
  const keyed = kos.put(baseInput({ title: '已带键需求', provenance: { ...baseInput().provenance, contentHash: 'h2' }, logicalKey: 'acme:r3' })).object;
  assert.throws(() => kos.attachLogicalKey(keyed.id, 'acme:r4'), LogicalKeyError);
});
