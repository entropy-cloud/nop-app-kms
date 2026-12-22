// src/orchestrator/node-runner.mjs — shared per-stage execution logic.
//
// The state.yaml file is the sole authority: the node re-reads it, skips terminal
// stages, marks running/done/failed. Stages communicate halt ("agent arbitration
// required") via their return value; failures land on ctx.failed. Both orchestrator
// implementations (langgraph + sequential) drive exactly this function.

import { readState, writeState, stageStatus, markRunning, markDone, markFailed, markSkipped } from '../core/state.mjs';
import { isRetryable } from '../core/providers.mjs';

export async function executeStage(stageDef, ctx) {
  const state = await readState(ctx.outDir);
  const status = stageStatus(state, stageDef.name);
  if (status === 'done' || status === 'skipped') {
    ctx.log(`${stageDef.name}: already ${status} — skip`);
    return {};
  }
  if (stageDef.skip) {
    markSkipped(state, stageDef.name, stageDef.reason || 'disabled');
    await writeState(ctx.outDir, state);
    ctx.log(`${stageDef.name}: skipped (${stageDef.reason || 'disabled'})`);
    return {};
  }
  markRunning(state, stageDef.name);
  await writeState(ctx.outDir, state);
  ctx.log(`>>> ${stageDef.name}`);
  const started = Date.now();
  const maxAttempts = 1 + Math.max(0, Number(ctx.config.run?.stage_retry ?? 0));
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = (await stageDef.run(ctx)) || {};
      if (res.halt) {
        // stage stays 'running': an external agent arbitrates, then re-invokes with --resume
        ctx.halt = res.halt;
        ctx.log(`HALT ${stageDef.name}: ${res.halt}`);
        return res;
      }
      if (res.skipped) {
        // A stage that has nothing to do records skipped with its reason instead of
        // pretending to be done. A later stage may still run: checkOrder treats
        // skipped like done for the preceding stage.
        markSkipped(state, stageDef.name, String(res.skipped));
        await writeState(ctx.outDir, state);
        ctx.log(`<<< ${stageDef.name} skipped: ${res.skipped}`);
        return {};
      }
      markDone(state, stageDef.name);
      await writeState(ctx.outDir, state);
      ctx.log(`<<< ${stageDef.name} done in ${Math.round((Date.now() - started) / 1000)}s`);
      return {};
    } catch (e) {
      // only transport-level provider errors are retried; stage bugs fail immediately
      if (attempt < maxAttempts && isRetryable(e)) {
        ctx.log(`${stageDef.name}: retryable error (${e.kind}), attempt ${attempt}/${maxAttempts}`);
        continue;
      }
      markFailed(state, stageDef.name, e?.message || String(e));
      await writeState(ctx.outDir, state);
      ctx.failed = e;
      ctx.log(`FAILED ${stageDef.name}: ${e?.message || e}`);
      return { error: e };
    }
  }
  return {};
}
