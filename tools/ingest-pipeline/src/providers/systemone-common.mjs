// src/providers/systemone-common.mjs — shared typed-decision protocol helper.
//
// Both decision adapters POST to <endpoint>/v1/systemone and share bearer-token
// resolution, error mapping (via requestJson), and the answers-object check.
// The only difference is the request body each adapter passes in: startlux sends
// the rendered request verbatim; systemone injects a `model` field.

import { ProviderError, resolveLlmToken, bearerHeaders } from '../core/http.mjs';

export function systemoneCommon(modelConfig, adapterName) {
  const base = String(modelConfig.endpoint || '').replace(/\/+$/, '');
  const url = `${base}/v1/systemone`;
  const timeoutMs = Number(modelConfig['timeout-ms'] || 120000);
  // Both decision services take --api-keys-file when bound to the LAN (core/http.mjs).
  const authHeaders = bearerHeaders(resolveLlmToken(modelConfig, modelConfig.endpoint));
  return {
    url,
    timeoutMs,
    authHeaders,
    async decide(request, { fetchImpl, requestJson }) {
      const json = await requestJson(fetchImpl, url, request, { timeoutMs, headers: authHeaders });
      if (!json || typeof json !== 'object' || !json.answers) {
        throw new ProviderError('protocol', `${adapterName} response missing answers: ${JSON.stringify(json).slice(0, 120)}`);
      }
      return json;
    },
  };
}
