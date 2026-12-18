// src/providers/systemone.mjs — oMLX multi-model typed-decision adapter.
//
// Same /v1/systemone wire shape as startlux, but oMLX requires a `model` field in
// the request body. The configured model is injected without mutating the caller's
// request object; an explicit `model` in the request still wins (defensive).

import { systemoneCommon } from './systemone-common.mjs';

export function systemoneProvider(modelConfig, { fetchImpl, requestJson }) {
  const common = systemoneCommon(modelConfig, 'systemone');
  return {
    adapter: 'systemone',
    async decide(request) {
      const body = { model: modelConfig.model, ...request };
      return common.decide(body, { fetchImpl, requestJson });
    },
  };
}
