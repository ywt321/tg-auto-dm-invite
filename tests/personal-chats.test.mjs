import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from 'teleproto';
import { personalDialogs, personalGroupMembers, personalGroupSpeakers, personalHistory, personalImage, personalProfile, personalPublication, personalSend } from '../src/personal-chats.mjs';

const user = new Api.User({ id: 123n, accessHash: 123456789n, firstName: 'Sample user' });
const group = new Api.Channel({ id: 123n, accessHash: 987654321n, title: 'Sample group', megagroup: true });
const left = new Api.Channel({ id: 432n, accessHash: 456n, title: 'Left', left: true });
const userPeer = new Api.PeerUser({ userId: user.id });
const groupPeer = new Api.PeerChannel({ channelId: group.id });
const leftPeer = new Api.PeerChannel({ channelId: left.id });
const row = (peer, topMessage, pinned = false) => ({ className: 'Dialog', peer, topMessage, pinned, unreadCount: 2 });
const latest = (peerId, id, date, message) => ({ peerId, id, date, message });
const result = (dialogs, messages, className = 'messages.Dialogs') => ({ className, dialogs, messages, users: [user], chats: [group, left] });

test('dialog pages retain Telegram boundaries, distinguish peer kinds, and exclude left groups', async () => {
  const client = { async invoke(req) {
    assert.ok(req instanceof Api.messages.GetDialogs);
    assert.equal(req.folderId, 0);
    if (req.offsetId === 0) {
      assert.equal(req.excludePinned, false);
      return result([row(userPeer, 8, true), row(leftPeer, 2)], [latest(userPeer, 8, 10, 'hello'), latest(leftPeer, 2, 8, 'gone')], 'messages.DialogsSlice');
    }
    assert.equal(req.excludePinned, true);
    assert.equal(req.offsetId, 2);
    assert.equal(req.offsetDate, 8);
    assert.equal(req.offsetPeer.channelId, left.id);
    return result([row(groupPeer, 8)], [latest(groupPeer, 8, 7, 'group preview')]);
  } };
  const first = await personalDialogs(client, 0);
  assert.deepEqual(first.dialogs.map(d => [d.id, d.type, d.preview, d.unread]), [['123', 'private', 'hello', 2]]);
  assert.ok(first.nextCursor);
  assert.doesNotMatch(JSON.stringify(first), /123456789/);
  await assert.rejects(personalDialogs(client, 1, first.nextCursor), { status: 400 });
  await assert.rejects(personalDialogs({}, 0, first.nextCursor), { status: 400 });
  const second = await personalDialogs(client, 0, first.nextCursor);
  assert.deepEqual(second.dialogs.map(d => [d.id, d.type, d.preview]), [['-100123', 'group', 'group preview']]);
  assert.equal(second.nextCursor, null);
});

test('group member pages do not read history and support private previews for silent members', async () => {
  const silent = new Api.User({ id: 610n, accessHash: 543210987n, firstName: 'Silent member' });
  const bot = new Api.User({ id: 611n, accessHash: 17n, bot: true, firstName: 'Bot' });
  const unrelated = new Api.User({ id: 612n, accessHash: 18n, firstName: 'Unrelated' });
  const another = new Api.User({ id: 613n, accessHash: 19n, firstName: 'Another member' });
  const offsets = [];
  const groupId = '-100123';
  const client = { async invoke(req) {
    if (req instanceof Api.messages.GetDialogs) return result([row(groupPeer, 8)], []);
    if (req instanceof Api.channels.GetFullChannel) return { fullChat:{ canViewParticipants:true, participantsCount:3 } };
    assert.ok(req instanceof Api.channels.GetParticipants);
    assert.ok(req.filter instanceof Api.ChannelParticipantsSearch);
    assert.equal(req.filter.q, '');
    assert.equal(req.channel.channelId, group.id);
    offsets.push(req.offset);
    return req.offset ? { count: 3, participants: [{ userId: another.id }], users: [another] } :
      { count: 3, participants: [{ userId: silent.id }, { userId: bot.id }], users: [silent, bot, unrelated] };
  } };
  await assert.rejects(personalGroupMembers(client, groupId), { status: 404 });
  await personalDialogs(client, 0);
  const first = await personalGroupMembers(client, groupId);
  assert.deepEqual(first, { members: [{id:'610',title:'Silent member',username:'',canPrivateMessage:true}], nextOffset:2, limited:false, hidden:false, total:3, visible:2 });
  const second = await personalGroupMembers(client, groupId, first.nextOffset);
  assert.deepEqual(second.members.map(member => member.id), ['613']);
  assert.equal(second.nextOffset, null);
  assert.equal(second.visible, 3);
  assert.deepEqual(offsets, [0, 2]);
  const input = { sourceGroup:groupId, ids:['610','613'], nonce:'02cc418c-df1a-4188-9ce2-4034f1c8f87e', mode:'text', text:'Hello' };
  const preview = await personalPublication(client, input, undefined, { notice:true, preview:true });
  assert.deepEqual(preview.recipients.map(member => member.title), ['Silent member','Another member']);
  await assert.rejects(personalPublication(client, {...input,ids:['612']}, undefined, {notice:true,preview:true}), {status:404});
});

test('a hidden member list reports the limited count and uses only the permitted listing', async () => {
  const minimal = new Api.User({ id: user.id, min:true, firstName:'Partial profile' });
  const client = { async invoke(req) {
    if (req instanceof Api.messages.GetDialogs) return result([row(groupPeer, 8), row(userPeer, 10)], []);
    if (req instanceof Api.channels.GetFullChannel) return { fullChat:{ participantsHidden:true, participantsCount:350 } };
    assert.ok(req instanceof Api.channels.GetParticipants);
    assert.ok(req.filter instanceof Api.ChannelParticipantsRecent);
    return { count:1, participants:[{ userId:user.id }], users:[minimal] };
  } };
  await personalDialogs(client, 0);
  const page = await personalGroupMembers(client, '-100123');
  assert.deepEqual({ total:page.total, visible:page.visible, limited:page.limited, hidden:page.hidden },
    { total:350, visible:1, limited:true, hidden:true });
  assert.deepEqual(page.members.map(member => member.title), ['Sample user']);
});

test('recent speakers can be read directly without opening message history', async () => {
  const groupId = '-100123';
  const speaker = new Api.User({ id: 812n, min:true, firstName:'Recent speaker' });
  const fromId = new Api.PeerUser({userId:speaker.id});
  const client = {
    async invoke(req) {
      assert.ok(req instanceof Api.messages.GetDialogs);
      return result([row(groupPeer, 8)], []);
    },
    async getMessages(peer, options) {
      assert.equal(peer.channelId, group.id);
      assert.equal(options.limit, 80);
      return [
        { id:8, sender:speaker, fromId, message:'Recent message' },
        { id:7, sender:speaker, fromId, message:'Second message' },
        { id:6, sender:user, out:true, message:'Own message' },
      ];
    },
  };
  await assert.rejects(personalGroupSpeakers(client, groupId), {status:404});
  await personalDialogs(client, 0);
  const page = await personalGroupSpeakers(client, groupId);
  assert.deepEqual(page.speakers, [{id:'812',title:'Recent speaker',username:'',canPrivateMessage:true}]);
  const input={sourceGroup:groupId,ids:['812'],nonce:'02cc418c-df1a-4188-9ce2-4034f1c8f87e',mode:'text',text:'Hello'};
  const preview=await personalPublication(client,input,undefined,{notice:true,preview:true});
  assert.equal(preview.recipients[0].title,'Recent speaker');
});

test('basic groups use their available participant list and respect hidden members', async () => {
  const basic = new Api.Chat({ id: 413n, title:'Basic group' });
  let hidden = false;
  const client = { async invoke(req) {
    if (req instanceof Api.messages.GetDialogs) return {
      ...result([row(new Api.PeerChat({chatId: basic.id}), 8)], []), chats:[basic],
    };
    assert.ok(req instanceof Api.messages.GetFullChat);
    assert.equal(req.chatId, basic.id);
    return { fullChat:{ participants:hidden ? {} : { participants:[{userId:user.id}] } }, users:[user] };
  } };
  await personalDialogs(client, 0);
  assert.equal((await personalGroupMembers(client, '-413')).members[0].id, '123');
  hidden = true;
  await assert.rejects(personalGroupMembers(client, '-413'), { status:403 });
});

test('a pinned-only page resumes without pins', async () => {
  const client = { async invoke(req) {
    assert.equal(req.folderId, 1);
    assert.equal(req.offsetId, 0);
    assert.ok(req.offsetPeer instanceof Api.InputPeerEmpty);
    return req.excludePinned ? result([], []) : result([row(userPeer, 4, true)], [latest(userPeer, 4, 33, 'pinned')], 'messages.DialogsSlice');
  } };
  const first = await personalDialogs(client, 1);
  assert.equal(first.dialogs[0].archived, true);
  assert.deepEqual(await personalDialogs(client, 1, first.nextCursor), { dialogs: [], nextCursor: null });
});

test('history requires a peer discovered for the same client and pages without dropping the lookahead', async () => {
  const client = {
    async invoke() { return result([row(userPeer, 81)], [latest(userPeer, 81, 33, 'newest')]); },
    async getMessages(peer, { limit, offsetId }) {
      assert.equal(peer.userId, user.id);
      assert.equal(limit, 41);
      return Array.from({ length: 41 }, (_, index) => (offsetId || 82) - index - 1).filter(id => id > 0).map(id => ({
        id, date: 10, sender: user, senderId: user.id, out: id === 81,
        message: id === 81 ? '<img> caption' : '', media: id === 81 ? new Api.MessageMediaPhoto({}) : undefined,
      }));
    },
  };
  await assert.rejects(personalHistory(client, '123'), { status: 404 });
  await personalDialogs(client, 0);
  await assert.rejects(personalHistory({}, '123'), { status: 404 });
  const first = await personalHistory(client, '123');
  assert.equal(first.nextBefore, 42);
  const { author, ...firstMessage } = first.messages[0];
  assert.deepEqual(firstMessage, { id: 81, date: 10, editedAt: null, sender: 'Sample user', senderId: '123', outgoing: true, text: '<img> caption', kind: 'photo' });
  assert.equal(author.title, 'Sample user');
  const second = await personalHistory(client, '123', first.nextBefore);
  assert.equal(second.messages[0].id, 41);
  assert.equal(second.nextBefore, 2);
  const last = await personalHistory(client, '123', second.nextBefore);
  assert.deepEqual(last.messages.map(m => m.id), [1]);
  assert.equal(last.nextBefore, null);
});

test('profiles, images, search and manual replies stay scoped to the current Telegram session', async () => {
  const nonce = '02cc418c-df1a-4188-9ce2-4034f1c8f87e';
  const friend = new Api.User({ id: 123n, accessHash: 123456789n, firstName: 'Sample user', photo: { photoId: 42n } });
  let sends = 0;
  let downloaded = 0;
  const client = {
    async invoke(req) {
      if (req instanceof Api.users.GetFullUser) return { users: [friend], fullUser: { about: 'Sample bio' } };
      return { ...result([row(userPeer, 81)], [latest(userPeer, 81, 33, 'caption')]), users: [friend] };
    },
    async getMessages(peer, options) {
      assert.equal(peer.userId, friend.id);
      assert.equal(options.search, 'sample');
      return [{ id: 80, sender: friend, replyTo: { replyToMsgId: 79, quoteText: 'sample' }, message: 'a sample message' }];
    },
    async downloadProfilePhoto() { downloaded++; return Buffer.from([255,216,255,217]); },
    async sendMessage(peer, options) {
      sends++;
      assert.equal(peer.userId, friend.id);
      assert.equal(options.message, 'manual reply');
      assert.equal(options.replyTo, 80);
      return { id: 82, out: true, message: options.message };
    },
  };
  await assert.rejects(personalProfile(client, '123'), { status: 404 });
  const [dialog] = (await personalDialogs(client, 0)).dialogs;
  assert.equal((await personalProfile(client, '123')).about, 'Sample bio');
  await assert.rejects(personalImage({}, dialog.avatar), { status: 404 });
  await personalImage(client, dialog.avatar);
  await personalImage(client, dialog.avatar);
  assert.equal(downloaded, 1);
  const [hit] = (await personalHistory(client, '123', 0, { search: 'sample' })).messages;
  assert.deepEqual(hit.reply, { id: 79, quote: 'sample' });
  await assert.rejects(personalSend(client, '999', { text: 'manual reply', reply: 80, nonce }), { status: 404 });
  const sent = await personalSend(client, '123', { text: 'manual reply', reply: 80, nonce });
  assert.equal(sent.id, 82);
  assert.deepEqual(await personalSend(client, '123', { text: 'manual reply', reply: 80, nonce }), sent);
  assert.equal(sends, 1);
});

const publicationFixture = () => {
  const own = new Api.Channel({ id: 124n, accessHash: 2n, title: 'Managed group', megagroup: true, creator: true });
  const channel = new Api.Channel({ id: 125n, accessHash: 3n, title: 'Posting channel', adminRights: { postMessages: true } });
  const entities = [group, own, channel];
  const sent = [];
  const client = {
    async invoke() {
      return result([row(userPeer, 10), ...entities.map((entity, index) => row(new Api.PeerChannel({channelId:entity.id}), index + 11))], [], 'messages.DialogsSlice');
    },
    async getEntity(peers) { return entities.filter(entity => peers.some(peer => peer.channelId === entity.id)); },
    async sendMessage(peer, { message }) { sent.push([String(peer.channelId), message]); },
  };
  const baseInvoke = client.invoke;
  client.invoke = async () => ({ ...await baseInvoke(), chats: entities });
  const input = { ids: ['-100124', '-100125'], text: 'Announcement', nonce: '5a8489db-f40a-4db0-82df-9cec497fecc8' };
  return { client, input, channel, sent };
};

test('personal publication includes ordinary joined groups and binds destinations to the selected session', async () => {
  const { client, input, sent } = publicationFixture();
  const page = await personalDialogs(client, 0, '', { managedOnly: true });
  assert.deepEqual(page.dialogs.map(row => row.id), ['-100123', ...input.ids]);
  assert.equal('preview' in page.dialogs[0], false);
  await assert.rejects(personalDialogs(client, 0, page.nextCursor), { status: 400 });
  await assert.rejects(personalPublication({}, input), { status: 404 });
  await assert.rejects(personalPublication(client, { ...input, ids: ['123'] }), { status: 400 });
  assert.deepEqual(sent, []);
  const batch = { ...input, ids: ['-100123', ...input.ids] };
  const first = await personalPublication(client, batch);
  assert.deepEqual(first.results.map(row => row.status), ['sent','sent','sent']);
  assert.deepEqual(await personalPublication(client, batch), first);
  assert.deepEqual(sent, [['123','Announcement'],['124','Announcement'],['125','Announcement']]);
});

test('publication revalidates every target before sending and stops after an unconfirmed send', async () => {
  const { client, input, channel, sent } = publicationFixture();
  await personalDialogs(client, 0, '', { managedOnly: true });
  const getEntity = client.getEntity;
  client.getEntity = async peers => (await getEntity(peers)).map(e => e === channel ? new Api.Channel({ id: channel.id, left: true }) : e);
  await assert.rejects(personalPublication(client, input), { status: 403 });
  assert.deepEqual(sent, []);
  client.getEntity = getEntity;
  client.sendMessage = async (peer) => { sent.push(String(peer.channelId)); throw new Error('socket closed'); };
  const result = await personalPublication(client, input);
  assert.deepEqual(result.results.map(row => row.status), ['unknown','skipped']);
  assert.deepEqual(await personalPublication(client, input), result);
  assert.deepEqual(sent, ['124']);
});

test('large personal publications verify every group across lookup batches before sending', async () => {
  const groups = Array.from({ length: 101 }, (_, index) => new Api.Channel({
    id: BigInt(index + 200), accessHash: 3n, title: `Group ${index + 1}`, megagroup: true,
  }));
  const byId = new Map(groups.map(entity => [entity.id, entity]));
  const batchSizes = [];
  const sent = [];
  let lastGroupAvailable = false;
  const client = {
    async invoke({ excludePinned }) {
      const chats = excludePinned ? groups.slice(60) : groups.slice(0, 60);
      const dialogs = chats.map(entity => row(new Api.PeerChannel({ channelId: entity.id }), Number(entity.id)));
      return { ...result(dialogs, [], excludePinned ? 'messages.Dialogs' : 'messages.DialogsSlice'), chats };
    },
    async getEntity(peers) {
      batchSizes.push(peers.length);
      const entities = peers.map(peer => byId.get(peer.channelId));
      return lastGroupAvailable ? entities : entities.filter(entity => entity !== groups.at(-1));
    },
    async sendMessage(peer) { sent.push(peer.channelId); },
  };
  const first = await personalDialogs(client, 0, '', { managedOnly: true });
  const second = await personalDialogs(client, 0, first.nextCursor, { managedOnly: true });
  const ids = [...first.dialogs, ...second.dialogs].map(dialog => dialog.id);
  const input = { ids, text: 'Announcement', nonce: '650a3820-ec77-4c29-9e92-afe8d96dbb2b' };

  await assert.rejects(personalPublication(client, input), { status: 403 });
  assert.deepEqual(sent, []);
  lastGroupAvailable = true;
  const publication = await personalPublication(client, input);
  assert.deepEqual(batchSizes, [100, 1, 100, 1]);
  assert.deepEqual(publication.results.map(({ id }) => id), ids);
  assert.ok(publication.results.every(row => row.status === 'sent'));
  assert.deepEqual(sent, groups.map(group => group.id));
});

test('a joined group remains selectable but Telegram can reject posting', async () => {
  const { client, input } = publicationFixture();
  await personalDialogs(client, 0, '', { managedOnly: true });
  client.sendMessage = async peer => {
    assert.equal(String(peer.channelId), '123');
    throw Object.assign(new Error('CHAT_WRITE_FORBIDDEN'), { code: 403, errorMessage: 'CHAT_WRITE_FORBIDDEN' });
  };
  const { results } = await personalPublication(client, { ...input, ids: ['-100123'] });
  assert.deepEqual(results.map(({ status, error }) => [status, error]), [['failed', '这个会话不允许当前账号发言']]);
});

test('group delivery awaits progress checkpoints and records the acknowledged Telegram message ID', async () => {
  const { client, input, sent } = publicationFixture();
  await personalDialogs(client, 0, '', { managedOnly: true });
  client.sendMessage = async peer => { sent.push(String(peer.channelId)); return { id: 321 }; };
  const progress = [];
  await personalPublication(client, input, () => {}, { onProgress: async row => progress.push([row.status, row.messageId, sent.length]) });
  assert.deepEqual(progress, [['sending', undefined, 0], ['sent', 321, 1], ['sending', undefined, 1], ['sent', 321, 2]]);
});

test('interaction replies require a receipt for the same Telegram request', async () => {
  const { client, input } = publicationFixture();
  await personalDialogs(client, 0, '', { managedOnly: true });
  const sent = [];
  client.invoke = async request => {
    assert.ok(request instanceof Api.messages.SendMessage);
    assert.equal(request.replyTo.replyToMsgId, 87);
    sent.push(request);
    const randomId = sent.length === 1 ? 0n : request.randomId;
    return new Api.UpdateShort({ date: 1, update: new Api.UpdateMessageID({ randomId, id: 321 }) });
  };
  const options = { requireReceipt: true, replyTo: 87 };
  const first = await personalPublication(client, input, () => {}, options);
  assert.deepEqual(first.results.map(row => row.status), ['unknown', 'skipped']);
  await personalPublication(client, input, () => {}, options);
  assert.equal(sent.length, 1);
  const second = await personalPublication(client, { ...input, nonce: '5e9e64ab-b13f-46ea-bd8d-665cb228cd50', ids: input.ids.slice(0, 1) }, () => {}, options);
  assert.equal(second.results[0].status, 'sent');
  assert.equal(second.results[0].messageId, 321);
});

const noticeFixture = () => {
  const bot = new Api.User({ id: 400n, accessHash: 15n, firstName: 'Example bot', bot: true });
  const next = new Api.User({ id: 456n, accessHash: 16n, firstName: 'Second user' });
  const peers = [userPeer, new Api.PeerUser({ userId: next.id }), new Api.PeerUser({ userId: bot.id })];
  const sent = [];
  const client = {
    async invoke() { return { ...result([...peers.map((peer, index) => row(peer, 20 - index)), row(groupPeer, 15)], [], 'messages.DialogsSlice'), users: [user, next, bot] }; },
    async getMessages() { assert.fail('Text notices must not read private chat history'); },
    async sendMessage(peer, { message }) { sent.push([String(peer.userId), message]); },
  };
  const input = { ids: ['123', '456'], text: 'Notice', nonce: '21272d13-c251-405f-9bba-3d9a64818942' };
  const preview = (data = input) => personalPublication(client, data, undefined, { notice: true, preview: true });
  const send = (data = input) => personalPublication(client, data, undefined, { notice: true });
  return { client, input, preview, send, sent };
};

test('personal notices send without subscription history and bind preview to session, recipients and text', async () => {
  const { client, input, preview, send, sent } = noticeFixture();
  const { dialogs, nextCursor } = await personalDialogs(client, 0, '', { privateOnly: true });
  assert.deepEqual(dialogs.map(d => d.id), input.ids);
  assert.equal('preview' in dialogs[0], false);
  await assert.rejects(personalDialogs(client, 0, nextCursor), { status: 400 });
  await assert.rejects(send(), { status: 409 });
  assert.deepEqual((await preview()).recipients.map(r => r.id), input.ids);
  assert.deepEqual(sent, []);
  await assert.rejects(send({ ...input, text: 'Changed' }), { status: 409 });
  await assert.rejects(personalPublication({}, input, undefined, { notice: true }), { status: 409 });
  await assert.rejects(send({ ...input, ids: ['123'] }), { status: 409 });
  const result = await send();
  assert.deepEqual(result.results.map(r => r.status), ['sent', 'sent']);
  assert.deepEqual(await send(), result);
  assert.deepEqual(sent, [['123', 'Notice'], ['456', 'Notice']]);
});

test('personal notices still reject bots and unknown or duplicate targets', async () => {
  const { client, input, preview, sent } = noticeFixture();
  await personalDialogs(client, 0);
  await assert.rejects(preview({ ...input, ids: ['123', '400'] }), { status: 403 });
  await assert.rejects(preview({ ...input, ids: ['123', '999'] }), { status: 404 });
  await assert.rejects(preview({ ...input, ids: ['123', '123'] }), { status: 400 });
  assert.deepEqual(sent, []);
});

test('notice previews and sends use the same personalized checklist, link offsets and options', async () => {
  const { client, input, preview, send } = noticeFixture();
  await personalDialogs(client, 0, '', { privateOnly: true });
  const task = { ...input, mode: 'checklist', text: '😀 {name}\n{team}', vars: { team: 'Product' }, link: { label: 'Details', url: 'https://example.com' }, linkPreview: true };
  const options = [];
  client.sendMessage = async (peer, body) => { options.push(body); };
  const { recipients } = await preview(task);
  assert.equal(recipients[0].text, '☐ 😀 Sample user\n☐ Product\nDetails');
  await assert.rejects(send({ ...task, linkPreview: false }), { status: 409 });
  await send(task);
  assert.deepEqual(options.map(o => o.message), recipients.map(r => r.text));
  assert.equal(options[0].linkPreview, true);
  const entity = options[0].formattingEntities[0];
  assert.equal(options[0].message.slice(entity.offset, entity.offset + entity.length), 'Details');
  await assert.rejects(preview({ ...task, link: { label: 'Test', url: 'javascript:alert(1)' } }), { status: 400 });
  await assert.rejects(preview({ ...task, link: null, text: '{username}' }), { status: 400 });
});

test('notice images are validated and uploaded only on confirmed send', async () => {
  const { client, input, preview, send } = noticeFixture();
  await personalDialogs(client, 0, '', { privateOnly: true });
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=';
  const task = { ...input, ids: ['123'], mode: 'image', image, text: 'For {name}' };
  const uploaded = [];
  client.sendFile = async (peer, options) => { uploaded.push(options); };
  await assert.rejects(preview({ ...task, image: Buffer.from('This is not an image file').toString('base64') }), { status: 400 });
  const { recipients } = await preview(task);
  assert.deepEqual(uploaded, []);
  await send(task);
  assert.equal(uploaded.length, 1);
  assert.equal(uploaded[0].file.name, 'notice.png');
  assert.equal(uploaded[0].caption, recipients[0].text);
});

test('forwarding binds to an allowed source and rejects modified or protected messages', async () => {
  const { client, input, preview, send } = noticeFixture();
  const manager = new Api.Channel({ id: 800n, accessHash: 5n, title: 'Managed source', creator: true });
  const invoke = client.invoke;
  client.invoke = async req => { const res = await invoke(req); return { ...res, chats: [...res.chats, manager], dialogs: [...res.dialogs, row(new Api.PeerChannel({ channelId: manager.id }), 61)] }; };
  await personalDialogs(client, 0);
  const getMessages = client.getMessages;
  let version = 0, protectedMessage = true;
  client.getMessages = (peer, options) => options.ids ? [{ className: 'Message', id: options.ids[0], message: `Original ${version}`, noforwards: protectedMessage }] : getMessages(peer, options);
  const calls = [];
  client.forwardMessages = async (peer, data) => { calls.push(data); };
  const task = { ...input, ids: ['123'], text: '', mode: 'forward', source: { peer: '-100800', messageId: 61 } };
  await assert.rejects(preview(task), { status: 403 });
  protectedMessage = false;
  assert.equal((await preview(task)).sourceTitle, 'Managed source');
  version++;
  await assert.rejects(send(task), { status: 409 });
  assert.deepEqual(calls, []);
  await preview(task);
  await send(task);
  assert.equal(calls[0].fromPeer.channelId, manager.id);
  assert.deepEqual(calls[0].messages, [61]);
});

test('personal notices still stop after a Telegram rejection', async () => {
  const { client, input, preview, send } = noticeFixture();
  await personalDialogs(client, 0, '', { privateOnly: true });
  const task = { ...input, intervalSeconds: 0 };
  const calls = [];
  client.sendMessage = async peer => {
    calls.push(String(peer.userId));
    throw Object.assign(new Error('USER_PRIVACY_RESTRICTED'), { code:403, errorMessage:'USER_PRIVACY_RESTRICTED' });
  };
  await preview(task);
  const res = await send(task);
  assert.deepEqual(res.results.map(r=>r.status), ['failed', 'skipped']);
  assert.deepEqual(calls, ['123']);
});

test('a Telegram account restriction stops the batch and records the code', async () => {
  const { client, input, preview, send } = noticeFixture();
  await personalDialogs(client, 0, '', { privateOnly:true });
  const task = { ...input, intervalSeconds:0 };
  let calls = 0;
  client.sendMessage = async () => {
    calls++;
    throw Object.assign(new Error('PEER_FLOOD'), {code:400,errorMessage:'PEER_FLOOD'});
  };
  await preview(task);
  const res = await send(task);
  assert.deepEqual(res.results.map(row=>row.status), ['failed','skipped']);
  assert.match(res.error,/PEER_FLOOD/);
  assert.equal(calls,1);
});

test('more than five selected private recipients can be sent in one task', async () => {
  const users = Array.from({ length: 7 }, (_, i) => new Api.User({ id: BigInt(i + 100), accessHash: 16n, firstName: `Recipient ${i + 1}` }));
  const peers = users.map(({ id }) => new Api.PeerUser({ userId: id }));
  const ids = users.map(({ id }) => String(id));
  const task = { ids, text: 'Notice', nonce: '21272d13-c251-405f-9bba-3d9a64818942' };
  const sent = [];
  const client = {
    async invoke() { return { ...result(peers.map(peer => row(peer, 20)), []), users }; },
    async getMessages() { assert.fail('Text notices must not read private chat history'); },
    async sendMessage(peer) { sent.push(String(peer.userId)); },
  };
  await personalDialogs(client, 0, '', { privateOnly: true });
  const preview = () => personalPublication(client, task, undefined, { notice: true, preview: true });
  assert.deepEqual((await preview()).recipients.map(r => r.id), ids);
  assert.deepEqual(sent, []);
  const output = await personalPublication(client, task, undefined, { notice: true });
  assert.deepEqual(output.results.map(r => r.status), ids.map(() => 'sent'));
  assert.deepEqual(sent, ids);
  await assert.rejects(personalPublication(client, { ...task, ids: ids.map(id => `-${id}`) }, undefined, { notice: true }), { status: 400 });
});

test('single-recipient messages use group speakers from the same account', async () => {
  const partialUser = new Api.User({ id: 812n, min: true, firstName: 'Group speaker' });
  const sent = [];
  const client = {
    async invoke(request) {
      if (request instanceof Api.messages.GetDialogs) return result([row(groupPeer, 81)], []);
      assert.ok(request instanceof Api.messages.SendMessage);
      assert.equal(request.noWebpage, true);
      sent.push([request.peer, request.message]);
      return new Api.UpdateShortSentMessage({ id: 82, out: true, date: 1000, pts: 1, ptsCount: 1 });
    },
    async getMessages() { return [{ id: 81, sender: partialUser, fromId: new Api.PeerUser({ userId: partialUser.id }), message: 'Group message' }]; },
  };
  const input = { sourceGroup: '-100123', text: 'Single private message', nonce: '21272d13-c251-405f-9bba-3d9a64818942' };
  await personalDialogs(client, 0);
  await assert.rejects(personalSend(client, '812', input), { status: 404 });
  const [message] = (await personalHistory(client, '-100123')).messages;
  assert.equal(message.author.canPrivateMessage, true);
  await assert.rejects(personalSend({}, '812', input), { status: 404 });
  await assert.rejects(personalSend(client, '812', { ...input, sourceGroup: '-100999' }), { status: 404 });
  await assert.rejects(personalSend(client, '999', input), { status: 404 });
  const first = await personalSend(client, '812', input);
  assert.equal(first.id, 82);
  assert.equal(first.outgoing, true);
  assert.equal(first.date, 1000);
  assert.deepEqual(await personalSend(client, '812', input), first);
  assert.equal(sent.length, 1);
  assert.ok(sent[0][0] instanceof Api.InputPeerUserFromMessage);
  assert.equal(sent[0][0].msgId, 81);
  assert.equal(sent[0][0].userId, partialUser.id);
  assert.equal(sent[0][1], input.text);
});

test('bulk private notices use existing dialogs and group speakers without an existing chat', async () => {
  const speaker = new Api.User({ id: 812n, min: true, firstName: 'Group speaker' });
  const source = new Api.Channel({ id: 800n, accessHash: 5n, title: 'Managed source', creator: true });
  const sourcePeer = new Api.PeerChannel({ channelId: source.id });
  const sent = [];
  const client = {
    async invoke(request) {
      if (request instanceof Api.messages.GetDialogs) {
        const loaded = result([row(groupPeer, 81), row(userPeer, 70), row(sourcePeer, 61)], []);
        return { ...loaded, chats: [...loaded.chats, source] };
      }
      const peer = request.peer || request.toPeer;
      assert.ok(peer instanceof Api.InputPeerUserFromMessage);
      assert.equal(String(peer.userId), '812');
      assert.equal(peer.msgId, 81);
      sent.push(request);
      const randomId = Array.isArray(request.randomId) ? request.randomId[0] : request.randomId;
      return new Api.UpdateShort({ update: new Api.UpdateMessageID({ id: 82, randomId }), date: 1000 });
    },
    async getMessages(peer, { ids }) {
      if (ids) return [{ className: 'Message', id: ids[0], message: 'Original' }];
      assert.equal(String(peer.channelId), '123');
      return [{ id: 81, sender: speaker, fromId: new Api.PeerUser({ userId: speaker.id }), message: 'Group message' }];
    },
    async sendMessage(peer, { message }) { sent.push([String(peer.userId), message]); },
    async uploadFile({ file }) { return new Api.InputFile({ id: 1n, parts: 1, name: file.name, md5Checksum: '' }); },
  };
  await personalDialogs(client, 0);
  await personalHistory(client, '-100123');
  const task = { ids: ['123', '812'], sourceGroup: '-100123', text: 'Hi {name}', nonce: '21272d13-c251-405f-9bba-3d9a64818942', linkPreview: true, link: { label: 'Details', url: 'https://example.com' } };
  const preview = (input, account = client) => personalPublication(account, input, undefined, { notice: true, preview: true });
  const send = input => personalPublication(client, input, undefined, { notice: true });
  await assert.rejects(preview({ ...task, sourceGroup: undefined }), { status: 404 });
  await assert.rejects(preview({ ...task, sourceGroup: '-100800' }), { status: 404 });
  await assert.rejects(preview({ ...task, ids: ['812'] }, {}), { status: 404 });
  assert.deepEqual((await preview(task)).recipients.map(row=>row.id), task.ids);
  await assert.rejects(send({ ...task, sourceGroup: '-100800' }), { status: 409 });
  assert.deepEqual(sent, []);
  assert.deepEqual((await send(task)).results.map(row=>row.status), ['sent', 'sent']);
  assert.deepEqual(sent[0], ['123', 'Hi Sample user\nDetails']);
  assert.ok(sent[1] instanceof Api.messages.SendMessage);
  assert.equal(sent[1].message, 'Hi Group speaker\nDetails');
  assert.equal(sent[1].noWebpage, false);
  assert.equal(sent[1].entities[0].offset, 'Hi Group speaker\n'.length);

  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=';
  const photo = { ...task, ids: ['812'], nonce: '21272d13-c251-405f-9bba-3d9a64818943', mode: 'image', image };
  await preview(photo);
  assert.equal((await send(photo)).results[0].status, 'sent');
  assert.ok(sent[2] instanceof Api.messages.SendMedia);
  assert.equal(sent[2].media.file.name, 'notice.png');
  const forward = { ...photo, nonce: '21272d13-c251-405f-9bba-3d9a64818944', mode: 'forward', source: { peer: '-100800', messageId: 61 } };
  await preview(forward);
  assert.equal((await send(forward)).results[0].status, 'sent');
  assert.ok(sent[3] instanceof Api.messages.ForwardMessages);
  assert.deepEqual(sent[3].id, [61]);
});

test('contextual private send confirms only the receipt tied to that request and does not auto-retry', async () => {
  const speaker = new Api.User({ id: 812n, min: true, firstName: 'Group speaker' });
  const denied = Object.assign(new Error('Private'), { errorMessage: 'USER_PRIVACY_RESTRICTED' });
  let behavior = 'matched';
  let attempts = 0;
  const client = {
    async invoke(request) {
      if (request instanceof Api.messages.GetDialogs) return result([row(groupPeer, 81)], []);
      assert.ok(request instanceof Api.messages.SendMessage);
      attempts++;
      if (behavior === 'denied') throw denied;
      const unrelated = new Api.UpdateMessageID({ id: 90, randomId: 0n });
      const matched = new Api.UpdateMessageID({ id: 91, randomId: request.randomId });
      return new Api.Updates({ updates: behavior === 'matched' ? [unrelated, matched] : [unrelated], users: [], chats: [], date: 1001, seq: 1 });
    },
    async getMessages() { return [{ id: 81, sender: speaker, fromId: new Api.PeerUser({ userId: speaker.id }), message: 'Group message' }]; },
  };
  await personalDialogs(client, 0);
  await personalHistory(client, '-100123');
  const send = suffix => personalSend(client, '812', { sourceGroup: '-100123', text: 'Single private message', nonce: `21272d13-c251-405f-9bba-3d9a6481894${suffix}` });
  const receipt = await send(2);
  assert.equal(receipt.id, 91);
  assert.equal(receipt.date, 1001);
  behavior = 'unmatched';
  await assert.rejects(send(3), { status: 502, message: /未确认/ });
  behavior = 'denied';
  await assert.rejects(send(4), error => error === denied);
  assert.equal(attempts, 3);
});
