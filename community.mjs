import { randomUUID } from 'node:crypto';

const DAY = 86400000;
export const isGroup = chat => ['group', 'supergroup', 'channel'].includes(chat?.type);
const isAdmin = m => ['creator', 'administrator'].includes(m?.status);
export const canPost = (chat, m) => isAdmin(m) && (chat.type !== 'channel' || m.status === 'creator' || m.can_post_messages === true);
const canInvite = m => isAdmin(m) && (m.status === 'creator' || m.can_invite_users === true);
export const isSubscriber = c => c?.type === 'private' && c.inbound && c.subscribed && c.subscriptionSource === 'self' && !c.blocked;
export class CommunityError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function recordConsent(chat, bot, message) {
  if (chat.type !== 'private' || !message?.from || message.from.is_bot || String(message.from.id) !== String(chat.id)) return;
  const cmd = String(message.text || '').trim().toLowerCase();
  const username = bot.username?.toLowerCase();
  if (['/start subscribe', `/start@${username} subscribe`, '/subscribe', `/subscribe@${username}`].includes(cmd)) {
    chat.subscribed = true;
    chat.subscriptionSource = 'self';
  } else if (['/stop', `/stop@${username}`, '/unsubscribe', `/unsubscribe@${username}`].includes(cmd)) chat.subscribed = false;
}

export function recordRequest(state, bot, request) {
  const invite = state.invites.find(i => i.botId === bot.id && i.chatId === String(request.chat?.id) && i.link === request.invite_link?.invite_link);
  if (!invite || !request.from || request.from.is_bot) return;
  const userId = String(request.from.id), at = Number.isSafeInteger(request.date) ? request.date * 1000 : Date.now();
  const existing = state.applicants.find(a => a.inviteId === invite.id && a.userId === userId);
  if (existing && existing.at >= at) return;
  const data = { id: existing?.id || randomUUID(), inviteId: invite.id, userId, name: [request.from.first_name, request.from.last_name].filter(Boolean).join(' ').slice(0,120), at, state: 'pending' };
  if (existing) Object.assign(existing, data); else state.applicants.unshift(data);
}

export function groupActivity(state, bot, chat, kind, time = Date.now()) {
  state.communityEvents.unshift({ botId:bot.id, chatId:chat.id, kind, time:Number.isFinite(time) ? Math.min(time,Date.now()) : Date.now() });
  if (state.communityEvents.length > 10000) state.communityEvents.length = 10000;
}

export function communitySnapshot(state) {
  const cutoff = Date.now() - 30 * DAY, history = new Map();
  for (const e of state.communityEvents) {
    if (e.time < cutoff) continue;
    const day = new Date(e.time + 28800000).toISOString().slice(0, 10), key = JSON.stringify([e.botId,e.chatId,e.kind,day]);
    if (history.has(key)) history.get(key).count++;
    else history.set(key, { botId:e.botId,chatId:e.chatId,kind:e.kind,day,count:1 });
  }
  return { invites:state.invites, applicants:state.applicants, events:state.communityEvents.filter(e=>e.time>=cutoff).slice(0,200), history:[...history.values()].sort((a,b)=>b.day.localeCompare(a.day)).slice(0,1000) };
}

export function communityCommands({ state, getBot, getChat, telegram, persist }) {
  const reviewing = new Set();
  function botFor(id) {
    const bot = getBot(String(id));
    if (!bot) throw new CommunityError('机器人未连接', 404);
    return bot;
  }
  const chatFor = (bot, id) => getChat(bot.id, String(id));
  async function rights(bot, chat) {
    return telegram(bot, 'getChatMember', { chat_id:chat.id, user_id:bot.telegramId });
  }
  return async (action, data) => {
    if (action === 'moderate-contact') {
      const bot = botFor(data.botId), chat = chatFor(bot, data.chatId);
      if (!chat?.inbound || chat.type !== 'private') throw new CommunityError('联系人不存在', 404);
      if (data.mode === 'disable') chat.subscribed = false;
      else if (['block','unblock'].includes(data.mode)) chat.blocked = data.mode === 'block';
      else throw new CommunityError('无效操作');
      await persist(); return { ok:true };
    }
    if (action === 'group-sync' || action === 'group-authorize') {
      const bot = botFor(data.botId), ref = String(data.chatId || '').trim().replace(/^https:\/\/t\.me\//i, '@').replace(/\/$/,'');
      if (!/^(-\d{1,18}|@[A-Za-z][\w]{3,31})$/.test(ref)) throw new CommunityError('请输入群组 ID、@用户名或公开链接');
      if (action === 'group-sync' && !isGroup(chatFor(bot,ref))) throw new CommunityError('群组不存在',404);
      const remote = await telegram(bot, 'getChat', { chat_id:ref });
      if (!isGroup(remote)) throw new CommunityError('目标不是群组或频道');
      const member = await rights(bot,remote), id = String(remote.id);
      const count = await telegram(bot,'getChatMemberCount',{chat_id:id}).catch(e=>{if([400,403].includes(e.code))return null;throw e;});
      let chat = chatFor(bot,id);
      if (!chat) { chat = { botId:bot.id,id }; state.chats.push(chat); }
      const posting = canPost(remote,member), inviting = canInvite(member);
      Object.assign(chat, { title:remote.title || id, username:remote.username || '', type:remote.type, botStatus:member.status, posting, inviting, members:count, authorized:(posting || inviting) && (chat.authorized === true || action === 'group-authorize') });
      await persist();
      if (action === 'group-authorize' && !chat.authorized) throw new CommunityError('请先将机器人设为管理员并授予发言或邀请权限',409);
      return { ok:true };
    }
    if (action === 'group-leave' || action === 'faq') {
      const bot = botFor(data.botId), chat = chatFor(bot,data.chatId);
      if (!isGroup(chat) || ['left','kicked'].includes(chat.botStatus)) throw new CommunityError('群组不可用',404);
      if (action === 'group-leave') {
        await telegram(bot,'leaveChat',{chat_id:chat.id});
        Object.assign(chat,{ botStatus:'left',authorized:false,posting:false,inviting:false });
      } else {
        if (chat.type === 'channel' || !chat.authorized || !canPost(chat,await rights(bot,chat))) throw new CommunityError('群组未获授权或无法发言',409);
        if (typeof data.text !== 'string' || data.text.length > 3500) throw new CommunityError('FAQ 回复过长');
        chat.faq = data.text.trim();
      }
      await persist(); return { ok:true };
    }
    if (action === 'invite-create') {
      const bot = botFor(data.botId), chat = chatFor(bot,data.chatId), title = typeof data.name === 'string' && data.name.trim();
      if (!title || title.length > 32 || ![1,3,7,30].includes(data.days)) throw new CommunityError('请填写邀请名称和有效期');
      if (!isGroup(chat) || !chat.authorized || !canInvite(await rights(bot,chat))) throw new CommunityError('群组未授权或机器人没有邀请权限',409);
      const expires = Date.now() + data.days * DAY;
      const out = await telegram(bot,'createChatInviteLink',{chat_id:chat.id,name:title,expire_date:Math.floor(expires/1000),creates_join_request:true});
      state.invites.unshift({id:randomUUID(),botId:bot.id,chatId:chat.id,name:title,link:out.invite_link,expires,revoked:false});
      await persist(); return { ok:true };
    }
    if (action === 'invite-revoke') {
      const inv = state.invites.find(i=>i.id===data.id && !i.revoked);
      if (!inv) throw new CommunityError('邀请链接不存在或已撤销',404);
      const bot = botFor(inv.botId);
      await telegram(bot,'revokeChatInviteLink',{chat_id:inv.chatId,invite_link:inv.link});
      inv.revoked = true; await persist(); return { ok:true };
    }
    if (action === 'invite-review') {
      const a = state.applicants.find(item=>item.id===data.id && item.state==='pending');
      const inv = a && state.invites.find(i=>i.id===a.inviteId);
      if (!inv || !['approve','decline'].includes(data.mode)) throw new CommunityError('申请已处理或不存在',409);
      const key = JSON.stringify([inv.botId,inv.chatId,a.userId]);
      if (reviewing.has(key)) throw new CommunityError('申请正在处理',409);
      reviewing.add(key);
      try {
        const bot = botFor(inv.botId), chat = chatFor(bot,inv.chatId);
        if (!chat?.authorized || !canInvite(await rights(bot,chat))) throw new CommunityError('机器人没有邀请权限',409);
        a.state = 'checking'; await persist();
        try { await telegram(bot,`${data.mode}ChatJoinRequest`,{chat_id:inv.chatId,user_id:Number(a.userId)}); }
        catch(e) { a.state = [429,403].includes(e.code) ? 'pending' : 'unknown'; await persist(); throw e; }
        a.state = data.mode==='approve'?'approved':'declined';
        await persist(); return { ok:true };
      } finally { reviewing.delete(key); }
    }
    throw new CommunityError('接口不存在',404);
  };
}
