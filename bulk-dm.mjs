import { AccountError, floodSeconds, sessionInvalid } from './personal-accounts.mjs';

const usernamePattern = /^[a-zA-Z][a-zA-Z0-9_]{2,31}$/;
const publicLinkPattern = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/([a-zA-Z][a-zA-Z0-9_]{2,31})\/?$/i;
const phoneLinkPattern = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/\+(\d{7,16})\/?$/i;

export function normalizePhoneDigits(raw) {
  const trimmed = String(raw ?? '').trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 16) return null;
  return hasPlus ? `+${digits}` : digits;
}

export function parseDmTargets(text, limit = 5000) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const seen = new Set();
  const targets = [];
  for (const raw of lines) {
    const clean = raw.replace(/\s+/g, '');
    let item = null;
    const phoneLink = phoneLinkPattern.exec(clean);
    if (phoneLink) {
      item = { raw, kind: 'phone', value: `+${phoneLink[1]}` };
    } else if (clean.startsWith('@') && usernamePattern.test(clean.slice(1))) {
      item = { raw, kind: 'username', value: clean.slice(1) };
    } else if (usernamePattern.test(clean)) {
      item = { raw, kind: 'username', value: clean };
    } else {
      const pubMatch = publicLinkPattern.exec(clean);
      if (pubMatch) {
        item = { raw, kind: 'username', value: pubMatch[1] };
      } else {
        const phone = normalizePhoneDigits(raw);
        if (phone && /^[\d+\-()\s.]+$/.test(raw)) {
          item = { raw, kind: 'phone', value: phone };
        }
      }
    }
    if (!item) continue;
    const key = `${item.kind}:${item.value.replace(/^\+/, '').toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(item);
    if (targets.length >= limit) break;
  }
  return targets;
}

export function normalizeDmConfig(input = {}) {
  const num = (val, def, min = 0, max = 100000) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : def;
  };
  const minDelaySec = num(input.minDelaySec, 10, 0, 300);
  const maxDelaySec = Math.max(minDelaySec, num(input.maxDelaySec, 15, 0, 300));
  const perUserMinDelaySec = num(input.perUserMinDelaySec, 1, 0, 300);
  const perUserMaxDelaySec = Math.max(perUserMinDelaySec, num(input.perUserMaxDelaySec, 3, 0, 300));
  const listSendMode = ['random', 'sequential', 'all'].includes(input.listSendMode) ? input.listSendMode : 'random';
  const delayMode = ['default', 'random', 'fixed'].includes(input.delayMode) ? input.delayMode : 'default';
  return {
    receiveCount: num(input.receiveCount, 1, 1, 20),
    disableOnLimit: input.disableOnLimit !== false,
    silent: Boolean(input.silent),
    background: Boolean(input.background),
    threads: num(input.threads, 0, 0, 20),
    minDelaySec,
    maxDelaySec,
    delayMode,
    singleLineSend: Boolean(input.singleLineSend),
    perAccountLimit: num(input.perAccountLimit, 3, 0, 10000),
    showPhone: Boolean(input.showPhone),
    delayMinutes: num(input.delayMinutes, 0, 0, 1440),
    linkPreview: input.linkPreview !== false,
    contactsMode: Boolean(input.contactsMode),
    onlyContacts: Boolean(input.onlyContacts),
    mutual: Boolean(input.mutual),
    dropAuthor: Boolean(input.dropAuthor),
    voiceFirst: Boolean(input.voiceFirst),
    hidePhone: Boolean(input.hidePhone),
    perUserMinDelaySec,
    perUserMaxDelaySec,
    listSendMode,
    postBotFormat: input.postBotFormat === 'card' ? 'card' : 'photo-link',
    deleteAfterSend: Boolean(input.deleteAfterSend),
    deleteDelaySec: num(input.deleteDelaySec, 0, 0, 3600),
    pinMessage: Boolean(input.pinMessage),
  };
}

export function classifyDmError(error) {
  const code = String(error?.errorMessage || error?.code || error?.message || 'UNKNOWN_ERROR').trim();
  const seconds = floodSeconds(error || {});
  const isAccountLimit =
    seconds > 0 ||
    sessionInvalid(error || {}) ||
    ['PEER_FLOOD', 'FROZEN_METHOD_INVALID', 'USER_DEACTIVATED', 'USER_DEACTIVATED_BAN', 'AUTH_KEY_DUPLICATED', 'AUTH_KEY_PERM_EMPTY', 'USER_RESTRICTED', 'PHONE_NUMBER_BANNED'].includes(code);
  return { code, seconds, isAccountLimit };
}

export async function resolveDmTarget(client, Api, utils, target, config = {}) {
  if (target.kind === 'username') {
    const resolved = await client.invoke(new Api.contacts.ResolveUsername({ username: target.value }));
    const entity = resolved?.users?.[0];
    if (!entity) throw Object.assign(new Error('USER_INVALID'), { errorMessage: 'USER_INVALID' });
    if (config.onlyContacts && !entity.contact) {
      throw Object.assign(new Error('NOT_IN_CONTACTS'), { errorMessage: 'NOT_IN_CONTACTS' });
    }
    return { inputUser: utils.getInputUser(entity), user: entity };
  }

  const phoneDigits = target.value.replace(/^\+/, '');
  if (config.onlyContacts) {
    const res = await client.invoke(new Api.contacts.GetContacts({ hash: 0n }));
    const users = Array.isArray(res?.users) ? res.users : [];
    const matched = users.find(u => String(u.phone || '').replace(/[^\d]/g, '') === phoneDigits);
    if (!matched) throw Object.assign(new Error('NOT_IN_CONTACTS'), { errorMessage: 'NOT_IN_CONTACTS' });
    return { inputUser: utils.getInputUser(matched), user: matched };
  }

  if (config.contactsMode) {
    const clientId = BigInt(Math.floor(Math.random() * 1_000_000_000) + 1);
    const imported = await client.invoke(
      new Api.contacts.ImportContacts({
        contacts: [
          new Api.InputPhoneContact({
            clientId,
            phone: target.value.startsWith('+') ? target.value : `+${phoneDigits}`,
            firstName: 'Contact',
            lastName: '',
          }),
        ],
      })
    );
    const user = imported?.users?.[0];
    if (!user) throw Object.assign(new Error('PHONE_NOT_OCCUPIED'), { errorMessage: 'PHONE_NOT_OCCUPIED' });
    return { inputUser: utils.getInputUser(user), user };
  }

  const resolved = await client.invoke(new Api.contacts.ResolvePhone({ phone: phoneDigits }));
  const user = resolved?.users?.[0];
  if (!user) throw Object.assign(new Error('PHONE_NOT_OCCUPIED'), { errorMessage: 'PHONE_NOT_OCCUPIED' });
  return { inputUser: utils.getInputUser(user), user };
}

function extractSentMessageId(result) {
  if (!result) return null;
  if (typeof result.id === 'number') return result.id;
  if (Array.isArray(result.updates)) {
    for (const u of result.updates) {
      if (typeof u.id === 'number') return u.id;
      if (typeof u.message?.id === 'number') return u.message.id;
    }
  }
  return null;
}

function parseTextLinks(rawText, Api) {
  const source = String(rawText || '');
  const entities = [];
  let message = '';
  let lastIndex = 0;
  const linkPattern = /\[([^\]\n]+)\]\(((?:https?:\/\/|tg:\/\/)[^\s)]+)\)/g;
  for (const match of source.matchAll(linkPattern)) {
    const [full, label, url] = match;
    message += source.slice(lastIndex, match.index);
    const offset = message.length;
    message += label;
    if (typeof Api?.MessageEntityTextUrl === 'function') {
      entities.push(new Api.MessageEntityTextUrl({ offset, length: label.length, url }));
    }
    lastIndex = match.index + full.length;
  }
  message += source.slice(lastIndex);
  return { message, entities };
}

async function queryInlineBot(client, Api, utils, inputUser, text) {
  const match = /^@([A-Za-z][A-Za-z0-9_]{2,31})\s+(.+)$/s.exec(String(text || '').trim());
  if (!match) return null;
  const [, botUsername, query] = match;
  if (typeof client.inlineQuery === 'function') {
    let results;
    try {
      results = await client.inlineQuery(botUsername, query.trim(), inputUser);
    } catch (err) {
      if (/USERNAME_NOT_OCCUPIED|USERNAME_INVALID|BOT_INVALID/i.test(err?.errorMessage || err?.message || '')) {
        return null;
      }
      throw err;
    }
    if (!results?.length) {
      throw Object.assign(new Error(`行内机器人 @${botUsername} 未返回可发送结果`), {
        errorMessage: 'INLINE_BOT_EMPTY',
      });
    }
    const first = results[0];
    return {
      type: first.type, photo: first.photo, content: first.document, message: first.message,
      send: config => first.click(inputUser, undefined, config.silent),
    };
  }
  if (typeof Api?.contacts?.ResolveUsername !== 'function' || typeof Api?.messages?.GetInlineBotResults !== 'function') {
    return null;
  }
  let botUser;
  try {
    const resolved = await client.invoke(new Api.contacts.ResolveUsername({ username: botUsername }));
    botUser = resolved?.users?.[0];
  } catch {
    return null;
  }
  if (!botUser?.bot) return null;

  const botInput = utils.getInputUser(botUser);
  const peerInput = inputUser instanceof Api.InputUser && Api.InputPeerUser
    ? new Api.InputPeerUser({ userId: inputUser.userId, accessHash: inputUser.accessHash })
    : inputUser;
  const inlineResults = await client.invoke(
    new Api.messages.GetInlineBotResults({
      bot: botInput,
      peer: peerInput,
      query: query.trim(),
      offset: '',
    })
  );
  const first = inlineResults?.results?.[0];
  if (!first) {
    throw Object.assign(new Error(`行内机器人 @${botUsername} 未返回可发送结果`), {
      errorMessage: 'INLINE_BOT_EMPTY',
    });
  }
  return {
    type: first.type, photo: first.photo, content: first.content, message: first.sendMessage,
    send: config => client.invoke(new Api.messages.SendInlineBotResult({
      peer: peerInput,
      queryId: inlineResults.queryId,
      id: first.id,
      silent: config.silent,
      background: config.background,
    })),
  };
}

function findPostBotUrl(Api, markup) {
  for (const row of markup?.rows || []) {
    for (const button of row.buttons || []) {
      if (!(button.type instanceof Api.InlineButtonTypeUrl)) continue;
      const url = button.type.url.trim();
      if (!/^(?:https?|tg):\/\/[^\s\u0000-\u001f\u007f]+$/iu.test(url) || url.length > 4096) continue;
      const label = button.text.replaceAll(url, '').replace(/\s+/gu, ' ').trim();
      return { url, label: label || '点击联系我' };
    }
  }
  return null;
}

function sendPostBotPhoto(client, Api, utils, peer, card, config) {
  const link = findPostBotUrl(Api, card.message?.replyMarkup);
  if (!link) throw new Error('PostBot 卡片没有可转换为图片说明的网址按钮');
  let media;
  if (card.photo instanceof Api.Photo) {
    media = new Api.InputMediaPhoto({ id: utils.getInputPhoto(card.photo) });
  } else if (card.type === 'photo' && card.content?.mimeType?.startsWith('image/') && /^https?:\/\/\S+$/i.test(card.content.url || '')) {
    media = new Api.InputMediaPhotoExternal({ url: card.content.url });
  } else {
    throw new Error('PostBot 卡片没有可发送的原图');
  }

  const original = card.message?.message || '';
  const caption = original.replaceAll(link.url, '');
  const prefix = caption.trim() ? caption + '\n\n' : '';
  const entities = caption === original && prefix ? [...(card.message.entities || [])] : [];
  const hasLink = entities.some(entity => entity instanceof Api.MessageEntityTextUrl && entity.url === link.url);
  const message = hasLink ? caption : prefix + link.label;
  if (!hasLink) {
    entities.push(new Api.MessageEntityTextUrl({ offset: prefix.length, length: link.label.length, url: link.url }));
  }
  return client.invoke(new Api.messages.SendMedia({
    peer, media, message, entities,
    silent: config.silent, background: config.background,
  }));
}

function sendTextMessage(client, Api, peer, message, entities, config) {
  const randomId = BigInt(Date.now()) * 10000n + BigInt(Math.floor(Math.random() * 10000));
  return client.invoke(new Api.messages.SendMessage({
    peer, message, randomId,
    ...(entities.length ? { entities } : {}),
    noWebpage: !config.linkPreview,
    silent: config.silent,
    background: config.background,
  }));
}

function splitInlineBotLines(text) {
  const source = String(text || '');
  const inlineLines = [];
  const pattern = /@([A-Za-z][A-Za-z0-9_]*bot)\s+([^\s]+)/gi;
  const normalText = source
    .replace(pattern, (_full, bot, code) => {
      inlineLines.push(`@${bot} ${code}`);
      return ' ';
    })
    .split(/\r?\n/)
    .map(line => line.replace(/\s{2,}/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return { normalText, inlineLines };
}

async function sendSingleChunk(client, Api, utils, inputUser, text, attachment, config, postBotFormat) {
  const { normalText, inlineLines } = splitInlineBotLines(text);
  const { message, entities } = parseTextLinks(normalText, Api);
  let lastRes = null;

  if (attachment && attachment.dataBase64 && typeof client.sendFile === 'function') {
    const buffer = Buffer.from(attachment.dataBase64, 'base64');
    const file = Object.assign(buffer, { name: attachment.name || 'file.bin' });
    lastRes = await client.sendFile(inputUser, {
      file,
      caption: message,
      ...(entities.length ? { formattingEntities: entities } : {}),
      silent: config.silent,
      voiceNote: Boolean(config.voiceFirst && attachment.mimeType?.startsWith('audio/')),
    });
  } else if (message || !inlineLines.length) {
    lastRes = await sendTextMessage(client, Api, inputUser, message, entities, config);
  }

  for (const inlineLine of inlineLines) {
    const card = await queryInlineBot(client, Api, utils, inputUser, inlineLine);
    if (card) {
      lastRes = postBotFormat === 'photo-link'
        ? await sendPostBotPhoto(client, Api, utils, inputUser, card, config)
        : await card.send(config);
    } else {
      if (postBotFormat) {
        throw Object.assign(new Error('无法获取 PostBot 卡片'), { errorMessage: 'POSTBOT_UNAVAILABLE' });
      }
      const { message: fallbackMsg, entities: fallbackEnt } = parseTextLinks(inlineLine, Api);
      lastRes = await sendTextMessage(client, Api, inputUser, fallbackMsg, fallbackEnt, config);
    }
  }
  return lastRes;
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const randomDelayMs = (minSec, maxSec, mode = 'default') => {
  if (mode === 'fixed') return minSec * 1000;
  const lo = Math.min(minSec, maxSec);
  const hi = Math.max(minSec, maxSec);
  const sec = lo === hi ? lo : lo + Math.random() * (hi - lo);
  return Math.round(sec * 1000);
};
const nowTime = () => new Date().toTimeString().slice(0, 8);

export function createBulkDmRunner({ getClient, accountLabel = a => a.phone || a.id, sleepFn = defaultSleep, recordRun, onAccountIssue }) {
  let activeJob = null;
  let cancelRequested = false;

  const emptyState = () => ({
    postBotPhotoLink: true,
    postBotFormats: ['card', 'photo-link'],
    running: false,
    startedAt: null,
    finishedAt: null,
    totalUsers: 0,
    totalMessages: 0,
    success: 0,
    failed: 0,
    pendingUsers: [],
    failedItems: [],
    results: [],
    logs: [],
    accountStats: {},
  });

  function appendLog(job, message, level = 'info') {
    job.logs.push({ time: nowTime(), level, message });
    if (job.logs.length > 400) job.logs.splice(0, job.logs.length - 400);
    job.history?.changed();
  }

  function snapshot() {
    if (!activeJob) return emptyState();
    return {
      postBotPhotoLink: true,
      postBotFormats: ['card', 'photo-link'],
      running: activeJob.running,
      startedAt: activeJob.startedAt,
      finishedAt: activeJob.finishedAt,
      totalUsers: activeJob.totalUsers,
      totalMessages: activeJob.totalMessages,
      success: activeJob.success,
      failed: activeJob.failed,
      pendingUsers: [...activeJob.pendingUsers],
      failedItems: [...activeJob.failedItems],
      results: [...activeJob.results],
      logs: { ...activeJob.logs } && [...activeJob.logs],
      accountStats: structuredClone(activeJob.accountStats),
    };
  }

  function stop() {
    if (!activeJob?.running) return false;
    cancelRequested = true;
    appendLog(activeJob, '收到停止指令，正在中止批量私发…', 'warn');
    return true;
  }

  async function start({ accounts, usersText, messages, config: rawConfig }) {
    if (activeJob?.running) throw new AccountError(409, '已有批量私发任务正在运行');
    const targets = parseDmTargets(usersText);
    if (!targets.length) throw new AccountError(400, '请输入至少 1 个要私发的用户手机号或 @用户名');

    const selectedMessages = (Array.isArray(messages) ? messages : []).filter(
      m => m && (String(m.text || '').trim() || m.attachment?.dataBase64)
    );
    if (!selectedMessages.length) throw new AccountError(400, '请在右侧消息列表中勾选至少 1 条要发送的消息');

    const readyAccounts = (accounts || []).filter(a => getClient(a.id));
    if (!readyAccounts.length) throw new AccountError(400, '请至少选择 1 个已登录的个人账号');

    const config = normalizeDmConfig(rawConfig);
    cancelRequested = false;

    const job = {
      running: true,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      totalUsers: targets.length,
      totalMessages: selectedMessages.length,
      success: 0,
      failed: 0,
      pendingUsers: targets.map(t => t.raw),
      failedItems: [],
      results: [],
      logs: [],
      accountStats: Object.fromEntries(
        (accounts || []).map(a => {
          const ok = Boolean(getClient(a.id));
          return [
            a.id,
            ok
              ? { sent: 0, failed: 0, disabled: false, hasIssue: false, statusText: '就绪', lastLog: '就绪' }
              : { sent: 0, failed: 0, disabled: true, hasIssue: true, statusText: '不可用(未连接)', lastLog: '账号未连接或授权失效，无法参与私发' },
          ];
        })
      ),
    };
    const previousJob = activeJob;
    activeJob = job;
    const pendingSet = new Set(targets.map(t => t.raw));
    const syncPending = () => {
      job.pendingUsers = targets.map(t => t.raw).filter(raw => pendingSet.has(raw));
    };

    appendLog(
      job,
      `批量私发开始：目标用户 ${targets.length} 个，消息 ${selectedMessages.length} 条，参与账号 ${readyAccounts.length} 个`,
      'info'
    );

    let telegram;
    try {
      telegram = await import('teleproto');
      job.history = await recordRun?.({
        read: snapshot, accounts: readyAccounts.map(accountLabel), config,
        messages: selectedMessages.map(message => ({ text: message.text, attachment: message.attachment?.name })),
      });
    } catch (error) {
      activeJob = previousJob;
      throw error;
    }
    const { Api, utils } = telegram;

    void (async () => {
      let failure;
      try {
        if (config.delayMinutes > 0) {
          appendLog(job, `延时启动：等待 ${config.delayMinutes} 分钟后开始发送…`, 'info');
          const totalMs = config.delayMinutes * 60 * 1000;
          const stepMs = 1000;
          for (let waited = 0; waited < totalMs && !cancelRequested; waited += stepMs) {
            await sleepFn(Math.min(stepMs, totalMs - waited));
          }
        }

        const queue = [...targets];
        let nextMsgIdx = 0;
        let roundRobinAccountIdx = 0;

        const pickMessagesForUser = () => {
          if (config.listSendMode === 'all') {
            return selectedMessages;
          }
          const picked = [];
          for (let i = 0; i < config.receiveCount; i++) {
            if (config.listSendMode === 'random') {
              picked.push(selectedMessages[Math.floor(Math.random() * selectedMessages.length)]);
            } else {
              picked.push(selectedMessages[nextMsgIdx % selectedMessages.length]);
              nextMsgIdx++;
            }
          }
          return picked;
        };

        const pickNextAccount = () => {
          for (let i = 0; i < readyAccounts.length; i++) {
            const idx = (roundRobinAccountIdx + i) % readyAccounts.length;
            const acc = readyAccounts[idx];
            const stat = job.accountStats[acc.id];
            if (stat.disabled) continue;
            if (config.perAccountLimit > 0 && stat.sent >= config.perAccountLimit) {
              stat.disabled = true;
              stat.statusText = '达到上限';
              stat.lastLog = `已达单账号上限(${config.perAccountLimit})`;
              continue;
            }
            if (!getClient(acc.id)) {
              stat.disabled = true;
              stat.hasIssue = true;
              stat.statusText = '已离线';
              stat.lastLog = '账号已离线';
              onAccountIssue?.(acc.id, { module: 'dm', code: 'OFFLINE', message: '私发过程中账号离线' });
              continue;
            }
            roundRobinAccountIdx = (idx + 1) % readyAccounts.length;
            return acc;
          }
          return null;
        };

        const processTarget = async (target, account) => {
          const client = getClient(account.id);
          const stat = job.accountStats[account.id];
          const label = accountLabel(account);
          const msgsToSend = pickMessagesForUser();
          const executedSummary = msgsToSend
            .map(m => String(m.text || '').trim() || (m.attachment?.name ? `[附件] ${m.attachment.name}` : ''))
            .filter(Boolean)
            .join(' / ');

          try {
            const { inputUser, user } = await resolveDmTarget(client, Api, utils, target, config);
            const resolvedLabel = user?.username ? `@${user.username}` : user?.phone ? `+${user.phone}` : String(user?.id || target.raw);

            for (let mIdx = 0; mIdx < msgsToSend.length; mIdx++) {
              if (cancelRequested) break;
              const msgItem = msgsToSend[mIdx];
              const postBotFormat = !msgItem.attachment?.dataBase64 && /^@postbot[ \t]+\S+$/i.test(String(msgItem.text || '').trim())
                ? config.postBotFormat
                : null;
              const chunks = config.singleLineSend
                ? String(msgItem.text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
                : [String(msgItem.text || '')];
              if (!chunks.length && msgItem.attachment?.dataBase64) chunks.push('');

              for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
                if (cancelRequested) break;
                const result = await sendSingleChunk(
                  client,
                  Api,
                  utils,
                  inputUser,
                  chunks[cIdx],
                  cIdx === 0 ? msgItem.attachment : null,
                  config,
                  postBotFormat
                );
                if (postBotFormat === 'photo-link') {
                  appendLog(job, `[${label}] 已将 PostBot 图片和文字链接作为一条消息发给 ${resolvedLabel}`);
                } else if (postBotFormat === 'card') {
                  appendLog(job, `[${label}] 已向 ${resolvedLabel} 发送 PostBot 原样卡片`);
                }
                const msgId = extractSentMessageId(result);
                if (config.pinMessage && msgId) {
                  await client.invoke(new Api.messages.UpdatePinnedMessage({ peer: inputUser, id: msgId, silent: true })).catch(() => {});
                }
                if (config.deleteAfterSend && msgId) {
                  const delDelay = config.deleteDelaySec * 1000;
                  if (delDelay > 0) await sleepFn(delDelay);
                  await client.invoke(new Api.messages.DeleteMessages({ id: [msgId], revoke: true })).catch(() => {});
                }
                if (cIdx < chunks.length - 1) {
                  await sleepFn(randomDelayMs(config.perUserMinDelaySec, config.perUserMaxDelaySec));
                }
              }

              if (mIdx < msgsToSend.length - 1) {
                await sleepFn(randomDelayMs(config.perUserMinDelaySec, config.perUserMaxDelaySec));
              }
            }

            stat.sent += 1;
            stat.lastLog = `成功发送给 ${resolvedLabel}`;
            job.success += 1;
            pendingSet.delete(target.raw);
            syncPending();
            job.results.push({
              index: job.results.length + 1,
              user: target.raw,
              resolvedUser: resolvedLabel,
              account: label,
              content: executedSummary,
              status: 'success',
              error: '',
              time: new Date().toISOString(),
            });
            appendLog(job, `[${label}] 搜索 ${target.raw} (${resolvedLabel}) -> 发送成功（${executedSummary || '—'}）`, 'ok');
          } catch (error) {
            const info = classifyDmError(error);
            stat.failed += 1;
            stat.lastLog = info.code;
            if (info.isAccountLimit) {
              stat.hasIssue = true;
              const issueText = info.seconds ? `限流(${info.seconds}s)` : info.code;
              onAccountIssue?.(account.id, { module: 'dm', code: info.code, message: issueText });
            }
            if (info.isAccountLimit && config.disableOnLimit) {
              stat.disabled = true;
              stat.statusText = info.seconds ? `限流(${info.seconds}s)` : info.code;
              appendLog(job, `[${label}] 触发账号限制 ${info.code}，已自动停用该账号`, 'error');
              if (!target._retried && readyAccounts.some(a => !job.accountStats[a.id]?.disabled)) {
                target._retried = true;
                queue.push(target);
                syncPending();
                appendLog(job, `[${label}] ${target.raw} 因账号受限未发出，已保留到未处理队列等待其他账号重发`, 'warn');
                return;
              }
            }
            if (!info.isAccountLimit) {
              pendingSet.delete(target.raw);
              syncPending();
            }
            job.failed += 1;
            job.failedItems.push({ user: target.raw, error: info.code });
            job.results.push({
              index: job.results.length + 1,
              user: target.raw,
              resolvedUser: '',
              account: label,
              content: executedSummary,
              status: 'failed',
              error: info.code,
              time: new Date().toISOString(),
            });
            appendLog(job, `[${label}] 私发 ${target.raw} 失败：${info.code}（${executedSummary || '—'}）`, 'error');
          }
        };

        const workerCount = Math.max(1, Math.min(config.threads || 1, readyAccounts.length));
        if (workerCount === 1) {
          while (queue.length && !cancelRequested) {
            const target = queue.shift();
            const account = pickNextAccount();
            if (!account) {
              queue.unshift(target);
              appendLog(job, '没有可用的健康账号，任务提前结束', 'warn');
              break;
            }
            await processTarget(target, account);
            if (queue.length && !cancelRequested) {
              const waitMs = randomDelayMs(config.minDelaySec, config.maxDelaySec, config.delayMode);
              if (waitMs > 0) await sleepFn(waitMs);
            }
          }
        } else {
          // Multi-thread mode: each worker claims an available account & target
          const workers = Array.from({ length: workerCount }, async (_, workerIdx) => {
            const account = readyAccounts[workerIdx];
            const stat = job.accountStats[account.id];
            while (!cancelRequested) {
              if (stat.disabled) break;
              if (config.perAccountLimit > 0 && stat.sent >= config.perAccountLimit) {
                stat.disabled = true;
                stat.statusText = '达到上限';
                break;
              }
              const target = queue.shift();
              if (!target) break;
              await processTarget(target, account);
              if (queue.length && !cancelRequested && !stat.disabled) {
                const waitMs = randomDelayMs(config.minDelaySec, config.maxDelaySec, config.delayMode);
                if (waitMs > 0) await sleepFn(waitMs);
              }
            }
          });
          const settled = await Promise.allSettled(workers);
          const rejected = settled.find(result => result.status === 'rejected');
          if (rejected) throw rejected.reason;
        }

        syncPending();
        appendLog(job, cancelRequested ? '批量私发已停止' : '批量私发工作完成', 'info');
      } catch (error) {
        failure = classifyDmError(error).code;
        appendLog(job, '任务中断：' + failure, 'error');
      } finally {
        job.running = false;
        job.finishedAt = new Date().toISOString();
        await job.history?.finish(cancelRequested, failure);
      }
    })();

    return snapshot();
  }

  return { start, stop, state: snapshot };
}
