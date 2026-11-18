// src/providers/openai-compat.mjs — chat/completions adapter (GenerativeProvider).
//
// Works against omlx / vLLM / LM Studio / any OpenAI-compatible endpoint.
// Three-segment assembly (design §5): system message is the static system segment;
// the single user message = static userPrefix (head) + dynamic userData (tail) so all
// calls of a stage share a byte-identical prefix. `images` extends the user message
// into OpenAI multimodal content parts (image_url with data: URLs).

import { ProviderError, resolveLlmToken, bearerHeaders } from '../core/http.mjs';

function userContent({ userPrefix, userData, images }) {
  const text = `${userPrefix}\n\n${userData}`;
  if (!images || !images.length) return text;
  const parts = [{ type: 'text', text }];
  for (const img of images) {
    // img: { dataBase64, mimeType } or { url }
    const url = img.url || `data:${img.mimeType || 'image/png'};base64,${img.dataBase64}`;
    parts.push({ type: 'image_url', image_url: { url } });
  }
  return parts;
}

export function openaiCompatProvider(modelConfig, { fetchImpl, requestJson }) {
  const base = String(modelConfig.endpoint || '').replace(/\/+$/, '');
  const url = `${base}/v1/chat/completions`;
  const timeoutMs = Number(modelConfig['timeout-ms'] || 600000);
  const defaultParams = modelConfig.params || {};
  // API-key auth is on whenever the service is bound to the LAN (see core/http.mjs).
  const authHeaders = bearerHeaders(resolveLlmToken(modelConfig));
  // Qwen3 thinking-mode suppression: omlx honors the vLLM-style template kwarg
  // (probed 2026-10-12: clean output + finish=stop vs reasoning chatter + finish=length);
  // prompt-level /no_think soft switches do NOT work on omlx.
  const chatTemplateKwargs = modelConfig.chat_template_kwargs || null;
  return {
    adapter: 'openai-compat',
    async complete({ system, userPrefix, userData, params = {}, images = null }) {
      const body = {
        model: modelConfig.model,
        ...(chatTemplateKwargs ? { chat_template_kwargs: chatTemplateKwargs } : {}),
        ...defaultParams,
        ...params,
        stream: false,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userContent({ userPrefix, userData, images }) },
        ],
      };
      const json = await requestJson(fetchImpl, url, body, { timeoutMs, headers: authHeaders });
      const choice = json?.choices?.[0];
      const text = choice?.message?.content;
      if (typeof text !== 'string') {
        throw new ProviderError('protocol', `openai-compat response missing choices[0].message.content: ${JSON.stringify(json).slice(0, 120)}`);
      }
      return { text, usage: json.usage || null, finish_reason: choice.finish_reason || null };
    },
  };
}
