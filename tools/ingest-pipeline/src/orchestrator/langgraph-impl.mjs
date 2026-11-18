// src/orchestrator/langgraph-impl.mjs — LangGraph.js wiring of the stage table.
//
// This is the ONLY file in the package that imports @langchain/langgraph (design §4).
// The graph is mechanical: one node per stage (each driving executeStage), linear
// edges, and a conditional edge after every node — halt -> END. Node state is a single
// channel; the real state lives in state.yaml on disk.

import { StateGraph, Annotation, END } from '@langchain/langgraph';
import { executeStage } from './node-runner.mjs';

export async function runPipeline(stageTable, ctx, { until = null } = {}) {
  const PipeState = Annotation.Root({
    step: Annotation({ reducer: (_prev, next) => next, default: () => 'start' }),
  });
  const g = new StateGraph(PipeState);
  const routeFrom = (stageDef, nextName) => () => {
    if (ctx.halt || ctx.failed) return END;
    if (until && stageDef.name === until) return END;
    return nextName || END;
  };
  for (let i = 0; i < stageTable.length; i++) {
    const stageDef = stageTable[i];
    const nextName = i + 1 < stageTable.length ? stageTable[i + 1].name : null;
    g.addNode(stageDef.name, async () => {
      await executeStage(stageDef, ctx);
      return { step: stageDef.name };
    });
    g.addConditionalEdges(stageDef.name, routeFrom(stageDef, nextName));
  }
  g.addEdge('__start__', stageTable[0].name);
  const app = g.compile();
  await app.invoke({ step: 'start' }, { recursionLimit: stageTable.length * 2 + 10 });
  return ctx;
}
