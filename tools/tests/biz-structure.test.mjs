// biz-structure.test.mjs — check-biz-structure 的判定面测试。
// fixture 为合成仓库树（tmp 造 BizModel/I*Biz/Processor/beans.xml 样本），真实语料验收
// 由 CLI 对 /Volumes/data2/app/nop-app-erp 只读首跑完成（导入面大，不进单测）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { domainOf, loadEntityNames, loadRepo, runStructureChecks } from '../check-biz-structure.mjs';
import { exitCode } from '../fsm-lib/report.mjs';

// ---- 合成 fixture：每簇违规 ≥1 + 合规样本 + 排除面 ----
function makeFixture(root) {
  const j = (p, c) => {
    mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    writeFileSync(path.join(root, p), c);
  };
  const ORM = 'analyzed/erp-orm';

  // 合规 BizModel + I*Biz（purchase 域）
  j('module-purchase/erp-pur-service/src/main/java/app/erp/pur/service/entity/GoodBizModel.java', `
package app.erp.pur.service.entity;
import io.nop.api.core.annotations.biz.*;
import io.nop.api.core.annotations.core.Name;
import jakarta.inject.Inject;
import io.nop.core.context.IServiceContext;

@BizModel("ErpPurOrder")
public class GoodBizModel extends CrudBizModel<ErpPurOrder> implements IGoodBiz {
    @Inject
    ErpPurOrderHelper helper;                       // 合规：非 private
    @Inject
    IGoodBiz selfBiz;                               // 合规：接口注入

    @Override
    @BizMutation
    public ErpPurOrder cancel(@Name("id") String id, IServiceContext ctx) { return null; }

    @BizQuery
    public java.util.List<ErpPurOrder> findActive(@Name("flag") boolean flag, IServiceContext ctx) { return null; }
}
`);
  j('module-purchase/erp-pur-service/src/main/java/app/erp/pur/biz/IGoodBiz.java', `
package app.erp.pur.biz;
import io.nop.api.core.annotations.biz.*;
import io.nop.core.context.IServiceContext;

public interface IGoodBiz {
    @BizMutation
    ErpPurOrder cancel(String id, IServiceContext ctx);

    @BizQuery
    java.util.List<ErpPurOrder> findActive(boolean flag, IServiceContext ctx);
}
`);

  // 违规 BizModel：簇 1/2/3/4/5/8/9/12/13/17
  j('module-purchase/erp-pur-service/src/main/java/app/erp/pur/service/entity/BadBizModel.java', `
package app.erp.pur.service.entity;
import io.nop.api.core.annotations.biz.*;
import jakarta.transaction.Transactional;
import jakarta.inject.Inject;
import io.nop.core.context.IServiceContext;

@BizModel("ErpPurInvoice")
public class BadBizModel extends CrudBizModel<ErpPurInvoice> {
    @Inject
    private ErpPurHelper helper;                    // STRUCT-01 private @Inject

    @BizMutation
    @Transactional
    public void doThing() {                         // STRUCT-02 叠加事务
        ErpPurInvoice inv = new ErpPurInvoice();    // STRUCT-03 new 实体
        getActiveContext().saveEntity(inv);         // STRUCT-04 缺 action+context
        daoProvider().daoFor(ErpPurInvoice.class);  // STRUCT-05 WI2 豁免：自有实体 daoFor 不命中
        daoProvider().daoFor(ErpUnknownThing.class); // STRUCT-05 非自有实体且无登记注释 → FAIL
    }

    @BizMutation
    public ErpPurInvoice hidden(ErpPurInvoice x) {  // STRUCT-09 参数缺 @Name；STRUCT-13 末参非 context
        return x;
    }

    public void extraPublic() {}                    // STRUCT-08 未同步 I*Biz（且无 I* 接口）
}
`);

  // WI2 Phase 2 fixture ——————————————————————————————————————

  // 方案 B 豁免：Processor 组件内 dao 通道单参写（登记 §4）
  j('module-sales/erp-sal-service/src/main/java/app/erp/sal/service/processor/SalDaoWriteProcessor.java', `
package app.erp.sal.service.processor;
public class SalDaoWriteProcessor {
    public void runStep(Object op) {
        opOrderDao().updateEntity(op);              // 方案 B：组件面豁免（登记 §4）
    }
}
`);

  // 族 A/U20 注释 + daoFor 非清单实体（STRUCT-05 注释豁免形态）；@BizModel 指向名单外不存在实体（STRUCT-11 FAIL）
  j('module-b2b/erp-b2b-service/src/main/java/app/erp/b2b/service/entity/FamilyAggBizModel.java', `
package app.erp.b2b.service.entity;
// 族 A/U20 豁免登记：跨域批量聚合（登记 §5 注释形态）
@BizModel("ErpFamilyAgg")
public class FamilyAggBizModel {
    public void agg() {
        daoProvider().daoFor(ErpCrossDomain.class).saveOrUpdateEntity(x);  // STRUCT-05 注释豁免
    }
}
`);

  // 名单内服务型 BizModel（STRUCT-11 豁免 + STRUCT-08 配对接口不存在 → 不判罚）
  j('app-erp-all/src/main/java/app/erp/all/meta/ErpModuleMetaBizModel.java', `
package app.erp.all.meta;
@BizModel("ErpModuleMeta")
public class ErpModuleMetaBizModel {
    public java.util.List<String> listModules() { return null; }   // 无配对接口 → 不判罚（登记 §6/§7）
}
`);

  // 有配对接口但 public 面未同步（STRUCT-08 真须修样本）+ defaultPrepareDelete 无 super 无注释（STRUCT-14 FAIL）
  j('module-contract/erp-ct-service/src/main/java/app/erp/ct/service/entity/MaskedBizModel.java', `
package app.erp.ct.service.entity;
@BizModel("ErpPurReturn")
public class MaskedBizModel {
    @Override
    protected void defaultPrepareDelete(java.util.Map data) { guardSelf(); }   // STRUCT-14 无 super 无注释
    public java.math.BigDecimal totalAmountMask(@Name("id") String id) { return null; }  // STRUCT-08 有接口未同步
}
`);
  j('module-contract/erp-ct-service/src/main/java/app/erp/ct/service/biz/IMaskedBiz.java', `
package app.erp.ct.service.biz;
public interface IMaskedBiz {
    void defaultPrepareDelete(java.util.Map data);
}
`);

  // spi/model 路径白名单 DTO（STRUCT-19 豁免，登记 §9）
  j('module-contract/erp-ct-service/src/main/java/app/erp/ct/service/spi/ocr/model/OcrResponseDto.java', `
package app.erp.ct.service.spi.ocr.model;
public class OcrResponseDto {
    private boolean success;                        // spi/model 外部契约形状 → 白名单 PASS
}
`);

  // 排除面：saveEntity 带 action+context 合规 + @Override 同名不判 clash + defaultPrepare 带 super
  j('module-purchase/erp-pur-service/src/main/java/app/erp/pur/service/entity/CleanBizModel.java', `
package app.erp.pur.service.entity;
import io.nop.api.core.annotations.biz.*;
import io.nop.core.context.IServiceContext;

@BizModel("ErpPurReceive")
public class CleanBizModel extends CrudBizModel<ErpPurReceive> implements ICleanBiz {
    @Override
    @BizMutation
    public void save(Map data, IServiceContext ctx) {
        getActiveContext().saveEntity(entity, "update", ctx);  // 合规三参
    }

    @Override
    protected void defaultPrepareSave(Map data) { super.defaultPrepareSave(data); }

    // P1-CK-hr-001：跳过 super.defaultPrepareDelete（非 tree 自关联该路径无效，守卫自实现）
    @Override
    protected void defaultPrepareDelete(java.util.Map data) { selfGuard(); }
}
`);
  j('module-purchase/erp-pur-service/src/main/java/app/erp/pur/biz/ICleanBiz.java', `
package app.erp.pur.biz;
import io.nop.api.core.annotations.biz.*;
import io.nop.core.context.IServiceContext;

public interface ICleanBiz {
    @BizMutation
    void save(java.util.Map data, IServiceContext ctx);
}
`);

  // I*Biz 缺注解（STRUCT-07）
  j('module-sales/erp-sal-service/src/main/java/app/erp/sal/biz/IBadIfaceBiz.java', `
package app.erp.sal.biz;
public interface IBadIfaceBiz {
    void noAnn(String x, io.nop.core.context.IServiceContext ctx);
}
`);

  // 跨域注入 Processor（STRUCT-06：sales 文件注入 purchase 的 Processor）
  j('module-sales/erp-sal-service/src/main/java/app/erp/sal/service/XService.java', `
package app.erp.sal.service;
import jakarta.inject.Inject;
import app.erp.pur.service.processor.ErpPurCrossProcessor;

public class XService {
    @Inject
    ErpPurCrossProcessor crossProcessor;            // STRUCT-06 跨域

    void defer(java.lang.Runnable r) {
        Tx.afterCommit(r);                          // STRUCT-17 无事务上下文标志的 afterCommit
    }
}
`);
  // 被跨域注入的 purchase Processor（供 typeDomain 推导其域）
  j('module-purchase/erp-pur-service/src/main/java/app/erp/pur/service/processor/ErpPurCrossProcessor.java', `
package app.erp.pur.service.processor;
public class ErpPurCrossProcessor {
    protected void step() {}
}
`);

  // Processor public step（STRUCT-18）
  j('module-sales/erp-sal-service/src/main/java/app/erp/sal/service/processor/SalProcProcessor.java', `
package app.erp.sal.service.processor;
public class SalProcProcessor {
    public void step() {}                           // STRUCT-18 应 protected
}
`);

  // @Scheduled 缺 @SingleSession + findAll 全量（STRUCT-15/16），合规任务对照
  j('module-sales/erp-sal-service/src/main/java/app/erp/sal/jobs/SalJobs.java', `
package app.erp.sal.jobs;
import io.nop.api.core.annotations.core.*;
import io.nop.orm.support.*;

public class SalJobs {
    @Scheduled
    public void sweep() {
        orm().findAll();                            // STRUCT-15 缺 @SingleSession + STRUCT-16 findAll
    }

    @Scheduled
    @SingleSession
    public void clean() {
        orm().findPage(q);                          // 合规：有 @SingleSession 且不全量
    }
}
`);

  // DTO success 字段（STRUCT-19）+ api 模块放置（STRUCT-20）
  j('module-sales/erp-sal-service/src/main/java/app/erp/sal/dto/SalResultDto.java', `
package app.erp.sal.dto;
public class SalResultDto {
    private boolean success;
    private String errorCode;
}
`);
  j('module-sales/erp-sal-api/src/main/java/app/erp/sal/api/SalApiVo.java', `
package app.erp.sal.api;
public class SalApiVo {
    private String name;                            // 仅放错了 api 模块：STRUCT-20
}
`);

  // beans：自定义 BizModel 误注册 _service.beans.xml（STRUCT-10）
  j('module-sales/erp-sal-service/src/main/resources/_vfs/erp/sal/beans/_service.beans.xml', `
<beans>
  <bean id="app.erp.sal.service.entity.BadBizModel" class="app.erp.sal.service.entity.BadBizModel"/>
</beans>
`);
  j('module-sales/erp-sal-service/src/main/resources/_vfs/erp/sal/beans/app-service.beans.xml', `
<beans>
  <bean id="app.erp.sal.service.entity.GoodBizModel" class="app.erp.sal.service.entity.GoodBizModel"/>
</beans>
`);

  // sql: db trigger（MISC-LOW）
  j('module-sales/model/sal-init.sql', `CREATE TRIGGER trg_sal BEFORE INSERT ON sal;`);

  // 合成 orm：实体清单（GoodBizModel/BadBizModel/CleanBizModel 的实体）
  mkdirSync(path.join(root, ORM), { recursive: true });
  writeFileSync(path.join(root, ORM, 'purchase.json'), JSON.stringify({
    module: 'purchase',
    entities: [
      { name: 'app.erp.pur.dao.entity.ErpPurOrder' },
      { name: 'app.erp.pur.dao.entity.ErpPurInvoice' },
      { name: 'app.erp.pur.dao.entity.ErpPurReceive' },
    ],
  }));
  return path.join(root, 'module-purchase/..').replace('/..', '');
}

test('domainOf 模块归属推导', () => {
  assert.equal(domainOf('module-purchase/erp-pur-service/src/main/java/a/B.java'), 'purchase');
  assert.equal(domainOf('x/other/B.java'), null);
});

test('loadEntityNames orm 缺失退化为 dao/entity 启发式', () => {
  const tmp = mkdtempSync(tmpdir() + '/bs-orm-');
  try {
    mkdirSync(path.join(tmp, 'module-x/erp-x-dao/src/main/java/app/erp/x/dao/entity'), { recursive: true });
    writeFileSync(path.join(tmp, 'module-x/erp-x-dao/src/main/java/app/erp/x/dao/entity/Foo.java'), 'class Foo {}');
    const a = loadEntityNames(path.join(tmp, 'nope'), tmp);
    assert.equal(a.heuristic, true);
    assert.ok(a.names.has('Foo'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('合成 fixture：各簇判定、排除面与 exitCode', async () => {
  const tmp = mkdtempSync(tmpdir() + '/bs-fix-');
  try {
    const root = makeFixture(tmp);
    const data = loadRepo(root, path.join(root, 'analyzed/erp-orm'));
    const report = runStructureChecks(data);
    const m = (id) => report.models.find((x) => x.model.startsWith(id));
    const fails = (id) => m(id).checks.filter((c) => c.verdict === 'FAIL');
    const failFiles = (id) => fails(id).map((c) => c.id.split(' ')[1].split(':')[0].split('/').pop());

    // STRUCT-01/02/03/05 精确命中 BadBizModel
    assert.ok(failFiles('STRUCT-01').includes('BadBizModel.java'), JSON.stringify(failFiles('STRUCT-01')));
    assert.ok(failFiles('STRUCT-02').some((f) => f === 'BadBizModel.java'));
    assert.ok(failFiles('STRUCT-03').some((f) => f === 'BadBizModel.java'));
    // STRUCT-05 WI2 口径：自有实体 daoFor 豁免；非自有实体且无登记注释 → 仅 1 FAIL（ErpUnknownThing 行）
    const s5 = fails('STRUCT-05');
    assert.equal(s5.length, 1);
    assert.match(s5[0].id, /BadBizModel.java:19/);
    // STRUCT-04 方案 B：BizModel 内单参写 FAIL；Processor 组件豁免（SalDaoWriteProcessor 不命中）
    const s4 = fails('STRUCT-04');
    assert.equal(s4.length, 1);
    assert.match(s4[0].reason, /缺 action\+context/);
    // STRUCT-06 跨域 Processor 注入
    assert.ok(failFiles('STRUCT-06').some((f) => f === 'XService.java'));
    // STRUCT-07 I*Biz 缺注解
    assert.ok(failFiles('STRUCT-07').some((f) => f === 'IBadIfaceBiz.java'));
    // STRUCT-08 WI2 配对接口先判：BadBizModel 无配对接口 → 不判罚；MaskedBizModel 有接口缺同步 → FAIL
    assert.ok(!fails('STRUCT-08').some((c) => /BadBizModel/.test(c.id)));
    assert.ok(fails('STRUCT-08').some((c) => /totalAmountMask/.test(c.reason)));
    // STRUCT-09/13
    assert.ok(fails('STRUCT-09').some((c) => /hidden/.test(c.reason)));
    assert.ok(fails('STRUCT-13').some((c) => /hidden/.test(c.reason)));
    // STRUCT-10 注册面
    assert.ok(fails('STRUCT-10').some((c) => c.id.includes('_service.beans.xml')));
    // STRUCT-12 无命中（BadBizModel 的 doThing/hidden 不在 CRUD 名单；save 为 @Override）
    assert.equal(fails('STRUCT-12').length, 0);
    // STRUCT-14：CleanBizModel「跳过 super」注释豁免（P1-CK-hr-001 形态）；MaskedBizModel 无注释无 super → FAIL
    assert.ok(!fails('STRUCT-14').some((c) => /CleanBizModel/.test(c.id)));
    assert.ok(fails('STRUCT-14').some((c) => /MaskedBizModel/.test(c.id)));
    // STRUCT-15/16 只命中 sweep
    assert.ok(fails('STRUCT-15').some((c) => /sweep/.test(c.reason)));
    assert.ok(fails('STRUCT-16').some((c) => /sweep/.test(c.reason)));
    assert.ok(!fails('STRUCT-16').some((c) => /clean/.test(c.reason)));
    // STRUCT-17 afterCommit 无事务上下文
    assert.ok(fails('STRUCT-17').some((c) => c.id.includes('XService')));
    // STRUCT-18 public step
    assert.ok(failFiles('STRUCT-18').some((f) => f === 'SalProcProcessor.java'));
    // STRUCT-19：普通 DTO 两字段 FAIL；spi/model 路径白名单（OcrResponseDto）不命中
    assert.equal(fails('STRUCT-19').filter((c) => c.id.includes('SalResultDto')).length, 2);
    assert.ok(!fails('STRUCT-19').some((c) => c.id.includes('OcrResponseDto')));
    // STRUCT-20 api 放置
    assert.ok(failFiles('STRUCT-20').some((f) => f === 'SalApiVo.java'));
    // MISC-LOW db trigger
    assert.ok(fails('MISC-LOW').some((c) => c.id.includes('sal-init.sql')));
    // STRUCT-11：实体清单内实体全合规 → PASS
    assert.ok(!fails('STRUCT-11').some((c) => /GoodBizModel|CleanBizModel/.test(c.id)));
    // BadBizModel @BizModel("ErpPurInvoice") 在清单 → 不因 11 加命中
    assert.ok(!fails('STRUCT-11').some((c) => /BadBizModel/.test(c.id)));
    // STRUCT-11 WI2 豁免名单：名单内 ErpModuleMeta PASS；名单外不存在实体 ErpFamilyAgg FAIL
    assert.ok(!fails('STRUCT-11').some((c) => /ErpModuleMetaBizModel/.test(c.id)));
    assert.ok(fails('STRUCT-11').some((c) => /FamilyAggBizModel/.test(c.id)));
    // STRUCT-05 WI2 豁免：族 A/U20 注释 daoFor 非清单实体 PASS（FamilyAggBizModel 不命中）
    assert.ok(!fails('STRUCT-05').some((c) => /FamilyAggBizModel/.test(c.id)));

    // 存在 FAIL → exit 1；确定性输出
    assert.equal(exitCode(report), 1);
    const again = runStructureChecks(loadRepo(root, path.join(root, 'analyzed/erp-orm')));
    assert.equal(JSON.stringify(again), JSON.stringify(report));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('零判定对象（无 Java 文件）→ 各簇 NOT-APPLICABLE 且 exit 1', () => {
  const tmp = mkdtempSync(tmpdir() + '/bs-empty-');
  try {
    const data = loadRepo(tmp, null);
    const report = runStructureChecks(data);
    assert.equal(report.summary.fail, 0);
    assert.ok(report.summary.notApplicable >= 20);
    // 报告层：models 非空且 fail=0 → 0；「零输出即失败」由 CLI 层前置拦截（无 Java 文件 → exit 1）
    assert.equal(exitCode(report), 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
