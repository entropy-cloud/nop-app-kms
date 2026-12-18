// src/providers/startlux.mjs — StartLux typed decision protocol adapter (DecisionProvider).
//
// POSTs the rendered request object to <endpoint>/v1/systemone; the response carries
// answers.<q>.{choice,confidence,probabilities}. The three-segment prompt separation
// deliberately does not apply here: the protocol takes a single typed state string
// (sub-second decisions, no prefix-cache payoff — design §5 rule 3).
// StartLux bakes its model into the server, so the request body is sent verbatim.

import { systemoneCommon } from './systemone-common.mjs';

export function startluxProvider(modelConfig, { fetchImpl, requestJson }) {
  const common = systemoneCommon(modelConfig, 'startlux');
  return {
    adapter: 'startlux',
    async decide(request) {
      return common.decide(request, { fetchImpl, requestJson });
    },
  };
}
