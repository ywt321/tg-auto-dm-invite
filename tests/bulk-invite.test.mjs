import test from 'node:test';
import assert from 'node:assert/strict';
import { recordBulkRun } from '../src/bulk-history.mjs';
import {
  classifyInviteError,
  createBulkInviteRunner,
  normalizeInviteConfig,
  parseInviteGroups,
  parseInviteUsers,
} from '../src/bulk-invite.mjs';

test('parseInviteUsers parses numeric IDs, phone numbers, @usernames, and t.me links with deduplication', () => {
  const users = parseInviteUsers(`
    100000000001
    +14155550101
    https://t.me/+14155550102
    1-415-555-0103
    @Alice_Dev
    https://t.me/alice_dev
    not a valid line
    100000000001
    100000000002
  `);
  assert.deepEqual(users, [
    { raw: '100000000001', kind: 'id', value: '100000000001' },
    { raw: '+14155550101', kind: 'phone', value: '+14155550101' },
    { raw: 'https://t.me/+14155550102', kind: 'phone', value: '+14155550102' },
    { raw: '1-415-555-0103', kind: 'phone', value: '14155550103' },
    { raw: '@Alice_Dev', kind: 'username', value: 'Alice_Dev' },
    { raw: '100000000002', kind: 'id', value: '100000000002' },
  ]);
});

test('parseInviteGroups parses invite hashes, public links, usernames, and numeric IDs', () => {
  const groups = parseInviteGroups(`
    https://t.me/+ExampleInviteHash01
    https://t.me/joinchat/AbCdEf12345
    https://t.me/my_public_group
    @another_group
    -1001234567890
  `);
  assert.deepEqual(groups, [
    { raw: 'https://t.me/+ExampleInviteHash01', kind: 'invite', value: 'ExampleInviteHash01' },
    { raw: 'https://t.me/joinchat/AbCdEf12345', kind: 'invite', value: 'AbCdEf12345' },
    { raw: 'https://t.me/my_public_group', kind: 'username', value: 'my_public_group' },
    { raw: '@another_group', kind: 'username', value: 'another_group' },
    { raw: '-1001234567890', kind: 'id', value: '-1001234567890' },
  ]);
});

test('normalizeInviteConfig bounds delays and preserves flags', () => {
  const cfg = normalizeInviteConfig({ minDelaySec: 8, maxDelaySec: 3, perAccountLimit: -5, leaveAfterDone: true });
  assert.equal(cfg.minDelaySec, 8);
  assert.equal(cfg.maxDelaySec, 8);
  assert.equal(cfg.perAccountLimit, 0);
  assert.equal(cfg.leaveAfterDone, true);
  assert.equal(cfg.disableOnLimit, true);
});

test('classifyInviteError distinguishes account limits and group stops', () => {
  assert.deepEqual(classifyInviteError({ errorMessage: 'PEER_FLOOD' }), {
    code: 'PEER_FLOOD',
    seconds: 0,
    isAccountLimit: true,
    isGroupStop: false,
  });
  assert.deepEqual(classifyInviteError({ errorMessage: 'CHAT_MEMBER_ADD_FAILED' }), {
    code: 'CHAT_MEMBER_ADD_FAILED',
    seconds: 0,
    isAccountLimit: false,
    isGroupStop: true,
  });
  assert.equal(classifyInviteError({ errorMessage: 'FLOOD_WAIT_45', seconds: 45 }).isAccountLimit, true);
});

test('createBulkInviteRunner executes invites, enforces limits, and records failures', async () => {
  const runs = [];
  let stored;
  const persist = async () => { stored = structuredClone(runs); };
  const Api = {
    messages: {
      CheckChatInvite: class { constructor(a) { Object.assign(this, a); } },
      ImportChatInvite: class { constructor(a) { Object.assign(this, a); } },
      AddChatUser: class { constructor(a) { Object.assign(this, a); } },
    },
    channels: {
      InviteToChannel: class { constructor(a) { Object.assign(this, a); } },
      JoinChannel: class { constructor(a) { Object.assign(this, a); } },
      LeaveChannel: class { constructor(a) { Object.assign(this, a); } },
    },
    contacts: {
      ResolveUsername: class { constructor(a) { Object.assign(this, a); } },
      AddContact: class { constructor(a) { Object.assign(this, a); } },
    },
    users: {
      GetUsers: class { constructor(a) { Object.assign(this, a); } },
    },
    InputUser: class { constructor(a) { Object.assign(this, a); } },
  };
  const utils = {
    getInputChannel: e => ({ channelId: e.id }),
    getInputUser: e => ({ userId: e.id }),
  };

  let invitedCount = 0;
  const fakeClient = {
    async getInputEntity(id) {
      if (String(id) === '222') throw Object.assign(new Error('USER_INVALID'), { errorMessage: 'USER_INVALID' });
      return { userId: id };
    },
    async invoke(req) {
      if (req instanceof Api.messages.CheckChatInvite) {
        return { className: 'ChatInviteAlready', chat: { className: 'Channel', id: 999n, accessHash: 1n } };
      }
      if (req instanceof Api.channels.InviteToChannel) {
        invitedCount += 1;
        return { ok: true };
      }
      return {};
    },
  };

  const runner = createBulkInviteRunner({
    getClient: () => fakeClient,
    accountLabel: a => a.name,
    sleep: async () => {},
    loadTeleproto: async () => ({ Api, utils }),
    recordRun: details => recordBulkRun(runs, persist, 'invite', details),
  });

  await runner.start({
    accounts: [{ id: 'acc-1', name: 'Account 1' }],
    usersText: '111\n222\n333',
    groupsText: 'https://t.me/+TestInviteHash',
    config: { minDelaySec: 0, maxDelaySec: 0, perAccountLimit: 5, perAccountGroupLimit: 0 },
  });

  await new Promise(resolve => setTimeout(resolve, 30));
  const state = runner.state();
  assert.equal(state.running, false);
  assert.equal(state.success, 2);
  assert.equal(state.failed, 1);
  assert.equal(invitedCount, 2);
  assert.deepEqual(state.failedItems, [{ user: '222', group: 'https://t.me/+TestInviteHash', error: 'USER_INVALID' }]);
  assert.equal(stored[0].state, 'partial');
  assert.deepEqual(stored[0].accounts, ['Account 1']);
  assert.equal(stored[0].results.find(row => row.user === '222').error, 'USER_INVALID');
  assert.match(stored[0].logs.at(-1).message, /工作完成/);
  assert.equal(state.pendingUsers.length, 0);
  assert.equal(state.results.length, 3);
});

test('createBulkInviteRunner runs multiple accounts concurrently, caches group lookup, and enforces perGroupTotalLimit', async () => {
  const Api = {
    messages: {
      CheckChatInvite: class { constructor(a) { Object.assign(this, a); } },
      ImportChatInvite: class { constructor(a) { Object.assign(this, a); } },
      AddChatUser: class { constructor(a) { Object.assign(this, a); } },
    },
    channels: {
      InviteToChannel: class { constructor(a) { Object.assign(this, a); } },
      JoinChannel: class { constructor(a) { Object.assign(this, a); } },
      LeaveChannel: class { constructor(a) { Object.assign(this, a); } },
    },
    contacts: {
      ResolveUsername: class { constructor(a) { Object.assign(this, a); } },
      AddContact: class { constructor(a) { Object.assign(this, a); } },
    },
    users: {
      GetUsers: class { constructor(a) { Object.assign(this, a); } },
    },
    InputUser: class { constructor(a) { Object.assign(this, a); } },
  };
  const utils = {
    getInputChannel: e => ({ channelId: e.id }),
    getInputUser: e => ({ userId: e.id }),
  };

  let inFlight = 0;
  let maxInFlight = 0;
  let checkCount = 0;
  let inviteCount = 0;

  const makeClient = () => ({
    async getInputEntity(id) {
      return { userId: id };
    },
    async invoke(req) {
      if (req instanceof Api.messages.CheckChatInvite) {
        checkCount += 1;
        return { className: 'ChatInviteAlready', chat: { className: 'Channel', id: 888n, accessHash: 1n } };
      }
      if (req instanceof Api.channels.InviteToChannel) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise(r => setTimeout(r, 15));
        inFlight -= 1;
        inviteCount += 1;
        return { ok: true };
      }
      return {};
    },
  });

  const clients = { a1: makeClient(), a2: makeClient(), a3: makeClient() };
  const runner = createBulkInviteRunner({
    getClient: id => clients[id],
    accountLabel: a => a.name,
    sleep: async () => {},
    loadTeleproto: async () => ({ Api, utils }),
  });

  await runner.start({
    accounts: [
      { id: 'a1', name: 'Acc 1' },
      { id: 'a2', name: 'Acc 2' },
      { id: 'a3', name: 'Acc 3' },
    ],
    usersText: '1\n2\n3\n4\n5\n6\n7\n8',
    groupsText: 'https://t.me/+ConcurrentTest',
    config: { minDelaySec: 0, maxDelaySec: 0, perAccountLimit: 0, perAccountGroupLimit: 0, perGroupTotalLimit: 5 },
  });

  await new Promise(resolve => setTimeout(resolve, 100));
  const state = runner.state();
  assert.equal(state.running, false);
  assert.equal(state.success, 5);
  assert.equal(inviteCount, 5);
  assert.ok(maxInFlight >= 2, `expected concurrent invites >= 2, got ${maxInFlight}`);
  assert.equal(checkCount, 3);
  assert.equal(state.pendingUsers.length, 3);
});

test('createBulkInviteRunner calls onAccountIssue and marks hasIssue on account limit', async () => {
  const issues = [];
  const Api = {
    messages: {
      CheckChatInvite: class { constructor(a) { Object.assign(this, a); } },
      ImportChatInvite: class { constructor(a) { Object.assign(this, a); } },
      AddChatUser: class { constructor(a) { Object.assign(this, a); } },
    },
    channels: {
      InviteToChannel: class { constructor(a) { Object.assign(this, a); } },
      JoinChannel: class { constructor(a) { Object.assign(this, a); } },
      LeaveChannel: class { constructor(a) { Object.assign(this, a); } },
    },
    contacts: {
      ResolveUsername: class { constructor(a) { Object.assign(this, a); } },
      AddContact: class { constructor(a) { Object.assign(this, a); } },
    },
    users: { GetUsers: class { constructor(a) { Object.assign(this, a); } } },
    InputUser: class { constructor(a) { Object.assign(this, a); } },
  };
  const utils = {
    getInputChannel: e => ({ channelId: e.id }),
    getInputUser: e => ({ userId: e.id }),
  };
  const badClient = {
    async getInputEntity(id) { return { userId: id }; },
    async invoke(req) {
      if (req instanceof Api.messages.CheckChatInvite) {
        return { className: 'ChatInviteAlready', chat: { className: 'Channel', id: 999n, accessHash: 1n } };
      }
      if (req instanceof Api.channels.InviteToChannel) {
        throw Object.assign(new Error('PEER_FLOOD'), { errorMessage: 'PEER_FLOOD' });
      }
      return {};
    },
  };
  const runner = createBulkInviteRunner({
    getClient: () => badClient,
    accountLabel: a => a.name,
    sleep: async () => {},
    loadTeleproto: async () => ({ Api, utils }),
    onAccountIssue: (accountId, detail) => issues.push({ accountId, ...detail }),
  });

  await runner.start({
    accounts: [{ id: 'a-bad', name: 'Bad Acc' }],
    usersText: '12345',
    groupsText: 'https://t.me/+TestInviteIssue',
    config: { minDelaySec: 0, maxDelaySec: 0, disableOnLimit: true },
  });

  for (let i = 0; i < 30 && runner.state().running; i++) {
    await new Promise(r => setTimeout(r, 10));
  }

  const st = runner.state();
  assert.equal(st.running, false);
  assert.equal(st.accountStats['a-bad'].hasIssue, true);
  assert.equal(issues.length, 1);
  assert.deepEqual([issues[0].accountId, issues[0].module, issues[0].code], ['a-bad', 'invite', 'PEER_FLOOD']);
});

test('createBulkInviteRunner resolves explicit +phone and pure-digit phone numbers', async () => {
  const invoked = [];
  const Api = {
    InputUser: class { constructor(opts) { Object.assign(this, opts); } },
    InputPhoneContact: class { constructor(opts) { Object.assign(this, opts); } },
    messages: { CheckChatInvite: class { constructor(opts) { Object.assign(this, opts); } } },
    users: { GetUsers: class { constructor(opts) { Object.assign(this, opts); } } },
    contacts: {
      ResolvePhone: class { constructor(opts) { Object.assign(this, opts); } },
      ImportContacts: class { constructor(opts) { Object.assign(this, opts); } },
      AddContact: class { constructor(opts) { Object.assign(this, opts); } },
    },
    channels: { InviteToChannel: class { constructor(opts) { Object.assign(this, opts); } } },
  };
  const utils = {
    getInputChannel: c => c,
    getInputUser: u => u,
  };
  const client = {
    async getInputEntity() { throw new Error('NOT_FOUND_IN_CACHE'); },
    async invoke(req) {
      if (req instanceof Api.messages.CheckChatInvite) {
        return { className: 'ChatInviteAlready', chat: { className: 'Channel', id: 999n, accessHash: 1n } };
      }
      if (req instanceof Api.users.GetUsers) return [null];
      if (req instanceof Api.contacts.ResolvePhone) {
        invoked.push(['ResolvePhone', req.phone]);
        return { users: [{ className: 'User', id: 777n, accessHash: 2n }] };
      }
      if (req instanceof Api.contacts.ImportContacts) {
        invoked.push(['ImportContacts', req.contacts[0].phone]);
        return { users: [{ className: 'User', id: 888n, accessHash: 3n }] };
      }
      if (req instanceof Api.channels.InviteToChannel) {
        invoked.push(['InviteToChannel', req.users[0].id]);
        return {};
      }
      return {};
    },
  };
  const runner = createBulkInviteRunner({
    getClient: () => client,
    accountLabel: a => a.name,
    sleep: async () => {},
    loadTeleproto: async () => ({ Api, utils }),
  });

  await runner.start({
    accounts: [{ id: 'a1', name: 'Acc 1' }],
    usersText: '+14155550101\n14155550102',
    groupsText: 'https://t.me/+TestPhoneInvite',
    config: { minDelaySec: 0, maxDelaySec: 0, contactsMode: false, perAccountGroupLimit: 0 },
  });
  for (let i = 0; i < 30 && runner.state().running; i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.equal(runner.state().success, 2);
  assert.deepEqual(invoked, [
    ['ResolvePhone', '14155550101'],
    ['InviteToChannel', 777n],
    ['ResolvePhone', '14155550102'],
    ['InviteToChannel', 777n],
  ]);

  invoked.length = 0;
  await runner.start({
    accounts: [{ id: 'a1', name: 'Acc 1' }],
    usersText: '14155550103',
    groupsText: 'https://t.me/+TestPhoneInvite',
    config: { minDelaySec: 0, maxDelaySec: 0, contactsMode: true },
  });
  for (let i = 0; i < 30 && runner.state().running; i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.equal(runner.state().success, 1);
  assert.deepEqual(invoked, [
    ['ImportContacts', '+14155550103'],
    ['InviteToChannel', 888n],
  ]);
});

test('createBulkInviteRunner auto-waits short FLOOD_WAIT and force-disables after 3 consecutive limits', async () => {
  const sleepCalls = [];
  const Api = {
    InputUser: class { constructor(opts) { Object.assign(this, opts); } },
    messages: { CheckChatInvite: class { constructor(opts) { Object.assign(this, opts); } } },
    users: { GetUsers: class { constructor(opts) { Object.assign(this, opts); } } },
    channels: { InviteToChannel: class { constructor(opts) { Object.assign(this, opts); } } },
  };
  const utils = { getInputChannel: c => c, getInputUser: u => u };
  let inviteCalls = 0;
  const client = {
    async getInputEntity(id) { return { className: 'InputUser', userId: id, accessHash: 1n }; },
    async invoke(req) {
      if (req instanceof Api.messages.CheckChatInvite) {
        return { className: 'ChatInviteAlready', chat: { className: 'Channel', id: 999n, accessHash: 1n } };
      }
      if (req instanceof Api.channels.InviteToChannel) {
        inviteCalls += 1;
        if (inviteCalls === 1) {
          throw Object.assign(new Error('FLOOD_WAIT_5'), { errorMessage: 'FLOOD_WAIT_5', seconds: 5 });
        }
        if (inviteCalls === 2) return {};
        throw Object.assign(new Error('PEER_FLOOD'), { errorMessage: 'PEER_FLOOD' });
      }
      return {};
    },
  };
  const runner = createBulkInviteRunner({
    getClient: () => client,
    accountLabel: a => a.name,
    sleep: async ms => { sleepCalls.push(ms); },
    loadTeleproto: async () => ({ Api, utils }),
  });

  await runner.start({
    accounts: [{ id: 'a1', name: 'Acc 1' }],
    usersText: '101\n102\n103\n104\n105\n106\n107',
    groupsText: 'https://t.me/+TestCooldown',
    config: { minDelaySec: 0, maxDelaySec: 0, disableOnLimit: false, perAccountGroupLimit: 0, perAccountLimit: 0 },
  });
  for (let i = 0; i < 30 && runner.state().running; i++) {
    await new Promise(r => setTimeout(r, 10));
  }

  const st = runner.state();
  assert.equal(st.running, false);
  assert.equal(st.success, 1);
  assert.equal(st.failed, 4);
  assert.deepEqual(st.pendingUsers, ['106', '107']);
  assert.equal(st.accountStats.a1.disabled, true);
  assert.equal(sleepCalls.includes(7000), true);
});
