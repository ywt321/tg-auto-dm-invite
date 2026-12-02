import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Api, utils } from 'teleproto';
import { CustomFile } from 'teleproto/client/uploads';
import { AccountError, floodSeconds, telegramDeadline, telegramSendError, tgAccountError } from './personal-accounts.mjs';
import { normalizeNotice, renderNotice } from './notice-content.mjs';

const dialogPageSize = 60;
const historyPageSize = 40;
const publicationLookupSize = 100;
const views = new WeakMap();

function viewFor(client) {
  if (!views.has(client)) views.set(client, { peers: new Map(), speakerPeers: new Map(), groupMembers: new Map(), cursors: new Map(), profiles: new Map(), images: new Map(), activeImages: 0, sent: new Map(), publications: new Map(), noticePreviews: new Map() });
  return views.get(client);
}

function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
  return value;
}

function rememberImage(view, key, descriptor) {
  return remember(view.images, key, Object.assign(view.images.get(key) || {}, descriptor), 240).key;
}

function describePeer(view, entity, explicitId) {
  const type = dialogType(entity);
  if (!type) return null;
  const id = explicitId || utils.getPeerId(entity);
  let avatar = null;
  if (entity.photo?.photoId) {
    const key = `a-${id}-${entity.photo.photoId}`;
    avatar = rememberImage(view, key, { key, entity });
  }
  const profile = {
    id, type, title: entity.self ? '收藏夹' : utils.getDisplayName(entity) || '未命名会话', avatar,
    username: entity.username || '', verified: !!entity.verified, bot: !!entity.bot,
    members: entity.participantsCount ?? null, self: !!entity.self,
  };
  remember(view.profiles, id, { profile, entity }, 1600);
  return profile;
}

function dialogType(entity) {
  if (!entity || entity.left || entity.deactivated || entity.migratedTo) return null;
  if (entity.className === 'User') return 'private';
  if (entity.className === 'Chat') return 'group';
  if (entity.className === 'Channel') return entity.megagroup || entity.gigagroup ? 'group' : 'channel';
  return null;
}

function canPublish(entity, type = dialogType(entity)) {
  if (!['group', 'channel'].includes(type) || entity.min || entity.restricted) return false;
  if (type === 'channel') return !!(entity.creator || entity.adminRights?.postMessages);
  return true;
}

const noticeSourceAllowed = entity => !!entity && !entity.noforwards && (entity.self ||
  (canPublish(entity) && !!(entity.creator || entity.adminRights)));

function messageKind(message) {
  if (message.action) return 'service';
  switch (message.media?.className) {
    case 'MessageMediaPhoto': return 'photo';
    case 'MessageMediaDocument': return 'file';
    case 'MessageMediaPoll': return 'poll';
    case 'MessageMediaEmpty':
    case 'MessageMediaWebPage':
    case undefined: return 'text';
    default: return 'media';
  }
}

function cursorFor(view, folder, offset, anchor, scope) {
  const key = randomUUID();
  view.cursors.set(key, { folder, offset, anchor, scope });
  while (view.cursors.size > 512) view.cursors.delete(view.cursors.keys().next().value);
  return key;
}

const canReceiveNotice = entity => dialogType(entity) === 'private' && !entity.self && !entity.bot && !entity.deleted && !entity.restricted && !entity.min;

export async function personalDialogs(client, folder, cursor = '', { managedOnly = false, privateOnly = false } = {}) {
  const view = viewFor(client);
  const scope = managedOnly ? 'managed' : privateOnly ? 'private' : 'all';
  const saved = cursor && view.cursors.get(cursor);
  if (cursor && (!saved || saved.folder !== folder || saved.scope !== scope)) throw new AccountError(400, '会话列表已更新，请重新同步');
  const start = { offsetId: 0, offsetDate: 0, offsetPeer: new Api.InputPeerEmpty() };
  const response = await client.invoke(new Api.messages.GetDialogs({
    ...start, ...saved?.offset, excludePinned: Boolean(saved), folderId: folder,
    limit: dialogPageSize, hash: 0n,
  }));
  if (!Array.isArray(response.dialogs)) throw new AccountError(502, 'Telegram 没有返回会话列表');

  const entities = new Map([...response.users, ...response.chats].filter(entity => entity.className !== 'UserEmpty').map(entity => [utils.getPeerId(entity), entity]));
  const messages = new Map(response.messages.filter(msg => msg.peerId).map(msg => [`${utils.getPeerId(msg.peerId)}:${msg.id}`, msg]));
  const dialogs = [];
  let offset;
  let anchor = '';
  for (const dialog of response.dialogs) {
    if (dialog.className !== 'Dialog') continue;
    const id = utils.getPeerId(dialog.peer);
    const entity = entities.get(id);
    const msg = messages.get(`${id}:${dialog.topMessage}`);
    let inputPeer;
    try { if (entity) inputPeer = utils.getInputPeer(entity); } catch { /* An incomplete peer is not a history target. */ }
    if (inputPeer && !dialog.pinned && dialog.topMessage > 0) {
      offset = { offsetId: dialog.topMessage, offsetDate: msg?.date || 0, offsetPeer: inputPeer };
      anchor = id;
    }
    const type = dialogType(entity);
    if (!inputPeer || !type) { view.peers.delete(id); continue; }
    if (managedOnly && !canPublish(entity, type)) continue;
    if (privateOnly && !canReceiveNotice(entity)) continue;
    remember(view.peers, id, { inputPeer, entity }, 3000);
    if (managedOnly || privateOnly) {
      dialogs.push({ id, type, title: utils.getDisplayName(entity) || '未命名会话', username: entity.username || '' });
      continue;
    }
    dialogs.push({
      ...describePeer(view, entity, id), archived: folder === 1, pinned: !!dialog.pinned,
      noticeSource: noticeSourceAllowed(entity),
      unread: dialog.unreadCount || 0, date: msg?.date || null,
      preview: (msg?.message || '').slice(0, 180), kind: msg ? messageKind(msg) : null,
      writable: type === 'private' ? !entity.deleted && !entity.restricted : type === 'group'
        ? !!(entity.creator || entity.adminRights || !(entity.bannedRights?.sendMessages || entity.bannedRights?.sendPlain || entity.defaultBannedRights?.sendMessages || entity.defaultBannedRights?.sendPlain))
        : !!(entity.creator || entity.adminRights?.postMessages),
    });
  }
  const hasMore = response.className === 'messages.DialogsSlice' && response.dialogs.length > 0;
  // An initial page containing only pins can resume at the top with pins excluded.
  if (hasMore && !offset && !saved) offset = start;
  const nextCursor = hasMore && offset && (!saved || offset.offsetId !== saved.offset.offsetId || anchor !== saved.anchor)
    ? cursorFor(view, folder, offset, anchor, scope) : null;
  return { dialogs, nextCursor };
}

function chatPeer(view, id) {
  const peer = view.peers.get(id);
  if (!peer) throw new AccountError(404, '未找到此账号的会话，请先同步会话列表');
  return peer;
}

export function requireEngagementGroup(client, id) {
  const { entity, inputPeer } = chatPeer(viewFor(client), id);
  if (dialogType(entity) !== 'group' || !canPublish(entity)) {
    throw new AccountError(403, '所选目标不是此账号可用的群组');
  }
  return inputPeer;
}

export async function personalGroupMembers(client, groupId, offset = 0) {
  const view = viewFor(client);
  const { entity } = chatPeer(view, groupId);
  requireEngagementGroup(client, groupId);
  const previous = view.groupMembers.get(groupId);
  if (offset && offset !== previous?.nextOffset) throw new AccountError(400, '成员名单已更新，请重新刷新');
  if (!offset) view.groupMembers.delete(groupId);

  let participants, users, nextOffset = null;
  let total = previous?.total ?? null;
  let fullList = previous?.fullList ?? false;
  let hidden = previous?.hidden ?? false;
  let limited = false;
  if (entity.className === 'Chat') {
    const full = await client.invoke(new Api.messages.GetFullChat({ chatId: entity.id }));
    participants = full.fullChat?.participants?.participants;
    users = full.users;
    total = participants?.length ?? null;
  } else {
    const channel = utils.getInputChannel(entity);
    if (offset === 0) {
      const { fullChat } = await client.invoke(new Api.channels.GetFullChannel({ channel }));
      total = fullChat.participantsCount ?? entity.participantsCount ?? null;
      fullList = Boolean(fullChat.canViewParticipants);
      hidden = Boolean(fullChat.participantsHidden && !fullList);
    }
    const filter = fullList ? new Api.ChannelParticipantsSearch({ q: '' }) : new Api.ChannelParticipantsRecent();
    const page = await client.invoke(new Api.channels.GetParticipants({ channel, filter, offset, limit: 200, hash: 0n }))
      .catch(error => {
        if (error.errorMessage === 'CHAT_ADMIN_REQUIRED') {
          limited = true;
          return { participants: [], users: [], count: 0 };
        }
        throw error;
      });
    participants = page.participants;
    users = page.users;
    if (Array.isArray(participants) && participants.length && offset + participants.length < page.count) {
      nextOffset = offset + participants.length;
    }
  }
  if (!Array.isArray(participants) || !Array.isArray(users)) {
    throw new AccountError(403, 'Telegram 未向此账号开放该群的成员列表');
  }

  const ids = new Set(participants.map(participant => String(participant.userId)));
  const seen = offset ? previous.seen : new Set();
  const peers = offset ? previous.peers : new Map();
  const members = [];
  for (const user of users) {
    const id = String(user.id);
    if (!ids.has(id) || peers.has(id) || user.self || user.bot || user.deleted || user.restricted) continue;
    const saved = view.peers.get(id);
    const entry = canReceiveNotice(user) && user.accessHash != null ? { inputPeer: utils.getInputPeer(user), entity: user } :
      canReceiveNotice(saved?.entity) ? saved : null;
    if (!entry) continue;
    peers.set(id, entry);
    members.push({ id, title: utils.getDisplayName(entry.entity) || 'Telegram 用户', username: entry.entity.username || '', canPrivateMessage: true });
  }
  const previousSize = seen.size;
  for (const id of ids) seen.add(id);
  if (nextOffset !== null && offset && seen.size === previousSize) {
    nextOffset = null;
    limited = true;
  }
  limited ||= hidden || (nextOffset === null && total !== null && seen.size < total);
  remember(view.groupMembers, groupId, { peers, seen, nextOffset, total, fullList, hidden }, 8);
  return { members, nextOffset, limited, hidden, total, visible: seen.size };
}

function groupRecipient(view, groupId, id) {
  const entry = view.groupMembers.get(groupId)?.peers.get(id);
  if (entry && dialogType(view.peers.get(groupId)?.entity) === 'group') return entry;
  return speakerPeer(view, groupId, id);
}

function rememberSpeaker(view, groupId, msg, sender) {
  const group = view.peers.get(groupId);
  const entity = msg.sender;
  if (dialogType(group?.entity) !== 'group' || msg.out || msg.action || sender?.type !== 'private' ||
      sender.self || sender.bot || entity.deleted || entity.restricted) return false;
  let inputPeer;
  if (!entity.min && entity.accessHash != null) inputPeer = utils.getInputPeer(entity);
  if (!inputPeer && msg.id > 0 && msg.fromId?.className === 'PeerUser' && String(msg.fromId.userId) === sender.id) {
    inputPeer = new Api.InputPeerUserFromMessage({ peer: group.inputPeer, msgId: msg.id, userId: entity.id });
  }
  if (!inputPeer) return false;
  remember(view.speakerPeers, `${groupId}:${sender.id}`, { inputPeer, entity }, 1000);
  return true;
}

export async function personalGroupSpeakers(client, groupId) {
  const view = viewFor(client);
  const inputPeer = requireEngagementGroup(client, groupId);
  const messages = await client.getMessages(inputPeer, { limit: 80 });
  const speakers = new Map();
  for (const message of messages) {
    const entity = message?.sender;
    if (!entity || dialogType(entity) !== 'private' || message.out || message.action) continue;
    const id = String(entity.id);
    if (speakers.has(id)) continue;
    const title = utils.getDisplayName(entity) || 'Telegram 用户';
    const author = { id, type:'private', title, self:entity.self, bot:entity.bot };
    if (rememberSpeaker(view, groupId, message, author)) {
      speakers.set(id, { id, title, username:entity.username || '', canPrivateMessage:true });
    }
  }
  return { speakers:[...speakers.values()] };
}

function speakerPeer(view, groupId, id) {
  const peer = view.speakerPeers.get(`${groupId}:${id}`);
  if (!peer || dialogType(view.peers.get(groupId)?.entity) !== 'group') {
    throw new AccountError(404, '未找到此账号加载的群成员或发言人，请刷新来源名单');
  }
  return peer;
}

function describeMessage(view, peerId, msg) {
  const sender = msg.sender ? describePeer(view, msg.sender) : null;
  const result = {
    id: msg.id, date: msg.date || null, editedAt: msg.editDate || null,
    sender: msg.sender ? utils.getDisplayName(msg.sender) : msg.postAuthor || '',
    senderId: msg.senderId?.toString() || '', outgoing: !!msg.out,
    text: msg.message || '', kind: messageKind(msg),
  };
  if (sender) result.author = rememberSpeaker(view, peerId, msg, sender) ? { ...sender, canPrivateMessage: true } : sender;
  if (msg.replyTo?.replyToMsgId && !msg.replyTo.replyToPeerId) {
    result.reply = { id: msg.replyTo.replyToMsgId, quote: (msg.replyTo.quoteText || '').slice(0, 240) };
  }
  const sizes = msg.media?.photo?.sizes || [];
  const thumb = sizes.filter(s => (s.className === 'PhotoSize' || s.className === 'PhotoSizeProgressive') && s.w <= 960 && s.h <= 960 && (s.size || Math.max(...(s.sizes || [0]))) <= 256 * 1024).sort((a, b) => b.w * b.h - a.w * a.h)[0];
  if (thumb && !msg.media.ttlSeconds) {
    const key = `p-${peerId}-${msg.id}-${msg.media.photo.id}`;
    result.image = rememberImage(view, key, { key, media: msg.media, thumb: thumb.type });
    result.imageWidth = thumb.w;
    result.imageHeight = thumb.h;
  }
  return result;
}

export async function personalHistory(client, peerId, before = 0, { search, pinned } = {}) {
  const view = viewFor(client);
  const { inputPeer } = chatPeer(view, peerId);
  const batch = await client.getMessages(inputPeer, {
    limit: pinned ? 1 : historyPageSize + 1, offsetId: before,
    ...(search ? { search } : {}), ...(pinned ? { filter: new Api.InputMessagesFilterPinned() } : {}),
  });
  const page = batch.slice(0, historyPageSize);
  return {
    messages: page.map(msg => describeMessage(view, peerId, msg)),
    nextBefore: batch.length > historyPageSize ? page.at(-1).id : null,
  };
}

export async function personalProfile(client, id) {
  const view = viewFor(client);
  const entry = view.profiles.get(id) || (view.peers.has(id) ? { entity: view.peers.get(id).entity } : null);
  if (!entry) throw new AccountError(404, '找不到此资料，请先打开包含它的会话');
  const { entity } = entry;
  const args = entity.className === 'User' ? new Api.users.GetFullUser({ id: utils.getInputUser(entity) })
    : entity.className === 'Chat' ? new Api.messages.GetFullChat({ chatId: entity.id })
    : new Api.channels.GetFullChannel({ channel: utils.getInputChannel(entity) });
  const data = await client.invoke(args);
  const full = data.fullUser || data.fullChat;
  const updated = [...(data.users || []), ...(data.chats || [])].find(e => e.className === entity.className && String(e.id) === String(entity.id));
  const profile = describePeer(view, updated || entity, id);
  return { ...profile, about: full?.about || '', members: full?.participantsCount ?? full?.participants?.participants?.length ?? profile.members };
}

export async function personalImage(client, key) {
  const view = viewFor(client);
  const entry = view.images.get(key);
  if (!entry) throw new AccountError(404, '图片已过期，请重新同步会话');
  if (entry.data) return entry.data;
  if (entry.pending) return entry.pending;
  if (view.activeImages >= 6) throw new AccountError(429, '正在加载图片');
  view.activeImages++;
  entry.pending = (async () => {
    const bytes = entry.entity ? await client.downloadProfilePhoto(entry.entity, { isBig: false })
      : await client.downloadMedia(entry.media, { thumb: entry.thumb });
    if (!Buffer.isBuffer(bytes) || bytes.length > 320 * 1024 || bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) throw new AccountError(404, '没有可显示的图片');
    const live = view.images.get(key);
    if (live) live.data = bytes;
    return bytes;
  })();
  try { return await entry.pending; }
  finally { view.activeImages--; entry.pending = null; }
}

async function invokeDeliveryReceipt(client, request, peer) {
  const result = await client.invoke(request);
  const randomId = Array.isArray(request.randomId) ? request.randomId[0] : request.randomId;
  let id;
  if (result instanceof Api.UpdateShortSentMessage) {
    id = result.id;
  } else {
    const updates = result instanceof Api.UpdateShort ? [result.update] :
      result instanceof Api.Updates || result instanceof Api.UpdatesCombined ? result.updates : [];
    id = updates.find(update => update instanceof Api.UpdateMessageID &&
      String(update.randomId) === String(randomId))?.id;
  }
  if (!Number.isInteger(id) || id < 1) throw new AccountError(502, '发送结果未确认，请先到 Telegram 核对，不要重复发送');
  const update = result.updates?.find(item => item instanceof Api.UpdateNewMessage && item.message?.id === id &&
    item.message.out && item.message.peerId instanceof Api.PeerUser && String(item.message.peerId.userId) === String(peer.userId));
  return { id, date: update?.message.date ?? result.date, out: true, message: request.message };
}

function sendFromGroupMessage(client, peer, text, entities, linkPreview = false) {
  return invokeDeliveryReceipt(client, new Api.messages.SendMessage({ peer, message: text, noWebpage: !linkPreview, entities }), peer);
}

export async function personalSend(client, peerId, input) {
  const view = viewFor(client);
  const text = typeof input?.text === 'string' ? input.text.trim() : '';
  const reply = input?.reply;
  const nonce = input?.nonce;
  const sourceGroup = input?.sourceGroup;
  if (sourceGroup !== undefined && (typeof sourceGroup !== 'string' || !/^-\d{1,20}$/.test(sourceGroup) || !/^[1-9]\d{0,19}$/.test(peerId) || reply != null)) {
    throw new AccountError(400, '群内发言人私信参数不正确');
  }
  if (!text || text.length > 4096 || (reply != null && (!Number.isInteger(reply) || reply <= 0 || reply > 2147483647)) || typeof nonce !== 'string' || !/^[\da-f-]{36}$/i.test(nonce)) throw new AccountError(400, '消息内容或回复参数不正确');
  const old = view.sent.get(nonce);
  if (old) {
    if (old.peerId !== peerId || old.text !== text || old.reply !== reply || old.sourceGroup !== sourceGroup) throw new AccountError(409, '发送参数已变更，请重新提交');
    return old.message;
  }
  const { inputPeer } = sourceGroup ? groupRecipient(view, sourceGroup, peerId) : chatPeer(view, peerId);
  const msg = inputPeer instanceof Api.InputPeerUserFromMessage
    ? await sendFromGroupMessage(client, inputPeer, text)
    : await client.sendMessage(inputPeer, { message: text, replyTo: reply || undefined, parseMode: undefined, formattingEntities: [], linkPreview: false });
  if (!Number.isInteger(msg?.id) || msg.id < 1) throw new AccountError(502, '发送结果未确认，请先到 Telegram 核对，不要重复发送');
  const message = describeMessage(view, peerId, msg);
  remember(view.sent, nonce, { peerId, text, reply, sourceGroup, message }, 32);
  return message;
}

async function noticeSource(client, view, source) {
  const { entity, inputPeer } = chatPeer(view, source.peer);
  if (!noticeSourceAllowed(entity)) throw new AccountError(403, '只能转发收藏夹或所管理群组、频道中允许转发的消息');
  const [message] = await telegramDeadline(() => client.getMessages(inputPeer, { ids: [source.messageId] }), 8_000, '读取原消息超时');
  if (message?.className !== 'Message' || message.id !== source.messageId || message.noforwards) throw new AccountError(403, '原消息不存在或不允许转发');
  return { inputPeer, name: entity.self ? '收藏夹' : utils.getDisplayName(entity), text: (message.message || '媒体消息').slice(0, 800), version: [message.message, message.editDate, String(message.media?.photo?.id || message.media?.document?.id || '')] };
}

export function validatePublication(input, notice = false) {
  const { ids, nonce } = input || {};
  const text = typeof input?.text === 'string' ? input.text.trim() : '';
  const idPattern = notice ? /^[1-9]\d{0,19}$/ : /^-\d{1,20}$/;
  if (!Array.isArray(ids) || ids.length < 1 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !idPattern.test(id)) || (!notice && (!text || text.length > 3500)) ||
      typeof nonce !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(nonce)) {
    throw new AccountError(400, notice ? '请选择至少 1 个有效且不重复的私聊对象，并重新预览' : '请选择至少 1 个有效且不重复的群组或频道，并填写不超过 3500 字的消息');
  }
  return { ids, nonce, text };
}

export async function personalPublication(client, input, onError = () => {}, { notice = false, preview = false, onProgress, replyTo, requireReceipt = false } = {}) {
  const { ids, nonce, text } = validatePublication(input, notice);
  const view = viewFor(client);
  const content = notice ? normalizeNotice(input) : null;
  const sourceGroup = notice ? input.sourceGroup : undefined;
  if (sourceGroup !== undefined && (typeof sourceGroup !== 'string' || !/^-\d{1,20}$/.test(sourceGroup))) {
    throw new AccountError(400, '群内发言人私信参数不正确');
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([notice, ids, content || text, sourceGroup, replyTo])).digest('hex');
  const prior = !preview && view.publications.get(nonce);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new AccountError(409, '发送内容或目标已变化，请重新预览');
    return prior.result;
  }
  let renderAt = Date.now();
  let previewHash;
  if (notice && !preview) {
    const checked = view.noticePreviews.get(nonce);
    if (!checked || checked.fingerprint !== fingerprint || checked.expires <= Date.now()) throw new AccountError(409, '私信预览已失效，请重新预览');
    renderAt = checked.renderAt;
    previewHash = checked.previewHash;
    view.noticePreviews.delete(nonce);
  }

  const entries = ids.map(id => {
    const dialog = view.peers.get(id);
    if (sourceGroup && !canReceiveNotice(dialog?.entity)) return groupRecipient(view, sourceGroup, id);
    const entry = chatPeer(view, id);
    if (notice ? !canReceiveNotice(entry.entity) : !canPublish(entry.entity)) throw new AccountError(403, '其中一个目标不属于此账号可发送的会话');
    return entry;
  });
  const peers = entries.map(({ inputPeer }) => {
    return inputPeer;
  });
  const results = [];
  const rendered = [];
  let forward;
  if (notice) {
    if (content.source) forward = await noticeSource(client, view, content.source);
    for (const [i, { entity }] of entries.entries()) {
      const title = utils.getDisplayName(entity) || '私聊';
      results.push({ id: ids[i], title, status: 'skipped' });
      rendered.push(forward ? { message: forward.text } : renderNotice(content, { id: ids[i], title, username: entity.username }, renderAt));
    }
    const recipients = results.map(({ id, title }, i) => ({ id, title, text: rendered[i].message, linkLabel: rendered[i].linkLabel, linkUrl: rendered[i].linkUrl }));
    const hash = createHash('sha256').update(JSON.stringify([recipients, forward?.name, forward?.version])).digest('hex');
    if (preview) {
      remember(view.noticePreviews, nonce, { fingerprint, renderAt, previewHash: hash, expires: Date.now() + 5 * 60_000 }, 32);
      return { recipients, sourceTitle: forward?.name };
    }
    if (hash !== previewHash) throw new AccountError(409, '收件人资料或原消息已变更，请重新预览');
  } else {
    for (let start = 0; start < peers.length; start += publicationLookupSize) {
      const batch = peers.slice(start, start + publicationLookupSize);
      const entities = await telegramDeadline(() => client.getEntity(batch), 12_000, '核对群组或频道超时，本次未发送');
      const byId = new Map(entities.filter(Boolean).map(entity => [utils.getPeerId(entity), entity]));
      for (const id of ids.slice(start, start + batch.length)) {
        const entity = byId.get(id);
        if (!canPublish(entity)) throw new AccountError(403, '其中一个群组或频道已不可用，本次未发送');
        results.push({ id, title: utils.getDisplayName(entity) || '群组或频道', status: 'skipped' });
      }
    }
  }

  const result = { results };
  remember(view.publications, nonce, { fingerprint, result }, 64);
  const photo = content?.image ? Buffer.from(content.image.data, 'base64') : null;
  for (let i = 0; i < peers.length; i++) {
    if (i && content?.intervalSeconds) await delay(content.intervalSeconds * 1000);
    if (onProgress) await onProgress({ ...results[i], status: 'sending' });
    let stop = false;
    try {
      const renderedMessage = rendered[i];
      const delivered = await telegramDeadline(async () => {
        const peer = peers[i];
        if (peer instanceof Api.InputPeerUserFromMessage) {
          if (forward) {
            const request = new Api.messages.ForwardMessages({ fromPeer: forward.inputPeer, id: [content.source.messageId], toPeer: peer });
            return invokeDeliveryReceipt(client, request, peer);
          }
          if (photo) {
            const file = await client.uploadFile({ file: new CustomFile(content.image.name, photo.length, '', photo), workers: 1 });
            const request = new Api.messages.SendMedia({ peer, media: new Api.InputMediaUploadedPhoto({ file }), message: renderedMessage.message });
            return invokeDeliveryReceipt(client, request, peer);
          }
          return sendFromGroupMessage(client, peer, renderedMessage.message, renderedMessage.entities, content.linkPreview);
        }
        if (forward) return client.forwardMessages(peers[i], { fromPeer: forward.inputPeer, messages: [content.source.messageId] });
        if (photo) return client.sendFile(peers[i], { file: new CustomFile(content.image.name, photo.length, '', photo), caption: renderedMessage.message, formattingEntities: [] });
        if (requireReceipt) {
          return invokeDeliveryReceipt(client, new Api.messages.SendMessage({ peer, message: text, noWebpage: true,
            ...(replyTo ? { replyTo: new Api.InputReplyToMessage({ replyToMsgId: replyTo }) } : {}) }), peer);
        }
        return client.sendMessage(peers[i], { message: renderedMessage?.message ?? text, ...(replyTo ? { replyTo } : {}), formattingEntities: renderedMessage?.entities ?? [], linkPreview: content?.linkPreview ?? false });
      }, photo ? 25_000 : 12_000, '发送结果未确认，请到 Telegram 核对');
      results[i].status = 'sent';
      if (Number.isInteger(delivered?.id) && delivered.id > 0) results[i].messageId = delivered.id;
    } catch (error) {
      onError(error);
      const diagnostic = notice ? telegramSendError(error) : tgAccountError(error);
      const rejected = ['recipient','account'].includes(diagnostic.scope) || [400, 401, 403, 406].includes(error.code) || floodSeconds(error) > 0;
      results[i].status = rejected ? 'failed' : 'unknown';
      results[i].error = rejected ? diagnostic.message : '请先到 Telegram 核对，避免重复发送';
      if (diagnostic.rpcCode) results[i].error += `（${diagnostic.rpcCode}）`;
      if (notice && diagnostic.scope === 'account') result.error = results[i].error;
      stop = true;
    }
    if (onProgress) await onProgress(results[i]);
    if (stop) break;
  }
  return result;
}
