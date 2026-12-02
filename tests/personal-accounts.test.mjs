import { test } from 'node:test';
import assert from 'node:assert/strict';
import bigInt from 'big-integer';
import { Api } from 'teleproto';
import { cancelPhoneCode, phoneLoginStatus, requestPhoneCode } from '../src/phone-login.mjs';
import { accountPersona, joinPublicGroup, joinTarget, normalizeAccountIssues, normalizeAccountModules, parseTelegramCredentials, searchPublicGroups, searchTarget, tgAccountError, telegramSendError } from '../src/personal-accounts.mjs';

const id = '9007199254740955';
const entity = (overrides = {}) => ({ className: 'Channel', id: bigInt(id), title: 'Open Source', username: 'example_group', megagroup: true, left: true, accessHash: bigInt(98765), ...overrides });
const resolve = (chat = entity()) => ({ chats: [chat], peer: new Api.PeerChannel({ channelId: chat.id }) });

test('phone login reads the Telegram response and exposes only public status fields', async () => {
  for (const [type, delivery] of [[new Api.auth.SentCodeTypeApp({ length: 5 }), 'telegram'], [new Api.auth.SentCodeTypeSms({ length: 5 }), 'sms']]) {
    let calls = 0;
    const client = { invoke: async request => {
      assert.ok(request instanceof Api.auth.SendCode);
      calls++;
      return new Api.auth.SentCode({ type, phoneCodeHash: 'internal-hash', nextType: new Api.auth.CodeTypeCall(), timeout: 60 });
    } };
    const result = await requestPhoneCode(client, '+12025550123', { apiId: 1, apiHash: 'test' });
    assert.equal(calls, 1);
    assert.equal(result.delivery, delivery);
    const status = phoneLoginStatus({ ...result, id: 'test', stage: 'code', expiresAt: Date.now() + 300_000 }, true);
    assert.equal(status.resumed, true);
    assert.equal(status.delivery, delivery);
    assert.equal(status.sentType, type.className.slice(5));
    assert.equal(status.nextType, 'CodeTypeCall');
    assert.equal(status.timeout, 60);
    assert.equal('phoneCodeHash' in status, false);
  }
  assert.throws(() => phoneLoginStatus({ failure: new Error('timeout') }), /timeout/);
});

test('explicit cancellation uses the current phone challenge and does not request a new code', async () => {
  const pending = { phone: '+12025550123', phoneCodeHash: 'test', stage: 'code', client: { invoke: async request => {
    assert.ok(request instanceof Api.auth.CancelCode);
    assert.equal(request.phoneCodeHash, 'test');
    return true;
  } } };
  await cancelPhoneCode(pending);
  assert.equal(pending.busy, false);
  await assert.rejects(cancelPhoneCode({ ...pending, busy: true }), /无法取消/);
});

test('normalizes application credentials and rejects invalid ID/hash formats', () => {
  assert.deepEqual(parseTelegramCredentials({ apiId: ' 123456 ', apiHash: ` ${'AB'.repeat(16)} ` }), { apiId: 123456, apiHash: 'ab'.repeat(16) });
  const apiHash = 'ab'.repeat(16);
  for (const apiId of [0, '1e2', '0x12', 2147483648, [123], null]) assert.throws(() => parseTelegramCredentials({ apiId, apiHash }), { status: 400 });
  for (const invalidHash of ['abcdef', 'g'.repeat(32), ['ab'.repeat(16)], null]) assert.throws(() => parseTelegramCredentials({ apiId: '123456', apiHash: invalidHash }), { status: 400 });
});

test('accepts keywords and public usernames, rejects private and deceptive links', () => {
  assert.deepEqual(searchTarget(' 开源 '), { query: '开源' });
  assert.deepEqual(searchTarget('@example_group'), { username: 'example_group' });
  assert.deepEqual(searchTarget('https://t.me/example_group/'), { username: 'example_group' });
  for (const query of ['https://t.me/+invite', 'https://t.me/joinchat/invite', 'https://t.me.evil.invalid/example_group', '@foo/bar', 'a']) assert.throws(() => searchTarget(query), { status: 400 });
});

test('keyword discovery keeps only public group peers and ranks available counts', async () => {
  const chats = [entity(), entity({ id: bigInt(2), participantsCount: 2000, username: 'larger_group', left: false }), entity({ id: bigInt(3), megagroup: false }), entity({ id: bigInt(4), username: undefined }), entity({ id: bigInt(5), participantsCount: 5000 })];
  const client = { invoke: async request => {
    assert.ok(request instanceof Api.contacts.Search);
    assert.equal(request.q, 'open source');
    return { myResults: [], results: chats.slice(0, 4).map(chat => new Api.PeerChannel({ channelId: chat.id })), chats };
  } };
  const result = await searchPublicGroups(client, Api, searchTarget('open source'));
  assert.deepEqual(result.map(group => [group.id, group.participantsCount, group.status]), [['2', 2000, 'joined'], [id, null, 'available']]);
  assert.equal('accessHash' in result[0], false);
});

test('requires confirmation and will not join a changed target or a broadcast channel', async () => {
  for (const bad of [null, [{ username: 'example_group' }], { username: 'example_group', groupId: id }, { username: 'example_group', groupId: Number(id), confirmed: true }]) assert.throws(() => joinTarget(bad), { status: 400 });
  const target = joinTarget({ username: 'example_group', groupId: id, confirmed: true });
  for (const chat of [entity({ id: bigInt(12345) }), entity({ megagroup: false })]) {
    const client = { invoke: async request => { assert.ok(request instanceof Api.contacts.ResolveUsername); return resolve(chat); } };
    await assert.rejects(joinPublicGroup(client, Api, target), { status: 409 });
  }
});

test('resolves the group again before joining and distinguishes approval from membership', async () => {
  for (const expected of ['requested', 'joined']) {
    const client = { invoke: async request => {
      if (request instanceof Api.contacts.ResolveUsername) return resolve(entity({ joinRequest: expected === 'requested' }));
      assert.ok(request instanceof Api.channels.JoinChannel);
      assert.equal(String(request.channel.channelId), id);
      if (expected === 'requested') throw Object.assign(new Error(), { errorMessage: 'INVITE_REQUEST_SENT' });
      return {};
    } };
    assert.equal((await joinPublicGroup(client, Api, { username: 'example_group', groupId: id })).status, expected);
  }
});

test('validates bounded persona fields and never accepts unknown fields', () => {
  assert.deepEqual(accountPersona({ alias: ' Local ', tone: ' direct ', sessionEnc: 'not allowed' }, true), { alias: 'Local', role: '', language: '', tone: 'direct', guidelines: '' });
  assert.throws(() => accountPersona({ guidelines: 'a'.repeat(1201) }, true), { status: 400 });
  assert.throws(() => accountPersona({ tone: ['direct'] }, true), { status: 400 });
});

test('returns safe Telegram errors and reports wait times', () => {
  assert.equal(tgAccountError({ errorMessage: 'FLOOD_WAIT_13' }).status, 429);
  assert.match(tgAccountError({ seconds: 8 }).message, /8/);
  assert.equal(tgAccountError({ errorMessage: 'SESSION_REVOKED' }).status, 409);
  assert.doesNotMatch(tgAccountError(new Error('private secret')).message, /private secret/);
});

test('send diagnostics distinguish recipient errors, account restrictions, and unknown delivery', () => {
  const rpc = (code, errorMessage) => Object.assign(new Error('raw internal message'), { code, errorMessage });
  for (const code of ['PEER_ID_INVALID', 'USER_PRIVACY_RESTRICTED', 'ALLOW_PAYMENT_REQUIRED_12']) {
    const result = telegramSendError(rpc(400, code));
    assert.deepEqual([result.status, result.scope, result.rpcCode], [403, 'recipient', code]);
  }
  for (const code of ['PEER_FLOOD', 'FLOOD_WAIT_20']) {
    const result = telegramSendError(rpc(400, code));
    assert.deepEqual([result.status, result.scope, result.rpcCode], [429, 'account', code]);
  }
  const unknown = telegramSendError(rpc(500, 'UNEXPECTED_RPC_ERROR'));
  assert.deepEqual([unknown.status, unknown.scope, unknown.rpcCode], [502, 'unknown', 'UNEXPECTED_RPC_ERROR']);
  const network = telegramSendError(rpc(500, 'session with sensitive data'));
  assert.equal(network.scope, 'unknown');
  assert.equal(network.rpcCode, undefined);
  assert.doesNotMatch(network.message, /sensitive|internal/);
});

test('normalizes account modules and issue scopes safely', () => {
  assert.deepEqual(normalizeAccountModules(['invite', 'dm', 'invite']), ['dm', 'invite']);
  assert.deepEqual(normalizeAccountModules(['dm', 'unknown'], false), ['dm']);
  assert.throws(() => normalizeAccountModules(['dm', 'unknown'], true), { status: 400 });
  assert.throws(() => normalizeAccountModules('dm', true), { status: 400 });

  const issues = normalizeAccountIssues({
    dm: { code: 'PEER_FLOOD', message: '私发受限', at: '2026-11-30T08:00:00.000Z' },
    invalidScope: { code: 'IGNORED' },
  });
  assert.deepEqual(Object.keys(issues), ['dm']);
  assert.equal(issues.dm.code, 'PEER_FLOOD');
  assert.equal(issues.dm.message, '私发受限');
});
