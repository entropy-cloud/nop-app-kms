// java-platform-style.test.mjs — check-java-platform-style 的判定面测试。
// fixture 为 tmp 目录合成的 Java 文件（违规样本每簇 ≥1 + 干净样本 + 排除路径样本），
// 真实语料验收由 CLI 手工运行（不进单测）。结构参照 biz-param-contract.test.mjs。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  collectJavaFiles,
  stripComments,
  findLines,
  catchBodyAfter,
  extractErrorCode,
  swallowsCatch,
  catchExemptForm,
  ctrlSvcExempt,
  loadJavaFiles,
  runStyleChecks,
} from '../check-java-platform-style.mjs';
import { exitCode } from '../fsm-lib/report.mjs';

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// —— 合成 fixture ————————————————————————————————————————————

const BAD = `package app.bad;
import org.apache.commons.lang3.StringUtils;
import com.alibaba.fastjson.JSON;
import jakarta.transaction.Transactional;
public class BadController {
    private ObjectMapper mapper = new ObjectMapper();
    public void run() {
        long t = System.currentTimeMillis();
        byte[] b = "x".getBytes();
        System.out.println("hi");
        try { int i = 1 / 0; } catch (RuntimeException e) { }
        try { int i = 1 / 0; } catch (Exception ex) { LOG.error("failed", ex); }
        try { int i = 1 / 0; } catch (Exception e2) { throw e2; }
        throw new IllegalStateException("no");
        new File("f").close();
    }
}
class BadException extends RuntimeException { }
`;

const GOOD = `package app.good;
import io.nop.api.core.exceptions.NopException;
import io.nop.dao.api.IDaoProvider;
public interface GoodErrors {
    ErrorCode.define(500, "app.good.err-one", "错误一");
    ErrorCode.define("app.good.err-two", "错误二");
}
@Component
public class NotScannedPlaceholder { }
`;

// 干净样本：完全合规（注释内的疑似违规不应命中）
const CLEAN = `package app.clean;
// System.currentTimeMillis() 在注释里
/* new ObjectMapper() 块注释 */
public class CleanBiz {
    public long now() { return Core.currentTimeMillis(); }
    public void ok() {
        try { run(); } catch (Exception e) { LOG.warn("skip {}", e); }
    }
}
`;

const LOCALE_ERRORS = `package app.locale;
public interface LocaleErrors {
    ErrorCode.define("app.locale.err", "错误");
}
`;

// WI2 新口径样本（登记 §1/§2/§3）
const SWALLOW_EXEMPT = `package app.swallow;
public class SwallowExemptService {
    public void consume() {
        try { r(); } catch (Exception e) { result.recordFailure(id, e.getErrorCode(), e.getDescription()); }
    }
    public void defensive() {
        try { p(); } catch (java.text.ParseException ignore) { }
    }
    public void probe() {
        for (Provider p : providers) {
            try { return p.load(); } catch (Exception ex) { continue; }
        }
        throw new FormatUnidentifiedException("ERR_SW_FORMAT_UNIDENTIFIED");
    }
}
`;

// 族 A/U20 注释标记的 *Service 类（CTRL-SVC 白名单形态 1）
const FAMILY_SERVICE = `package app.family.service;
// 族 A/U20 豁免登记：本类为非 BizModel 服务组件
public class FamilyHelperService {
}
`;

// service/ 编排子包无 Spring 注解（CTRL-SVC 白名单形态 2）
const ORCH_SERVICE = `package app.orch;
public class OrchComposeService {
}
`;

// *-dao entity 包 ORM 实体命名撞车（STYLE-EXCEPTION 排除面）
const ENTITY_EXC = `package app.fin.entity;
@BizObjName("ErpFinPostingException")
public class ErpFinPostingException extends _ErpFinPostingException {
}
`;

// module-common-test harness 裸抛（STYLE-EXCEPTION 排除面）
const TEST_HARNESS = `package app.common.test;
public class StateMachineGuardTableHarness {
    void guard() { throw new IllegalStateException("Bean 契约断言失败"); }
}
`;

function makeRepo(tmp) {
  const w = (rel, content) => {
    const full = path.join(tmp, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  w('module-a/src/main/java/app/bad/BadController.java', BAD);
  w('module-a/src/main/java/app/good/GoodErrors.java', GOOD);
  w('module-a/src/main/java/app/clean/CleanBiz.java', CLEAN);
  w('module-a/src/main/java/app/locale/LocaleErrors.java', LOCALE_ERRORS);
  // 重复错误码（另一文件同 code）
  w('module-b/src/main/java/app/dup/DupErrors.java',
    'package app.dup;\npublic interface DupErrors {\n    ErrorCode.define("app.good.err-one", "dup");\n}\n');
  // WI2 新口径 fixture 落盘
  w('module-c/src/main/java/app/swallow/service/SwallowExemptService.java', SWALLOW_EXEMPT);
  w('module-c/src/main/java/app/family/service/FamilyHelperService.java', FAMILY_SERVICE);
  w('module-c/src/main/java/app/orch/service/OrchComposeService.java', ORCH_SERVICE);
  w('module-fin/erp-fin-dao/src/main/java/app/fin/dao/entity/ErpFinPostingException.java', ENTITY_EXC);
  w('module-common-test/src/main/java/app/common/test/StateMachineGuardTableHarness.java', TEST_HARNESS);
  // 排除面：_gen / target / src/test 中的违规不应命中
  w('module-a/src/main/java/_gen/GenBad.java', 'public class GenBad { public void x() { System.out.println("g"); } }\n');
  w('module-a/target/gen/TargetBad.java', 'public class TargetBad { public void x() { System.out.println("t"); } }\n');
  w('module-a/src/test/java/TestBad.java', 'public class TestBad { public void x() { System.out.println("s"); } }\n');
  return tmp;
}

function verdicts(report, prefix) {
  const m = report.models.find((m) => m.model === prefix);
  return Object.fromEntries(m.checks.map((c) => [c.id, c.verdict]));
}

// —— 助手边界 ————————————————————————————————————————————

test('stripComments 剥注释保字符串与行号，不动字符串内容', () => {
  const out = stripComments('a // c1\nb /* c2 */ d "s//t"\ne');
  assert.equal(out.split('\n').length, 3);
  assert.ok(out.includes('"s//t"'));
  assert.ok(!out.includes('c1'));
  assert.ok(!out.includes('c2'));
});

test('findLines/catchBodyAfter/extractErrorCode/swallowsCatch 边界', () => {
  const lines = ['long t = System.currentTimeMillis();', 'ok();'];
  assert.deepEqual(findLines(lines, /System\.currentTimeMillis\(\)/).map((h) => h.line), [1]);
  assert.equal(findLines(lines, /LocalDate\.now\(\)/).length, 0);
  assert.equal(catchBodyAfter('try{}catch(E e){ throw e; } more', 10), ' throw e; ');
  assert.equal(catchBodyAfter('catch(E e){ unclosed', 0), null);
  assert.equal(extractErrorCode('(500, "app.x.err", "desc")'), 'app.x.err');
  assert.equal(extractErrorCode('(CODE_PREFIX + "x", "描述")'), 'x'); // 拼接尾段字面量近似取到（边界见头注）
  assert.equal(extractErrorCode('(SOME_CONST, "错误描述带空白")'), null); // 无可解析码字面量 → 不参与唯一性
  assert.equal(swallowsCatch(' { } ', 'e'), true);
  assert.equal(swallowsCatch(' LOG.error("x", e); ', 'e'), false);
  assert.equal(swallowsCatch(' LOG.error("no var here"); ', 'e'), true);
  assert.equal(swallowsCatch(' throw e; ', 'e'), false);
});

// WI2：三形态豁免与白名单单点判定（登记 §1/§2）
test('catchExemptForm 三形态 / ctrlSvcExempt 白名单边界', () => {
  assert.equal(catchExemptForm(' result.recordFailure(id, e); ', 'e', ''), 'recordFailure-explicit-consume');
  assert.equal(catchExemptForm(' { } ', 'ignore', ''), 'ignore-param-defensive-parse');
  assert.equal(catchExemptForm(' { } ', 'ignored', ''), 'ignore-param-defensive-parse');
  assert.equal(catchExemptForm(' continue; ', 'ex', ' x(); throw new IllegalStateException("ERR_X_UNIDENTIFIED"); '), 'probe-loop-continue-domain-exit');
  assert.equal(catchExemptForm(' continue; ', 'ex', ' x(); throw new NopException(Errors.ERR_X); '), 'probe-loop-continue-domain-exit');
  assert.equal(catchExemptForm(' { } ', 'e', ' throw ... ERR_X ...'), null); // 无 continue → 非形态③
  assert.equal(catchExemptForm(' continue; ', 'ex', ' x(); '), null); // 无 ERR_* 出口
  assert.equal(ctrlSvcExempt('a/b/FamilyService.java', '// 族 A/U20 豁免登记：非 BizModel 组件'), true);
  assert.equal(ctrlSvcExempt('a/b/service/OrchService.java', 'public class OrchService {}'), true);
  assert.equal(ctrlSvcExempt('a/b/service/AnnService.java', '@Service\npublic class AnnService {}'), false);
  assert.equal(ctrlSvcExempt('a/b/dao/biz/IErpApsAtpCtpService.java', 'public interface IErpApsAtpCtpService { }'), false);
});

// —— 判定面 ————————————————————————————————————————————

test('各簇违规 FAIL / 干净 PASS / 排除面生效 / exitCode 语义', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'jstyle-'));
  try {
    const repo = makeRepo(tmp);
    const files = loadJavaFiles(repo);
    // 排除面：10 个 main 文件（5 原有 + SwallowExemptService/FamilyHelperService/OrchComposeService/ErpFinPostingException/Harness；_gen/target/test 不计）
    assert.equal(files.length, 10);
    assert.equal(collectJavaFiles(repo).some((p) => p.includes('/_gen/') || p.includes('/target/') || p.includes('/src/test/')), false);

    const { report, hits } = runStyleChecks(files);
    const hitFiles = Object.values(hits).flat().map((h) => h.file);
    assert.ok(hitFiles.every((f) => !f.includes('_gen') && !f.includes('target') && !f.includes('src/test/')), '排除路径不得出现命中');

    // STYLE-TIME
    const time = verdicts(report, 'STYLE-TIME');
    assert.equal(Object.values(time).filter((v) => v === 'FAIL').length, 1);
    assert.ok(Object.keys(time).some((id) => id.includes('time-use-coremetrics')));
    // STYLE-STRING
    assert.ok(Object.keys(verdicts(report, 'STYLE-STRING')).some((id) => id.includes('string-use-stringhelper')));
    // STYLE-JSON
    assert.ok(Object.keys(verdicts(report, 'STYLE-JSON')).some((id) => id.includes('json-use-jsontool')));
    // STYLE-GETBYTES
    assert.ok(Object.keys(verdicts(report, 'STYLE-GETBYTES')).some((id) => id.includes('helper-utf8-getbytes')));
    // STYLE-SYSOUT
    assert.ok(Object.keys(verdicts(report, 'STYLE-SYSOUT')).some((id) => id.includes('no-system-out-logging')));
    // STYLE-SPRING-ANNO（干净文件中的 @Component 命中）
    assert.ok(Object.keys(verdicts(report, 'STYLE-SPRING-ANNO')).some((id) => id.includes('no-spring-component-annotations')));
    // STYLE-CTRL-SVC-NAMING：BadController 命中；族 A/U20 注释与 service/ 子包无注解形态均豁免
    const ctrl = verdicts(report, 'STYLE-CTRL-SVC-NAMING');
    assert.ok(Object.keys(ctrl).some((id) => id.includes('no-controller-service-naming')));
    const ctrlNa = report.models.find((m) => m.model === 'STYLE-CTRL-SVC-NAMING').checks.filter((c) => c.verdict === 'FAIL');
    assert.equal(ctrlNa.length, 1); // 仅 BadController（FamilyHelperService/OrchComposeService 白名单 PASS）
    assert.ok(ctrlNa[0].reason.includes('BadController'));
    // STYLE-TXN-IMPORT
    assert.ok(Object.keys(verdicts(report, 'STYLE-TXN-IMPORT')).some((id) => id.includes('orm-txn-import-jakarta')));
    // STYLE-EXCEPTION：extends 半边（BadException）+ throw 半边（IllegalStateException）仍 FAIL；
    // entity 包实体与 module-common-test harness 排除（登记 §3）
    const exc = Object.keys(verdicts(report, 'STYLE-EXCEPTION'));
    assert.equal(exc.filter((id) => id.includes('exception-extend-nopexception')).length, 1); // 仅 BadException
    assert.equal(exc.filter((id) => id.includes('no-raw-runtime-exception')).length, 1); // 仅 BadController（Harness/module-common-test 排除）
    // STYLE-CATCH-SWALLOW：坏文件空 catch → 残余未识别形态降 warn（NOT-APPLICABLE，不进 FAIL）；
    // 三形态豁免样本（recordFailure/ignore/探测循环 ERR_* 出口）不产生任何命中
    const swallowModel = report.models.find((m) => m.model === 'STYLE-CATCH-SWALLOW');
    assert.equal(swallowModel.checks.filter((c) => c.verdict === 'FAIL').length, 0);
    assert.equal(swallowModel.checks.filter((c) => c.verdict === 'NOT-APPLICABLE').length, 1); // BadController warn-plane
    assert.match(swallowModel.checks.find((c) => c.verdict === 'NOT-APPLICABLE').reason, /warn-plane/);
    assert.equal(hits.swallowWarns.length, 1); // warn 面仅 BadController（豁免三形态不产 warn）
    // STYLE-IOHELPER
    assert.ok(Object.keys(verdicts(report, 'STYLE-IOHELPER')).some((id) => id.includes('iohelper-safe-close')));
    // STYLE-ERRORS-LOCALE：LocaleErrors.java 缺 @Locale("zh-CN") → FAIL；GoodErrors.java（同样缺）也 FAIL
    assert.ok(Object.keys(verdicts(report, 'STYLE-ERRORS-LOCALE')).some((id) => id.includes('errors-locale-zh')));
    // STYLE-ERRORCODE：err-one 重复定义 → 1 条唯一性 FAIL；GoodErrors 集中定义不 FAIL（*Errors.java）
    const errc = Object.keys(verdicts(report, 'STYLE-ERRORCODE'));
    assert.equal(errc.filter((id) => id.includes('error-code-unique')).length, 1);
    assert.equal(errc.filter((id) => id.includes('error-code-centralize')).length, 0);

    // 无命中模型单条 PASS 汇总
    const passModels = report.models.filter((m) => m.checks.length === 1 && m.checks[0].verdict === 'PASS');
    assert.ok(report.models.every((m) => m.checks.length >= 1));

    // exitCode 语义：存在 FAIL → 1
    assert.equal(report.summary.fail > 0, true);
    assert.equal(exitCode(report), 1); // CTRL-SVC 残余 FAIL

    // 干净仓库 → 全 PASS → exit 0
    const cleanTmp = mkdtempSync(path.join(tmpdir(), 'jstyle-clean-'));
    try {
      mkdirSync(path.join(cleanTmp, 'm/src/main/java/app'), { recursive: true });
      writeFileSync(path.join(cleanTmp, 'm/src/main/java/app/Ok.java'), CLEAN);
      const { report: r2 } = runStyleChecks(loadJavaFiles(cleanTmp));
      assert.equal(r2.summary.fail, 0);
      assert.equal(exitCode(r2), 0);
    } finally {
      rmSync(cleanTmp, { recursive: true, force: true });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('命中排序确定（文件+行号）', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'jstyle-sort-'));
  try {
    mkdirSync(path.join(tmp, 'b/src/main/java'), { recursive: true });
    mkdirSync(path.join(tmp, 'a/src/main/java'), { recursive: true });
    writeFileSync(path.join(tmp, 'b/src/main/java/B.java'), 'class B { void x() { System.out.println(1); System.out.println(2); } }\n');
    writeFileSync(path.join(tmp, 'a/src/main/java/A.java'), 'class A { void x() { System.out.println(3); } }\n');
    const { report } = runStyleChecks(loadJavaFiles(tmp));
    // 每行一次命中（同文件同行的重复命中归并为一处）
    const ids = report.models.find((m) => m.model === 'STYLE-SYSOUT').checks.map((c) => c.reason);
    assert.equal(ids.length, 2);
    assert.ok(ids[0].startsWith('a/src/main/java/A.java:1'));
    assert.ok(ids[1].startsWith('b/src/main/java/B.java:1'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
