// src/providers/startlux.mjs — StartLux typed decision protocol adapter (DecisionProvider).
//
// POSTs the rendered request object to <endpoint>/v1/systemone; the response carries
// answers.<q>.{choice,confidence,probabilities}. The three-segment prompt separation
// deliberately does not apply here: the protocol takes a single typed state string
// (sub-second decisions, no prefix-cache payoff — design §5 rule 3).

import { ProviderError, resolveLlmToken, bearerHeaders } from '../core/http.mjs';

export function startluxProvider(modelConfig, { fetchImpl, requestJson }) {
  const base = String(modelConfig.endpoint || '').replace(/\/+$/, '');
  const url = `${base}/v1/systemone`;
  const timeoutMs = Number(modelConfig['timeout-ms'] || 120000);
  // The decision service takes --api-keys-file when bound to the LAN (core/http.mjs).
  const authHeaders = bearerHeaders(resolveLlmToken(modelConfig));
  return {
    adapter: 'startlux',
    async decide(request) {
      const json = await requestJson(fetchImpl, url, request, { timeoutMs, headers: authHeaders });
      if (!json || typeof json !== 'object' || !json.answers) {
        throw new ProviderError('protocol', `startlux response missing answers: ${JSON.stringify(json).slice(0, 120)}`);
      }
      return json;
    },
  };
}
