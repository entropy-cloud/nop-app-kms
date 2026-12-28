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
        daoProvider().daoFor(ErpPurInvoice.class);  // STRUCT-05 dao 直取
    }

    @BizMutation
    public ErpPurInvoice hidden(ErpPurInvoice x) {  // STRUCT-09 参数缺 @Name；STRUCT-13 末参非 context
        return x;
    }

    public void extraPublic() {}                    // STRUCT-08 未同步 I*Biz（且无 I* 接口）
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
    assert.ok(failFiles('STRUCT-05').some((f) => f === 'BadBizModel.java'));
    // STRUCT-04 命中缺参 saveEntity（合规三参不命中）
    const s4 = fails('STRUCT-04');
    assert.equal(s4.length, 1);
    assert.match(s4[0].reason, /缺 action\+context/);
    // STRUCT-06 跨域 Processor 注入
    assert.ok(failFiles('STRUCT-06').some((f) => f === 'XService.java'));
    // STRUCT-07 I*Biz 缺注解
    assert.ok(failFiles('STRUCT-07').some((f) => f === 'IBadIfaceBiz.java'));
    // STRUCT-08 public 未同步（BadBizModel 无配对接口 → over 近似命中）
    assert.ok(fails('STRUCT-08').some((c) => /extraPublic/.test(c.reason)));
    // STRUCT-09/13
    assert.ok(fails('STRUCT-09').some((c) => /hidden/.test(c.reason)));
    assert.ok(fails('STRUCT-13').some((c) => /hidden/.test(c.reason)));
    // STRUCT-10 注册面
    assert.ok(fails('STRUCT-10').some((c) => c.id.includes('_service.beans.xml')));
    // STRUCT-12 无命中（BadBizModel 的 doThing/hidden 不在 CRUD 名单；save 为 @Override）
    assert.equal(fails('STRUCT-12').length, 0);
    // STRUCT-14 无命中（CleanBizModel 带 super）
    assert.equal(fails('STRUCT-14').length, 0);
    // STRUCT-15/16 只命中 sweep
    assert.ok(fails('STRUCT-15').some((c) => /sweep/.test(c.reason)));
    assert.ok(fails('STRUCT-16').some((c) => /sweep/.test(c.reason)));
    assert.ok(!fails('STRUCT-16').some((c) => /clean/.test(c.reason)));
    // STRUCT-17 afterCommit 无事务上下文
    assert.ok(fails('STRUCT-17').some((c) => c.id.includes('XService')));
    // STRUCT-18 public step
    assert.ok(failFiles('STRUCT-18').some((f) => f === 'SalProcProcessor.java'));
    // STRUCT-19 DTO success/errorCode 两字段
    assert.equal(fails('STRUCT-19').filter((c) => c.id.includes('SalResultDto')).length, 2);
    // STRUCT-20 api 放置
    assert.ok(failFiles('STRUCT-20').some((f) => f === 'SalApiVo.java'));
    // MISC-LOW db trigger
    assert.ok(fails('MISC-LOW').some((c) => c.id.includes('sal-init.sql')));
    // STRUCT-11：实体清单内实体全合规 → PASS
    assert.ok(!fails('STRUCT-11').some((c) => /GoodBizModel|CleanBizModel/.test(c.id)));
    // BadBizModel @BizModel("ErpPurInvoice") 在清单 → 不因 11 加命中
    assert.ok(!fails('STRUCT-11').some((c) => /BadBizModel/.test(c.id)));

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
