import test from 'node:test';
import assert from 'node:assert/strict';
import { completeModel } from '../src/ai-model.mjs';

const messages = [
  { role: 'system', content: 'Answer briefly.' },
  { role: 'user', content: 'Reply OK.' },
];

test('Azure Claude uses the Messages endpoint, Anthropic headers and content blocks', async t => {
  const baseUrl = 'https://example.test/anthropic/v1/messages';
  const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, baseUrl);
    assert.equal(options.headers['x-api-key'], 'test-key');
    assert.equal(options.headers['anthropic-version'], '2023-06-01');
    assert.equal(options.headers.Authorization, undefined);
    const payload = JSON.parse(options.body);
    assert.equal(payload.model, 'test-deployment');
    assert.equal(payload.max_tokens, 64);
    assert.equal(Object.hasOwn(payload, 'temperature'), false);
    assert.equal(payload.system, messages[0].content);
    assert.deepEqual(payload.messages, [messages[1]]);
    return Response.json({ content: [{ type: 'thinking', thinking: 'skip' }, { type: 'text', text: 'OK' }] });
  });
  const config = { baseUrl, model: 'test-deployment' };
  await assert.rejects(completeModel(config, messages), { status: 400, message: '请填写模型服务的 API Key' });
  assert.equal(request.mock.callCount(), 0);
  assert.equal(await completeModel({ ...config, apiKey: 'test-key' }, messages, 64), 'OK');
});

test('OpenAI-compatible services still use Chat Completions', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    assert.equal(JSON.parse(options.body).temperature, 0.7);
    assert.equal(JSON.parse(options.body).system, undefined);
    assert.deepEqual(JSON.parse(options.body).messages, messages);
    return Response.json({ choices: [{ message: { content: 'OK' } }] });
  });
  assert.equal(await completeModel({ baseUrl: 'http://127.0.0.1:8000/v1/', model: 'local', apiKey: 'test-key' }, messages), 'OK');
});
