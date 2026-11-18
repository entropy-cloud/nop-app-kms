// src/orchestrator/sequential.mjs — dependency-free sequential executor.
//
// Same contract as langgraph-impl: run the stage table in order, stop on halt/failed
// or after the `until` stage. Use via orchestrator.impl: sequential when
// @langchain/langgraph is unavailable or undesired.

import { executeStage } from './node-runner.mjs';

export async function runPipeline(stageTable, ctx, { until = null } = {}) {
  for (const stageDef of stageTable) {
    await executeStage(stageDef, ctx);
    if (ctx.halt || ctx.failed) break;
    if (until && stageDef.name === until) break;
  }
  return ctx;
}
