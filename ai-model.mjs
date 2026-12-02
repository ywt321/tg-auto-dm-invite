import { AccountError } from './personal-accounts.mjs';

export function modelEndpoint(address) {
  let url;
  try { url = new URL(address); }
  catch { throw new AccountError(400, 'AI 服务地址不是有效 URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new AccountError(400, 'AI 服务地址只支持 HTTP 或 HTTPS');

  const path = url.pathname.replace(/\/+$/, '');
  const anthropic = path.endsWith('/v1/messages') || path.endsWith('/anthropic');
  if (anthropic) url.pathname = path.endsWith('/v1/messages') ? path : path + '/v1/messages';
  else url.pathname = path.endsWith('/chat/completions') ? path : path + '/chat/completions';
  return { url, anthropic };
}

export async function completeModel({ baseUrl, model, apiKey }, messages, maxTokens = 1200) {
  if (!baseUrl) throw new AccountError(400, '请填写模型服务地址');
  const { url, anthropic } = modelEndpoint(baseUrl);
  if (!model) throw new AccountError(400, anthropic ? '请填写 Azure Foundry 中的 Claude 部署名称' : '请填写模型名称');
  if (anthropic && !apiKey) throw new AccountError(400, '请填写模型服务的 API Key');

  const headers = { 'Content-Type': 'application/json' };
  const payload = { model, messages, max_tokens: maxTokens };
  if (anthropic) {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    const system = messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
    if (system) payload.system = system;
    payload.messages = messages.filter(message => message.role !== 'system');
  } else {
    payload.temperature = 0.7;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  }

  let response;
  try {
    response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(45_000) });
  } catch (error) {
    if (error.name === 'TimeoutError') throw new AccountError(504, 'AI 服务响应超时，请检查网络后重试');
    throw new AccountError(502, '无法连接 AI 服务，请检查服务地址及工作台的网络连接');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const status = response.status;
    if (status === 401 || status === 403) throw new AccountError(502, `AI 服务拒绝认证（HTTP ${status}），请核对 API Key 和部署权限`);
    if (status === 404) throw new AccountError(502, 'AI 服务未找到接口或部署（HTTP 404），请核对服务地址和模型名称');
    const detail = typeof result?.error?.message === 'string' ? result.error.message : '';
    const safeDetail = apiKey ? detail.replaceAll(apiKey, '[已隐藏]') : detail;
    throw new AccountError(502, `AI 服务请求失败（HTTP ${status}）${safeDetail ? ' ' + safeDetail.slice(0, 500) : ''}`);
  }
  const text = anthropic
    ? (Array.isArray(result?.content) ? result.content : []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
    : result?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new AccountError(502, 'AI 服务没有返回文本');
  return text.trim();
}
