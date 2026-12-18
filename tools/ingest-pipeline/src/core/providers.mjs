// src/core/providers.mjs — provider registry: protocol + builtin adapters.
//
// Two protocols only (design §4):
//   DecisionProvider.decide(requestObj) -> parsed decision JSON   (StartLux)
//   GenerativeProvider.complete({system, userPrefix, userData, params, images}) -> {text}
// The three separated prompt segments are part of the interface contract: prefix-cache
// friendliness is enforced at this boundary, not left to adapter discipline.
// Every adapter receives its fetch implementation via factory options (default global
// fetch) so contract tests run offline with injected fakes.

import { ProviderError, isProviderError, normalizeFetch, requestJson } from './http.mjs';
import { resolveModelRole } from '../config.mjs';
import { startluxProvider } from '../providers/startlux.mjs';
import { systemoneProvider } from '../providers/systemone.mjs';
import { openaiCompatProvider } from '../providers/openai-compat.mjs';

export { ProviderError, isProviderError };

const registry = new Map([
  ['startlux', startluxProvider],
  ['systemone', systemoneProvider],
  ['openai-compat', openaiCompatProvider],
]);

export function registerProvider(name, factory) {
  registry.set(name, factory);
}

export function makeProvider(modelConfig, { fetchImpl } = {}) {
  const factory = registry.get(modelConfig.adapter);
  if (!factory) {
    throw new ProviderError('protocol', `unknown provider adapter "${modelConfig.adapter}"` +
      ` (registered: ${[...registry.keys()].join(', ')})`);
  }
  return factory(modelConfig, { fetchImpl: normalizeFetch(fetchImpl), requestJson });
}

// Build every configured model role (classifier/arbiter/summarizer/vision/...),
// resolving inherit: adapters to concrete provider configs first.
export function makeProviders(config, opts = {}) {
  const roles = {};
  for (const role of Object.keys(config.models)) {
    roles[role] = makeProvider(resolveModelRole(config.models, role), opts);
  }
  return roles;
}

export function isRetryable(error) {
  return isProviderError(error) && ['conn', 'timeout', 'http'].includes(error.kind);
}
