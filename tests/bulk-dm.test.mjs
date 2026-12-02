import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from 'teleproto';
import { bulkExecutionHistory, bulkHistorySummary, recordBulkRun } from '../src/bulk-history.mjs';
import {
  parseDmTargets,
  normalizeDmConfig,
  classifyDmError,
  resolveDmTarget,
  createBulkDmRunner,
} from '../src/bulk-dm.mjs';

test('parseDmTargets parses phone numbers, @usernames, and t.me links with deduplication', () => {
  const targets = parseDmTargets(`
    +86 138-0013-8000
    8613800138000
    +1 (415) 555-0100
    @example_user_01
    example_user_01
    bare_user_99
    https://t.me/example_vip_user
    https://t.me/+447911123456
    invalid line!
  `);
  assert.deepEqual(
    targets.map(t => [t.kind, t.value]),
    [
      ['phone', '+8613800138000'],
      ['phone', '+14155550100'],
      ['username', 'example_user_01'],
      ['username', 'bare_user_99'],
      ['username', 'example_vip_user'],
      ['phone', '+447911123456'],
    ]
  );
});

test('normalizeDmConfig bounds delays and preserves options', () => {
  const cfg = normalizeDmConfig({
    receiveCount: 2,
    minDelaySec: 20,
    maxDelaySec: 10,
    silent: true,
    background: true,
    linkPreview: false,
    contactsMode: true,
    listSendMode: 'sequential',
    perAccountLimit: 5,
  });
  assert.equal(cfg.receiveCount, 2);
  assert.equal(cfg.minDelaySec, 20);
  assert.equal(cfg.maxDelaySec, 20);
  assert.equal(cfg.silent, true);
  assert.equal(cfg.background, true);
  assert.equal(cfg.linkPreview, false);
  assert.equal(cfg.contactsMode, true);
  assert.equal(cfg.listSendMode, 'sequential');
  assert.equal(cfg.perAccountLimit, 5);
});

test('classifyDmError identifies flood wait and peer flood as account limits', () => {
  assert.equal(classifyDmError({ errorMessage: 'PEER_FLOOD' }).isAccountLimit, true);
  assert.equal(classifyDmError({ errorMessage: 'FLOOD_WAIT_30', seconds: 30 }).isAccountLimit, true);
  assert.equal(classifyDmError({ errorMessage: 'PHONE_NOT_OCCUPIED' }).isAccountLimit, false);
});

test('resolveDmTarget uses ResolvePhone by default and ImportContacts in contactsMode', async () => {
  const calls = [];
  const fakeUser = { id: 12345n, accessHash: 67890n, phone: '8613800138000', className: 'User' };
  const client = {
    invoke: async req => {
      calls.push(req.className);
      if (req instanceof Api.contacts.ResolvePhone) return { users: [fakeUser] };
      if (req instanceof Api.contacts.ImportContacts) return { users: [fakeUser] };
      return {};
    },
  };
  const fakeUtils = { getInputUser: u => ({ userId: u.id, accessHash: u.accessHash }) };

  const res1 = await resolveDmTarget(client, Api, fakeUtils, { kind: 'phone', value: '+8613800138000', raw: '+8613800138000' }, { contactsMode: false });
  assert.equal(res1.inputUser.userId, 12345n);

  const res2 = await resolveDmTarget(client, Api, fakeUtils, { kind: 'phone', value: '+8613800138000', raw: '+8613800138000' }, { contactsMode: true });
  assert.equal(res2.inputUser.userId, 12345n);
  assert.deepEqual(calls, ['contacts.ResolvePhone', 'contacts.ImportContacts']);
});

test('createBulkDmRunner resolves phone targets, sends messages, and records results', async () => {
  const sentMessages = [];
  const runs = [];
  let stored;
  const persist = async () => { stored = structuredClone(runs); };
  const fakeUser = new Api.User({ id: 999n, accessHash: 111n, phone: '8613800138000', username: 'testuser' });
  const client = {
    invoke: async req => {
      if (req instanceof Api.contacts.ResolvePhone) return { users: [fakeUser] };
      if (req instanceof Api.messages.SendMessage) {
        sentMessages.push(req.message);
        return { id: 77 };
      }
      return {};
    },
  };
  const runner = createBulkDmRunner({
    getClient: id => (id === 'acc-1' ? client : null),
    accountLabel: a => a.phone,
    sleepFn: async () => {},
    recordRun: details => recordBulkRun(runs, persist, 'dm', details),
  });

  await runner.start({
    accounts: [{ id: 'acc-1', phone: '+10000000001' }],
    usersText: '+8613800138000',
    messages: [{ id: 'm1', type: '普通', text: 'Hello from bulk DM' }],
    config: { minDelaySec: 0, maxDelaySec: 0, perAccountLimit: 10 },
  });

  // Wait for async runner loop to finish
  for (let i = 0; i < 30 && runner.state().running; i++) {
    await new Promise(r => setTimeout(r, 10));
  }

  const st = runner.state();
  assert.equal(st.running, false);
  assert.equal(st.success, 1);
  assert.equal(st.failed, 0);
  assert.deepEqual(sentMessages, ['Hello from bulk DM']);
  assert.equal(stored[0].state, 'completed');
  assert.equal(stored[0].messages[0].text, 'Hello from bulk DM');
  assert.equal(stored[0].results[0].resolvedUser, '@testuser');
  assert.match(stored[0].logs.at(-1).message, /工作完成/);
  const legacy = JSON.stringify([{ ...st.results[0], uid: st.startedAt + '#1' }]);
  assert.equal(bulkExecutionHistory(stored, legacy).length, 1);
  assert.equal(bulkHistorySummary(stored[0]).results, undefined);
});

test('createBulkDmRunner sends copyable contact text and a PostBot card from one template', async () => {
  const sentMessages = [];
  const sentInline = [];
  const sendOrder = [];
  const fakeUser = new Api.User({ id: 999n, accessHash: 111n, phone: '8613800138000', username: 'testuser' });
  const fakeBot = new Api.User({ id: 888n, accessHash: 222n, bot: true, username: 'PostBot' });
  const client = {
    invoke: async req => {
      if (req instanceof Api.contacts.ResolvePhone) return { users: [fakeUser] };
      if (req instanceof Api.contacts.ResolveUsername && req.username === 'PostBot') return { users: [fakeBot] };
      if (req instanceof Api.messages.GetInlineBotResults) {
        return { queryId: 555n, results: [{ id: 'res-1' }] };
      }
      if (req instanceof Api.messages.SendInlineBotResult) {
        sendOrder.push('card');
        sentInline.push({ queryId: req.queryId, id: req.id });
        return { id: 88 };
      }
      if (req instanceof Api.messages.SendMessage) {
        sendOrder.push('text');
        sentMessages.push({ message: req.message, entities: req.entities });
        return { id: 89 };
      }
      return {};
    },
  };
  const runner = createBulkDmRunner({
    getClient: id => (id === 'acc-1' ? client : null),
    accountLabel: a => a.phone,
    sleepFn: async () => {},
  });

  await runner.start({
    accounts: [{ id: 'acc-1', phone: '+100' }],
    usersText: '+8613800138000',
    messages: [{ id: 'm1', type: '普通', text: '查看 [官网](https://example.com)\n联系我：https://t.me/your_username\n@PostBot 40599y1mwy8vo6t' }],
    config: { minDelaySec: 0, maxDelaySec: 0, perUserMinDelaySec: 0, perUserMaxDelaySec: 0 },
  });
  for (let i = 0; i < 40 && runner.state().running; i++) await new Promise(r => setTimeout(r, 10));

  const state = runner.state();
  assert.equal(state.success, 1);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].message, '查看 官网\n联系我：https://t.me/your_username');
  assert.equal(sentMessages[0].entities[0].url, 'https://example.com');
  assert.equal(sentMessages[0].entities[0].offset, 3);
  assert.equal(sentMessages[0].entities[0].length, 2);
  assert.deepEqual(sentInline, [{ queryId: 555n, id: 'res-1' }]);
  assert.deepEqual(sendOrder, ['text', 'card']);
});

test('createBulkDmRunner sends attachment and inline bot card together when both are present', async () => {
  const sentFiles = [];
  const sentInline = [];
  const fakeUser = new Api.User({ id: 999n, accessHash: 111n, phone: '8613800138000', username: 'testuser' });
  const fakeBot = new Api.User({ id: 888n, accessHash: 222n, bot: true, username: 'PostBot' });
  const client = {
    sendFile: async (_peer, opts) => {
      sentFiles.push({ name: opts.file.name, caption: opts.caption });
      return { id: 91 };
    },
    invoke: async req => {
      if (req instanceof Api.contacts.ResolvePhone) return { users: [fakeUser] };
      if (req instanceof Api.contacts.ResolveUsername && req.username === 'PostBot') return { users: [fakeBot] };
      if (req instanceof Api.messages.GetInlineBotResults) return { queryId: 777n, results: [{ id: 'res-2' }] };
      if (req instanceof Api.messages.SendInlineBotResult) {
        sentInline.push({ queryId: req.queryId, id: req.id });
        return { id: 92 };
      }
      return {};
    },
  };
  const runner = createBulkDmRunner({
    getClient: id => (id === 'acc-1' ? client : null),
    accountLabel: a => a.phone,
    sleepFn: async () => {},
  });
  await runner.start({
    accounts: [{ id: 'acc-1', phone: '+100' }],
    usersText: '+8613800138000',
    messages: [{
      id: 'm1',
      type: '普通',
      text: '你好@PostBot 40599y1mwy8vo6t jo',
      attachment: { name: 'pic.png', mimeType: 'image/png', dataBase64: Buffer.from('x').toString('base64') },
    }],
    config: { minDelaySec: 0, maxDelaySec: 0, perUserMinDelaySec: 0, perUserMaxDelaySec: 0 },
  });
  for (let i = 0; i < 40 && runner.state().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(runner.state().success, 1);
  assert.deepEqual(sentFiles, [{ name: 'pic.png', caption: '你好 jo' }]);
  assert.deepEqual(sentInline, [{ queryId: 777n, id: 'res-2' }]);
});

test('a standalone PostBot code sends one message in the selected format', async t => {
  const user = new Api.User({ id: 999n, accessHash: 111n, username: 'recipient' });
  const bot = new Api.User({ id: 888n, accessHash: 222n, bot: true, username: 'PostBot' });
  const url = 'https://t.me/example_contact';
  const button = new Api.KeyboardInlineButton({
    text: '点击联系我', type: new Api.InlineButtonTypeUrl({ url }),
  });
  const markup = new Api.ReplyInlineMarkup({
    rows: [new Api.KeyboardInlineButtonRow({
      buttons: [button],
    })],
  });
  const cachedPhoto = new Api.Photo({
    id: 67n, accessHash: 68n, fileReference: Buffer.from('photo-reference'), date: 1, sizes: [], dcId: 2,
  });
  const photoUrl = 'https://example.com/post-photo.jpg';

  for (const scenario of ['client original card', 'raw original card', 'default cached photo', 'raw external photo', 'missing URL', 'missing photo']) {
    await t.test(scenario, async () => {
      const sent = [];
      const originalCard = scenario.endsWith('original card');
      const original = scenario === 'default cached photo' ? '🌸 春景' : '链接 ' + url;
      const caption = new Api.BotInlineMessageMediaAuto({
        message: original, replyMarkup: scenario === 'missing URL' ? undefined : markup,
      });
      const photo = scenario === 'missing photo' ? undefined : cachedPhoto;
      const client = {
        invoke: async req => {
          if (req instanceof Api.contacts.ResolvePhone) return { users: [user] };
          if (req instanceof Api.contacts.ResolveUsername) return { users: [bot] };
          if (req instanceof Api.messages.GetInlineBotResults) {
            return { queryId: 1n, results: [new Api.BotInlineResult({
              id: 'card', type: 'photo', sendMessage: caption,
              content: new Api.WebDocumentNoProxy({ url: photoUrl, size: 456, mimeType: 'image/jpeg', attributes: [] }),
            })] };
          }
          sent.push(req);
          if (req instanceof Api.messages.SendMedia) req.getBytes();
          return { id: 100 };
        },
      };
      if (!scenario.startsWith('raw')) {
        client.inlineQuery = async (username, query) => {
          assert.equal(username, 'PostBot');
          assert.equal(query, '40599y1mwy8vo6t');
          return [{
            type: 'photo', photo, message: caption,
            click: async () => { sent.push('inline card'); return { id: 100 }; },
          }];
        };
      }
      const runner = createBulkDmRunner({ getClient: () => client, sleepFn: async () => {} });
      await runner.start({
        accounts: [{ id: 'first' }, { id: 'second' }],
        usersText: '+8613800138000',
        messages: [{ text: '@PostBot 40599y1mwy8vo6t' }],
        config: { minDelaySec: 0, maxDelaySec: 0, singleLineSend: true,
          postBotFormat: originalCard ? 'card' : scenario === 'default cached photo' ? undefined : 'photo-link' },
      });
      for (let i = 0; i < 40 && runner.state().running; i++) await new Promise(resolve => setTimeout(resolve, 10));
      const state = runner.state();
      assert.equal(state.running, false);
      assert.equal(state.postBotPhotoLink, true);
      assert.deepEqual(state.postBotFormats, ['card', 'photo-link']);
      if (originalCard) {
        assert.equal(state.success, 1);
        assert.equal(sent.length, 1);
        if (scenario.startsWith('raw')) {
          assert.ok(sent[0] instanceof Api.messages.SendInlineBotResult);
          assert.equal(sent[0].id, 'card');
          assert.equal(sent[0].hideVia, undefined);
        } else {
          assert.equal(sent[0], 'inline card');
        }
        return;
      }
      if (scenario.startsWith('missing')) {
        assert.equal(sent.length, 0);
        assert.match(state.results[0].error, /PostBot 卡片没有/);
        return;
      }
      assert.equal(state.success, 1);
      assert.equal(sent.length, 1);
      const [message] = sent;
      assert.ok(message instanceof Api.messages.SendMedia);
      if (scenario === 'default cached photo') {
        assert.ok(message.media instanceof Api.InputMediaPhoto);
        assert.equal(String(message.media.id.id), String(cachedPhoto.id));
      } else {
        assert.ok(message.media instanceof Api.InputMediaPhotoExternal);
        assert.equal(message.media.url, photoUrl);
      }
      assert.ok(message.message.endsWith('点击联系我'));
      assert.equal(message.message.includes(url), false);
      assert.equal(message.entities.length, 1);
      const [entity] = message.entities;
      assert.ok(entity instanceof Api.MessageEntityTextUrl);
      assert.equal(entity.url, url);
      assert.equal(message.message.slice(entity.offset, entity.offset + entity.length), '点击联系我');
      assert.equal(message.replyMarkup, undefined);
    });
  }
});

test('createBulkDmRunner flags account issues via onAccountIssue but not perAccountLimit', async () => {
  const recordedIssues = [];
  const fakeUser = new Api.User({ id: 999n, accessHash: 111n, phone: '8613800138000', username: 'testuser' });
  const healthyClient = {
    invoke: async req => {
      if (req instanceof Api.contacts.ResolvePhone) return { users: [fakeUser] };
      if (req instanceof Api.messages.SendMessage) return { id: 1 };
      return {};
    },
  };
  const floodClient = {
    invoke: async req => {
      if (req instanceof Api.contacts.ResolvePhone) return { users: [fakeUser] };
      if (req instanceof Api.messages.SendMessage) throw Object.assign(new Error('PEER_FLOOD'), { errorMessage: 'PEER_FLOOD' });
      return {};
    },
  };
  const runner = createBulkDmRunner({
    getClient: id => (id === 'acc-ok' ? healthyClient : floodClient),
    accountLabel: a => a.phone,
    sleepFn: async () => {},
    onAccountIssue: (accountId, detail) => recordedIssues.push({ accountId, ...detail }),
  });

  await runner.start({
    accounts: [
      { id: 'acc-ok', phone: '+10000000001' },
      { id: 'acc-bad', phone: '+10000000002' },
    ],
    usersText: '+8613800138000\n+8613800138001\n+8613800138002',
    messages: [{ id: 'm1', type: '普通', text: 'Hi' }],
    config: { minDelaySec: 0, maxDelaySec: 0, perAccountLimit: 1, disableOnLimit: true },
  });

  for (let i = 0; i < 30 && runner.state().running; i++) {
    await new Promise(r => setTimeout(r, 10));
  }

  const st = runner.state();
  assert.equal(st.running, false);
  assert.equal(st.accountStats['acc-ok'].hasIssue, false);
  assert.equal(st.accountStats['acc-bad'].hasIssue, true);
  assert.equal(recordedIssues.length, 1);
  assert.equal(recordedIssues[0].accountId, 'acc-bad');
  assert.equal(recordedIssues[0].module, 'dm');
  assert.equal(recordedIssues[0].code, 'PEER_FLOOD');
});
