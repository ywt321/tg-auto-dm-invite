export class AccountError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function telegramDeadline(operation, timeoutMs, message) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new AccountError(504, message)), timeoutMs); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function parseTelegramCredentials(input) {
  let { apiId, apiHash } = input ?? {};
  if (typeof apiId === 'number' && Number.isInteger(apiId)) apiId = String(apiId);
  if (typeof apiId !== 'string' || !/^\d{1,10}$/.test(apiId.trim()) || Number(apiId) < 1 || Number(apiId) > 2147483647) {
    throw new AccountError(400, '请输入有效的 Telegram API ID（正整数）');
  }
  if (typeof apiHash !== 'string' || !/^[a-f0-9]{32}$/i.test(apiHash.trim())) {
    throw new AccountError(400, '请输入 32 位十六进制的 Telegram API Hash');
  }
  return { apiId: Number(apiId), apiHash: apiHash.trim().toLowerCase() };
}

const usernamePattern = /^[a-zA-Z][a-zA-Z0-9_]{2,31}$/;

export function searchTarget(value) {
  const query = String(value ?? '').trim();
  if (query.length < 2 || query.length > 100) throw new AccountError(400, '请输入 2 至 100 个字符的关键词或公开群链接');
  if (query.startsWith('@') || /^(?:https?:|t\.me\/)/i.test(query)) {
    const username = query.startsWith('@') ? query.slice(1) : query.match(/^(?:https:\/\/)?t\.me\/([a-zA-Z0-9_]+)\/?$/i)?.[1];
    if (!usernamePattern.test(username || '')) throw new AccountError(400, '仅支持 @用户名 或 https://t.me/用户名，不支持私有邀请链接');
    return { username };
  }
  return { query };
}

function publicGroup(entity, username = entity.username) {
  if (entity.className !== 'Channel' || !entity.megagroup || entity.min || entity.accessHash == null || !usernamePattern.test(username || '')) return null;
  const count = entity.participantsCount;
  return { id: String(entity.id), title: entity.title || username, username, participantsCount: Number.isInteger(count) && count >= 0 ? count : null, status: entity.left === true ? 'available' : 'joined', requiresApproval: Boolean(entity.joinRequest) };
}

async function resolveGroup(client, Api, username) {
  const result = await client.invoke(new Api.contacts.ResolveUsername({ username }));
  const entity = result.chats.find(chat => String(chat.id) === String(result.peer.channelId));
  return entity ? { entity, group: publicGroup(entity, username) } : {};
}

export async function searchPublicGroups(client, Api, target) {
  if (target.username) {
    const { group } = await resolveGroup(client, Api, target.username);
    return group ? [group] : [];
  }
  const result = await client.invoke(new Api.contacts.Search({ q: target.query, limit: 25 }));
  const ids = new Set([...result.myResults, ...result.results].filter(peer => peer.className === 'PeerChannel').map(peer => String(peer.channelId)));
  return result.chats.filter(chat => ids.has(String(chat.id))).map(chat => publicGroup(chat)).filter(Boolean)
    .sort((a, b) => (b.participantsCount ?? -1) - (a.participantsCount ?? -1)).slice(0, 25);
}

export function joinTarget(input) {
  const { username, groupId, confirmed } = input ?? {};
  if (confirmed !== true || typeof username !== 'string' || !usernamePattern.test(username) || typeof groupId !== 'string' || !/^\d{1,20}$/.test(groupId)) {
    throw new AccountError(400, '请先搜索并确认一个公开群组');
  }
  return { username, groupId };
}

export async function joinPublicGroup(client, Api, { username, groupId }) {
  const { entity, group } = await resolveGroup(client, Api, username);
  if (!group || group.id !== groupId) throw new AccountError(409, '该链接已变更或不再指向这个公开群，请重新搜索');
  if (group.status === 'joined') return group;
  try {
    await client.invoke(new Api.channels.JoinChannel({ channel: new Api.InputChannel({ channelId: entity.id, accessHash: entity.accessHash }) }));
    return { ...group, status: 'joined' };
  } catch (error) {
    if (error.errorMessage === 'INVITE_REQUEST_SENT') return { ...group, status: 'requested' };
    if (error.errorMessage === 'USER_ALREADY_PARTICIPANT') return { ...group, status: 'joined' };
    throw error;
  }
}

const personaFields = { alias: ['内部备注名', 60], role: ['角色定位', 120], language: ['语言', 40], tone: ['语气', 80], guidelines: ['写作规则', 1200] };

export function accountPersona(input = {}, strict = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AccountError(400, '无效的人格配置');
  const persona = Object.fromEntries(Object.entries(personaFields).map(([key, [label, max]]) => {
    const value = input[key];
    if (strict && (value !== undefined && typeof value !== 'string' || typeof value === 'string' && value.trim().length > max)) throw new AccountError(400, `${label}最多 ${max} 字`);
    return [key, typeof value === 'string' ? value.trim().slice(0, max) : ''];
  }));
  if (typeof input.modelId === "string" && input.modelId) persona.modelId = input.modelId;
  return persona;
}

export const floodSeconds = error => Math.max(0, Number(error.seconds) || Number(error.errorMessage?.match(/^FLOOD_(?:PREMIUM_)?WAIT_(\d+)$/)?.[1]) || 0);
export const sessionInvalid = error => error.code === 401 || ['AUTH_KEY_UNREGISTERED', 'AUTH_KEY_INVALID', 'SESSION_REVOKED', 'SESSION_EXPIRED', 'USER_DEACTIVATED'].includes(error.errorMessage);

export function tgAccountError(error) {
  if (error instanceof AccountError) return error;
  const code = error.errorMessage;
  const seconds = floodSeconds(error);
  if (seconds > 0) return new AccountError(429, `Telegram 请求过于频繁，请在 ${Math.ceil(seconds)} 秒后重试`);
  if (sessionInvalid(error)) return new AccountError(409, 'Telegram 授权已失效，请重新登录');
  const messages = {
    API_ID_INVALID: 'Telegram API ID 或 Hash 无效，请检查服务端配置',
    API_ID_PUBLISHED_FLOOD: '这组 Telegram 应用凭据已被限制，请核对应用设置',
    PHONE_NUMBER_INVALID: 'Telegram 不接受该手机号，请核对国际区号与号码',
    PHONE_NUMBER_BANNED: '该手机号目前无法在 Telegram 登录',
    PHONE_CODE_INVALID: '验证码不正确', PHONE_CODE_EXPIRED: '验证码已过期，请重新发送',
    PASSWORD_HASH_INVALID: '两步验证密码不正确',
    USERNAME_INVALID: '无效的 Telegram 用户名', USERNAME_NOT_OCCUPIED: '未找到此 Telegram 用户名',
    CHANNEL_PRIVATE: '群组不可访问或已变为私有', CHANNELS_TOO_MUCH: '该账号已达到 Telegram 群组或频道数量上限',
    USER_BANNED_IN_CHANNEL: '此账号在该群受限', FROZEN_METHOD_INVALID: '当前 Telegram 账号受限，无法完成操作',
    CHAT_WRITE_FORBIDDEN: '这个会话不允许当前账号发言', CHAT_SEND_PLAIN_FORBIDDEN: '这个群不允许当前账号发送文字',
    USER_IS_BLOCKED: '此会话目前无法发送消息', USER_PRIVACY_RESTRICTED: '对方的隐私设置不允许此账号发送私信',
    YOU_BLOCKED_USER: '你已屏蔽该用户，请在 Telegram 中核对', REPLY_MESSAGE_ID_INVALID: '引用的消息已不可用，请重新选择'
  };
  return new AccountError(messages[code] ? 400 : 502, messages[code] || 'Telegram 操作未完成，请检查网络或稍后重试');
}

const recipientSendErrors = new Map([
  ['PEER_ID_INVALID', 'Telegram 无法识别此收件人，请重新加载来源会话'],
  ['INPUT_USER_DEACTIVATED', '此收件人的 Telegram 账号已注销'],
  ['MSG_ID_INVALID', '用于定位收件人的群消息已不可用，请重新加载来源群消息'],
  ['USER_IS_BLOCKED', '此会话目前无法发送消息'],
  ['YOU_BLOCKED_USER', '你已屏蔽该用户，请在 Telegram 中核对'],
  ['USER_PRIVACY_RESTRICTED', '对方的隐私设置不允许此账号发送私信'],
  ['CHAT_WRITE_FORBIDDEN', '这个会话不允许当前账号发言'],
  ['PRIVACY_PREMIUM_REQUIRED', '此收件人仅接收 Telegram Premium 用户的私信'],
  ['ALLOW_PAYMENT_REQUIRED', '此收件人只接受付费消息，本次没有支付或发送'],
]);

export function telegramSendError(error) {
  if (error instanceof AccountError) return error;
  const code = error?.errorMessage;
  const rpcCode = Number.isInteger(error?.code) && typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(code) ? code : undefined;
  const accountError = tgAccountError(error ?? {});
  const typed = (status, message, scope) => Object.assign(new AccountError(status, message), { scope, rpcCode });
  if (accountError.status === 429 || rpcCode === 'PEER_FLOOD') {
    return typed(429, accountError.status === 429 ? accountError.message : 'Telegram 限制了此账号的发送，本次已停止', 'account');
  }
  if (rpcCode === 'FROZEN_METHOD_INVALID') return typed(403, '当前 Telegram 账号受限，无法发送消息', 'account');
  if (accountError.status === 409) return typed(409, accountError.message, 'account');
  const recipientReason = recipientSendErrors.get(rpcCode) || (/^ALLOW_PAYMENT_REQUIRED_\d+$/.test(rpcCode || '') ? recipientSendErrors.get('ALLOW_PAYMENT_REQUIRED') : '');
  if (recipientReason) return typed(403, recipientReason, 'recipient');
  return typed(accountError.status, accountError.message, 'unknown');
}

export const ACCOUNT_MODULES = Object.freeze({
  dm: '批量私发',
  invite: '批量拉人',
  broadcast: '群发消息',
  engagement: 'AI 炒群',
});

export const ACCOUNT_ISSUE_SCOPES = Object.freeze({
  ...ACCOUNT_MODULES,
  global: '全局/授权',
});

export function normalizeAccountModules(input = [], strict = false) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    if (strict) throw new AccountError(400, '无效的账号板块列表');
    return [];
  }
  const seen = new Set();
  for (const item of input) {
    const key = typeof item === 'string' ? item.trim() : '';
    if (!key) continue;
    if (!Object.hasOwn(ACCOUNT_MODULES, key)) {
      if (strict) throw new AccountError(400, `未知的账号板块：${key}`);
      continue;
    }
    seen.add(key);
  }
  return Object.keys(ACCOUNT_MODULES).filter(key => seen.has(key));
}

export function normalizeAccountIssues(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out = {};
  for (const [scope, entry] of Object.entries(input)) {
    if (!Object.hasOwn(ACCOUNT_ISSUE_SCOPES, scope) || !entry || typeof entry !== 'object') continue;
    const code = String(entry.code || 'ACCOUNT_ISSUE').trim().slice(0, 80) || 'ACCOUNT_ISSUE';
    const message = String(entry.message || code).trim().slice(0, 240) || code;
    const at = typeof entry.at === 'string' && entry.at ? entry.at : new Date().toISOString();
    out[scope] = { code, message, at };
  }
  return out;
}
