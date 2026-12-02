import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from 'teleproto';
import { engagementContext, engagementInput, generateEngagement } from '../src/group-engagement.mjs';
import { personalDialogs, requireEngagementGroup } from '../src/personal-chats.mjs';

test('engagement only accepts a group and bounded operator-authored notes', () => {
  assert.deepEqual(engagementInput({ id: '-1001', brief: ' 入门讨论 ' }), { id: '-1001', brief: '入门讨论', goal: '' });
  for (const value of [null, [], { id: '1', brief: 'valid' }, { id: '-1001', brief: ' ' },
    { id: '-1001', brief: 'a'.repeat(1401) }, { id: '-1001', brief: 'valid', goal: 123 },
    { id: '-1001', brief: 'valid', goal: 'a'.repeat(241) }, { id: '-1001', brief: 'valid', messages: [] }]) {
    assert.throws(() => engagementInput(value), { status: 400 });
  }
});

test('model receives only style and the two operator fields, and can recommend silence', async () => {
  const input = engagementInput({ id: '-1001', brief: '入门讨论', goal: '征集经验' });
  const persona = { alias: '内部备注', role: '管理员', language: '简体中文', tone: '简洁', guidelines: '不用表情' };
  const result = await generateEngagement(input, persona, async ([system, user]) => {
    assert.equal(system.role, 'system');
    assert.equal(user.role, 'user');
    assert.deepEqual(JSON.parse(user.content), { role: '管理员', language: '简体中文', tone: '简洁', guidelines: '不用表情', brief: '入门讨论', goal: '征集经验' });
    return '```json\n{"analysis":"讨论仍在继续，先不插话。","draft":""}\n```';
  });
  assert.deepEqual(result, { analysis: '讨论仍在继续，先不插话。', draft: '' });
  assert.deepEqual(await generateEngagement(input, {}, async () => '{"analysis":" 适合追问 ","draft":" 大家的经验是什么？ "}'), { analysis: '适合追问', draft: '大家的经验是什么？' });
  await assert.rejects(generateEngagement(input, persona, async () => 'invalid'), { status: 502 });
  await assert.rejects(generateEngagement(input, persona, async () => '{"analysis":"判断","draft":null}'), { status: 502 });
  await assert.rejects(generateEngagement(input, persona, async () => { throw new Error('provider internals'); }), { status: 502, message: '未能生成互动建议，请检查 AI 模型配置与连接' });
});

test('group context clips recent text, hides sender details and resolves only eligible reply references', async () => {
  const now = Date.UTC(2026, 10, 24);
  const date = now / 1000;
  const messages = engagementContext([
    { id: 21, date, senderId: '77', message: '有没有人用过这款？' },
    { id: 22, date, senderId: '88', message: '问一下 @member，链接 https://example.test' },
    { id: 23, date, senderId: '99', message: '本方之前的回答' },
    { id: 24, date: date - 90_000, senderId: '77', message: '昨天前的消息' },
  ], new Set(['99']), { now, afterReply: 21 });
  const input = { brief: '讨论使用经验', context: { title: '交流', messages } };
  const drafted = await generateEngagement(input, {}, async ([, user]) => {
    const { recent } = JSON.parse(user.content);
    assert.equal(recent.length, 3);
    assert.deepEqual(recent[1], { ref: 2, speaker: '成员2', text: '问一下 [提及]，链接 [链接]', canReply: true });
    assert.equal(recent[0].canReply, false);
    assert.equal(recent[2].canReply, false);
    return '{"analysis":"接着回复","draft":"你是在哪个平台兑换的？🙂","replyTo":2}';
  });
  assert.equal(drafted.replyTo, 22);
  assert.equal(drafted.draft, '你是在哪个平台兑换的');
  assert.equal((await generateEngagement(input, {}, async () => '{"analysis":"新问题","draft":"哪种更方便？","replyTo":3}')).replyTo, undefined);
});

test('engagement target is a group discovered by this account, not a channel or a private chat', async () => {
  const group = new Api.Channel({ id: 1n, accessHash: 72n, title: 'Group', megagroup: true });
  const channel = new Api.Channel({ id: 2n, accessHash: 73n, title: 'Channel', broadcast: true, creator: true });
  const user = new Api.User({ id: 3n, accessHash: 74n, firstName: 'User' });
  const client = { async invoke(req) {
    assert.ok(req instanceof Api.messages.GetDialogs);
    return { className: 'messages.Dialogs', users: [user], chats: [group, channel], messages: [], dialogs: [
      { className: 'Dialog', peer: new Api.PeerChannel({ channelId: group.id }) },
      { className: 'Dialog', peer: new Api.PeerChannel({ channelId: channel.id }) },
      { className: 'Dialog', peer: new Api.PeerUser({ userId: user.id }) },
    ] };
  } };
  assert.throws(() => requireEngagementGroup(client, '-1001'), { status: 404 });
  await personalDialogs(client, 0);
  assert.doesNotThrow(() => requireEngagementGroup(client, '-1001'));
  assert.throws(() => requireEngagementGroup({}, '-1001'), { status: 404 });
  assert.throws(() => requireEngagementGroup(client, '-1002'), { status: 403 });
  assert.throws(() => requireEngagementGroup(client, '3'), { status: 403 });
});
