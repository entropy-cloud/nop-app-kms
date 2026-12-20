// claim-hygiene.test.mjs — 三层公开声明口径机械 guard（WI10 计划 verify 键 claim-grep）。
//
// 口径权威：docs/design/fsm-proof-toolchain.md §6（"control 层五图性质,对图精确;
// extended 层在变量均为有限域时与显式状态判定一致;其余 unprovable"）。
//
// 断言面（WI10 六处）：
//   absence —— 旧短语族（"等价（完备判定）"与"完备判定"族，含 fsm-check 旧 L14 变体）
//              不得出现在六处目标面及 kms 声明面扫描集。
//              豁免清单（计划钉死）：
//                - docs/design/fsm-proof-toolchain.md（设计权威 §6 自身的引用性表述）
//                - 本测试文件
//                - docs/logs/**（日志历史条目）
//                - docs/roadmaps/nop-dsl-proof-check-roadmap.md（被取代未入库草案，待人归档）
//   presence —— 三层口径关键句（"control 层五图性质，对图精确" + "其余 unprovable"）
//              必须出现在六处目标面各一处。
//
// 环境: ERP_DIR（默认 /Volumes/data2/app/nop-app-erp）、AGE_DIR（默认 /Volumes/data2/app/attractor-guided-engineering-template）；
//       仓缺席时 skip 并输出 skip 记号（同 WI7 先例 `skip: ...`）。
//
// 用法: node --test tools/tests/claim-hygiene.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KMS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ERP_ROOT = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
const AGE_ROOT = process.env.AGE_DIR ?? '/Volumes/data2/app/attractor-guided-engineering-template';

const ABSENCE_PATTERNS = [/等价（完备判定）/u, /完备判定/u];
const PRESENCE_KEYS = ['control 层五图性质，对图精确', '其余 unprovable'];

// WI10 六处目标面
const SURFACES = [
  { key: 'kms-graph-proofs', dir: KMS_ROOT, file: 'tools/graph-proofs.mjs' },
  { key: 'kms-fsm-check', dir: KMS_ROOT, file: 'tools/fsm-check.mjs' },
  { key: 'kms-roadmap', dir: KMS_ROOT, file: 'docs/roadmaps/nop-platform-proof-completion-roadmap.md' },
  { key: 'erp-proof-check-doc', dir: ERP_ROOT, file: 'docs/architecture/state-machine-proof-check.md' },
  { key: 'erp-vendor-graph-proofs', dir: ERP_ROOT, file: 'tools/vendor/proof-kernel/graph-proofs.mjs' },
  { key: 'age-graph-proofs', dir: AGE_ROOT, file: 'tools/graph-proofs.mjs' },
];

// kms 声明面扫描集（absence 补充面；豁免清单见文件头）
const SWEEP_ROOTS = ['tools', 'docs/roadmaps', 'docs/design', 'docs/architecture'];
const SWEEP_EXEMPT = [
  path.join(KMS_ROOT, 'docs', 'design', 'fsm-proof-toolchain.md'),
  path.join(KMS_ROOT, 'docs', 'roadmaps', 'nop-dsl-proof-check-roadmap.md'),
  fileURLToPath(import.meta.url),
];

function collectFiles(root, base = root, acc = []) {
  for (const name of readdirSync(root)) {
    const p = path.join(root, name);
    if (SWEEP_EXEMPT.includes(p)) continue;
    const st = statSync(p);
    if (st.isDirectory()) {
      // 豁免清单：docs/logs/**（日志历史条目）
      if (p === path.join(base, 'logs')) continue;
      collectFiles(p, base, acc);
    } else if (/\.(mjs|md)$/.test(name)) {
      acc.push(p);
    }
  }
  return acc;
}

test('absence: 旧短语族不在 WI10 六处目标面（含豁免清单外的 kms 声明面）', (t) => {
  for (const s of SURFACES) {
    const p = path.join(s.dir, s.file);
    if (!existsSync(p)) {
      t.skip(`${s.key} 缺席（${p} 不存在）——skip: claim-absence-${s.key}-skipped`);
      continue;
    }
    const text = readFileSync(p, 'utf8');
    for (const re of ABSENCE_PATTERNS) {
      assert.ok(!re.test(text), `${s.key} 含旧口径短语 ${re}（${p}）`);
    }
  }
  for (const rel of SWEEP_ROOTS) {
    const root = path.join(KMS_ROOT, rel);
    if (!existsSync(root)) continue;
    for (const p of collectFiles(root)) {
      const text = readFileSync(p, 'utf8');
      for (const re of ABSENCE_PATTERNS) {
        assert.ok(!re.test(text), `kms 声明面 ${path.relative(KMS_ROOT, p)} 含旧口径短语 ${re}`);
      }
    }
  }
});

test('presence: 三层口径关键句在 WI10 六处目标面', (t) => {
  for (const s of SURFACES) {
    const p = path.join(s.dir, s.file);
    if (!existsSync(p)) {
      t.skip(`${s.key} 缺席（${p} 不存在）——skip: claim-presence-${s.key}-skipped`);
      continue;
    }
    const text = readFileSync(p, 'utf8');
    for (const key of PRESENCE_KEYS) {
      assert.ok(text.includes(key), `${s.key} 缺三层口径关键句「${key}」（${p}）`);
    }
  }
});
