import { AccountError, floodSeconds, sessionInvalid } from './personal-accounts.mjs';

const usernamePattern = /^[a-zA-Z][a-zA-Z0-9_]{2,31}$/;
const inviteHashPattern = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)([a-zA-Z0-9_-]{8,64})\/?$/i;
const publicLinkPattern = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/([a-zA-Z][a-zA-Z0-9_]{2,31})\/?$/i;
const phoneLinkPattern = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/\+(\d{7,16})\/?$/i;

export function parseInviteUsers(text, limit = 20000) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const seen = new Set();
  const users = [];
  for (const raw of lines) {
    const clean = raw.replace(/\s+/g, '');
    let item = null;
    const phoneLink = phoneLinkPattern.exec(clean);
    if (phoneLink) {
      item = { raw, kind: 'phone', value: `+${phoneLink[1]}` };
    } else if (/^\d{1,20}$/.test(clean)) {
      item = { raw, kind: 'id', value: clean };
    } else if (/^[\d+\-()\s.]+$/.test(raw)) {
      const digits = raw.replace(/[^\d]/g, '');
      if (digits.length >= 7 && digits.length <= 16) {
        item = { raw, kind: 'phone', value: clean.startsWith('+') ? `+${digits}` : digits };
      }
    } else if (clean.startsWith('@') && usernamePattern.test(clean.slice(1))) {
      item = { raw, kind: 'username', value: clean.slice(1) };
    } else {
      const m = publicLinkPattern.exec(clean);
      if (m) item = { raw, kind: 'username', value: m[1] };
    }
    if (!item) continue;
    const key = `${item.kind}:${item.value.replace(/^\+/, '').toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    users.push(item);
    if (users.length >= limit) break;
  }
  return users;
}

export function parseInviteGroups(text, limit = 500) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const seen = new Set();
  const groups = [];
  for (const raw of lines) {
    let item = null;
    const inviteMatch = inviteHashPattern.exec(raw);
    if (inviteMatch) {
      item = { raw, kind: 'invite', value: inviteMatch[1] };
    } else {
      const pubMatch = publicLinkPattern.exec(raw);
      if (pubMatch) {
        item = { raw, kind: 'username', value: pubMatch[1] };
      } else if (raw.startsWith('@') && usernamePattern.test(raw.slice(1))) {
        item = { raw, kind: 'username', value: raw.slice(1) };
      } else if (/^-?\d{1,20}$/.test(raw)) {
        item = { raw, kind: 'id', value: raw };
      }
    }
    if (!item) continue;
    const key = `${item.kind}:${item.value.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    groups.push(item);
    if (groups.length >= limit) break;
  }
  return groups;
}

export function normalizeInviteConfig(input = {}) {
  const num = (val, def, min = 0, max = 100000) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : def;
  };
  const minDelaySec = num(input.minDelaySec, 1, 0, 300);
  const maxDelaySec = Math.max(minDelaySec, num(input.maxDelaySec, 5, 0, 300));
  return {
    minDelaySec,
    maxDelaySec,
    disableOnLimit: input.disableOnLimit !== false,
    stopOnAddFailed: input.stopOnAddFailed !== false,
    stopOnInviteExpired: input.stopOnInviteExpired !== false,
    stopOnChatRestricted: input.stopOnChatRestricted !== false,
    perAccountLimit: num(input.perAccountLimit, 4, 0, 10000),
    perGroupUserLimit: num(input.perGroupUserLimit, 0, 0, 10000),
    perAccountGroupLimit: num(input.perAccountGroupLimit, 1, 0, 10000),
    perGroupTotalLimit: num(input.perGroupTotalLimit, 0, 0, 100000),
    perAccountJoinLimit: num(input.perAccountJoinLimit, 0, 0, 1000),
    leaveAfterDone: Boolean(input.leaveAfterDone),
    contactsMode: Boolean(input.contactsMode),
  };
}

export function classifyInviteError(error) {
  const code = String(error?.errorMessage || error?.code || error?.message || 'UNKNOWN_ERROR').trim();
  const seconds = floodSeconds(error || {});
  const isAccountLimit =
    seconds > 0 ||
    sessionInvalid(error || {}) ||
    ['PEER_FLOOD', 'FROZEN_METHOD_INVALID', 'USER_DEACTIVATED', 'USER_DEACTIVATED_BAN', 'CHANNELS_TOO_MUCH', 'AUTH_KEY_DUPLICATED', 'AUTH_KEY_PERM_EMPTY', 'USER_RESTRICTED', 'PHONE_NUMBER_BANNED'].includes(code);
  const isGroupStop =
    ['CHAT_MEMBER_ADD_FAILED', 'INVITE_HASH_EXPIRED', 'INVITE_HASH_INVALID', 'CHAT_RESTRICTED', 'CHANNEL_PRIVATE', 'CHAT_ADMIN_REQUIRED', 'CHAT_WRITE_FORBIDDEN'].includes(code);
  return { code, seconds, isAccountLimit, isGroupStop };
}

async function resolveGroupEntity(client, Api, utils, group) {
  if (group.kind === 'invite') {
    const checked = await client.invoke(new Api.messages.CheckChatInvite({ hash: group.value }));
    if (checked.className === 'ChatInviteAlready') {
      return { entity: checked.chat, joinedNow: false };
    }
    let updates = null;
    let joinedNow = false;
    try {
      updates = await client.invoke(new Api.messages.ImportChatInvite({ hash: group.value }));
      joinedNow = true;
    } catch (error) {
      if (error?.errorMessage !== 'USER_ALREADY_PARTICIPANT') throw error;
    }
    let entity = updates?.chats?.[0];
    if (!entity) {
      const recheck = await client.invoke(new Api.messages.CheckChatInvite({ hash: group.value }));
      entity = recheck?.chat;
    }
    if (!entity) throw new AccountError(400, 'CHAT_INVALID');
    return { entity, joinedNow };
  }
  if (group.kind === 'username') {
    const resolved = await client.invoke(new Api.contacts.ResolveUsername({ username: group.value }));
    const entity = resolved?.chats?.[0];
    if (!entity) throw new AccountError(404, 'USERNAME_NOT_OCCUPIED');
    if (entity.className === 'Channel' && entity.left) {
      await client.invoke(new Api.channels.JoinChannel({ channel: utils.getInputChannel(entity) }));
      return { entity, joinedNow: true };
    }
    return { entity, joinedNow: false };
  }
  const entity = await client.getEntity(BigInt(group.value));
  return { entity, joinedNow: false };
}

async function resolvePhoneUser(client, Api, utils, rawPhone, contactsMode = false) {
  const phoneDigits = String(rawPhone).replace(/^\+/, '');
  if (contactsMode) {
    const clientId = BigInt(Math.floor(Math.random() * 1_000_000_000) + 1);
    const imported = await client.invoke(new Api.contacts.ImportContacts({
      contacts: [new Api.InputPhoneContact({
        clientId,
        phone: `+${phoneDigits}`,
        firstName: 'TG',
        lastName: '',
      })],
    }));
    const user = imported?.users?.[0];
    if (!user) throw Object.assign(new Error('PHONE_NOT_OCCUPIED'), { errorMessage: 'PHONE_NOT_OCCUPIED' });
    return utils.getInputUser(user);
  }
  const resolved = await client.invoke(new Api.contacts.ResolvePhone({ phone: phoneDigits }));
  const user = resolved?.users?.[0];
  if (!user) throw Object.assign(new Error('PHONE_NOT_OCCUPIED'), { errorMessage: 'PHONE_NOT_OCCUPIED' });
  return utils.getInputUser(user);
}

async function resolveTargetUser(client, Api, utils, user, options = {}) {
  if (user.kind === 'username') {
    const resolved = await client.invoke(new Api.contacts.ResolveUsername({ username: user.value }));
    const entity = resolved?.users?.[0];
    if (!entity) throw Object.assign(new Error('USER_INVALID'), { errorMessage: 'USER_INVALID' });
    return utils.getInputUser(entity);
  }
  if (user.kind === 'phone') {
    return resolvePhoneUser(client, Api, utils, user.value, options.contactsMode);
  }
  try {
    return await client.getInputEntity(BigInt(user.value));
  } catch {
    const list = await client.invoke(new Api.users.GetUsers({ id: [new Api.InputUser({ userId: BigInt(user.value), accessHash: 0n })] })).catch(() => null);
    const found = Array.isArray(list) ? list[0] : null;
    if (found && found.className === 'User') return utils.getInputUser(found);
    if (/^\d{7,16}$/.test(user.value)) {
      return resolvePhoneUser(client, Api, utils, user.value, options.contactsMode);
    }
    throw Object.assign(new Error('USER_INVALID'), { errorMessage: 'USER_INVALID' });
  }
}

export async function inviteSingleUser(client, Api, utils, group, user, options = {}) {
  const cached = options.cachedEntity;
  const { entity, joinedNow } = cached
    ? { entity: cached, joinedNow: false }
    : await resolveGroupEntity(client, Api, utils, group);
  const inputUser = await resolveTargetUser(client, Api, utils, user, options);
  if (options.contactsMode && user.kind !== 'phone') {
    await client.invoke(new Api.contacts.AddContact({
      id: inputUser,
      firstName: 'TG',
      lastName: '',
      phone: '',
      addPhonePrivacyException: false,
    })).catch(() => {});
  }
  if (entity.className === 'Channel') {
    await client.invoke(new Api.channels.InviteToChannel({
      channel: utils.getInputChannel(entity),
      users: [inputUser],
    }));
  } else if (entity.className === 'Chat') {
    await client.invoke(new Api.messages.AddChatUser({
      chatId: entity.id,
      userId: inputUser,
      fwdLimit: 0,
    }));
  } else {
    throw Object.assign(new Error('CHAT_INVALID'), { errorMessage: 'CHAT_INVALID' });
  }
  return { entity, joinedNow };
}

export async function leaveGroupEntity(client, Api, utils, entity) {
  if (!entity) return;
  if (entity.className === 'Channel') {
    await client.invoke(new Api.channels.LeaveChannel({ channel: utils.getInputChannel(entity) })).catch(() => {});
  } else if (entity.className === 'Chat') {
    await client.invoke(new Api.messages.DeleteChatUser({ chatId: entity.id, userId: new Api.InputUserSelf() })).catch(() => {});
  }
}

function shanghaiTimestamp() {
  const d = new Date(Date.now() + 8 * 3600_000);
  return d.toISOString().replace('T', ' ').slice(0, 23);
}

export function createBulkInviteRunner({ getClient, accountLabel, sleep = ms => new Promise(r => setTimeout(r, ms)), loadTeleproto, recordRun, onAccountIssue }) {
  let activeJob = null;
  let cancelRequested = false;

  function publicState() {
    if (!activeJob) {
      return {
        running: false,
        id: null,
        totalUsers: 0,
        totalGroups: 0,
        success: 0,
        failed: 0,
        pendingUsers: [],
        failedItems: [],
        results: [],
        logs: [],
        accountStats: {},
      };
    }
    const inFlight = activeJob.inFlight ? [...activeJob.inFlight.values()] : [];
    const remaining = activeJob.users.slice(activeJob.userIndex).map(u => u.raw);
    return {
      running: activeJob.running,
      id: activeJob.id,
      startedAt: activeJob.startedAt,
      finishedAt: activeJob.finishedAt || null,
      totalUsers: activeJob.users.length,
      totalGroups: activeJob.groups.length,
      success: activeJob.success,
      failed: activeJob.failed,
      pendingUsers: [...inFlight, ...remaining],
      failedItems: activeJob.failedItems.slice(-500),
      results: activeJob.results.slice(-500),
      logs: activeJob.logs.slice(-300),
      accountStats: activeJob.accountStats,
    };
  }

  function appendLog(job, message, level = 'info') {
    job.logs.push({ time: shanghaiTimestamp(), level, message });
    if (job.logs.length > 500) job.logs.shift();
    job.history?.changed();
  }

  function stop() {
    if (!activeJob || !activeJob.running) return false;
    cancelRequested = true;
    appendLog(activeJob, '收到停止指令，正在中止批量拉人…', 'warn');
    return true;
  }

  async function start({ accounts, usersText, groupsText, config: rawConfig }) {
    if (activeJob?.running) throw new AccountError(409, '已有批量拉人任务正在运行');
    const users = parseInviteUsers(usersText);
    const groups = parseInviteGroups(groupsText);
    if (!users.length) throw new AccountError(400, '请输入至少 1 个有效的目标用户 ID 或用户名');
    if (!groups.length) throw new AccountError(400, '请输入至少 1 个有效的群组链接或群 ID');
    if (!accounts.length) throw new AccountError(400, '请勾选至少 1 个已连接的执行账号');

    const config = normalizeInviteConfig(rawConfig);
    cancelRequested = false;
    const job = {
      id: String(Date.now()),
      running: true,
      startedAt: Date.now(),
      finishedAt: null,
      users,
      groups,
      userIndex: 0,
      inFlight: new Map(),
      success: 0,
      failed: 0,
      failedItems: [],
      results: [],
      logs: [],
      accountStats: Object.fromEntries(accounts.map(a => [a.id, { invited: 0, failed: 0, joined: 0, disabled: false, hasIssue: false, statusText: '正常' }])),
    };
    const previousJob = activeJob;
    activeJob = job;

    appendLog(job, `批量拉人并发启动：目标用户 ${users.length} 个，目标群 ${groups.length} 个，并发账号 ${accounts.length} 个`, 'info');

    let teleproto;
    try {
      teleproto = loadTeleproto ? await loadTeleproto() : await Promise.all([import('teleproto'), import('teleproto/utils')]).then(([tp, u]) => ({ Api: tp.Api, utils: u }));
      job.history = await recordRun?.({
        read: publicState, accounts: accounts.map(accountLabel), config, groups: groups.map(group => group.raw),
      });
    } catch (error) {
      activeJob = previousJob;
      throw error;
    }

    void (async () => {
      const accountState = accounts.map((a, idx) => ({
        account: a,
        label: accountLabel(a),
        invited: 0,
        joinedGroups: new Set(),
        groupEntities: new Map(),
        perGroup: new Map(),
        grpCursor: idx % groups.length,
        disabled: false,
      }));
      const groupState = groups.map(g => ({
        group: g,
        invited: 0,
        inFlight: 0,
        stopped: false,
        stopReason: '',
      }));

      function pickGroupForAccount(acc) {
        for (let gi = 0; gi < groupState.length; gi++) {
          const idx = (acc.grpCursor + gi) % groupState.length;
          const grp = groupState[idx];
          if (grp.stopped) continue;
          if (config.perGroupTotalLimit > 0 && grp.invited + grp.inFlight >= config.perGroupTotalLimit) continue;
          const accGrpCount = acc.perGroup.get(grp.group.raw) || 0;
          if (config.perAccountGroupLimit > 0 && accGrpCount >= config.perAccountGroupLimit) continue;
          if (config.perAccountJoinLimit > 0 && !acc.joinedGroups.has(grp.group.raw) && acc.joinedGroups.size >= config.perAccountJoinLimit) continue;
          acc.grpCursor = (idx + 1) % groupState.length;
          return grp;
        }
        return null;
      }

      async function runAccountWorker(acc) {
        const statEntry = job.accountStats[acc.account.id];
        while (!cancelRequested) {
          if (acc.disabled) break;
          const client = getClient(acc.account.id);
          if (!client) {
            acc.disabled = true;
            statEntry.disabled = true;
            statEntry.hasIssue = true;
            statEntry.statusText = '已离线';
            onAccountIssue?.(acc.account.id, { module: 'invite', code: 'OFFLINE', message: '拉人过程中账号离线' });
            break;
          }
          if (config.perAccountLimit > 0 && acc.invited >= config.perAccountLimit) {
            statEntry.statusText = `已达上限(${acc.invited})`;
            break;
          }

          const chosenGrp = pickGroupForAccount(acc);
          if (!chosenGrp) break;

          if (job.userIndex >= users.length) break;
          const userIdx = job.userIndex++;
          const user = users[userIdx];
          job.inFlight.set(userIdx, user.raw);
          chosenGrp.inFlight += 1;

          let outcome = 'failed';
          let errorCode = '';
          let cooldownMs = 0;

          try {
            const cachedEntity = acc.groupEntities.get(chosenGrp.group.raw);
            const { entity, joinedNow } = await inviteSingleUser(
              client,
              teleproto.Api,
              teleproto.utils,
              chosenGrp.group,
              user,
              { contactsMode: config.contactsMode, cachedEntity }
            );
            if (entity && !cachedEntity) {
              acc.groupEntities.set(chosenGrp.group.raw, entity);
            }
            if (joinedNow || !acc.joinedGroups.has(chosenGrp.group.raw)) {
              acc.joinedGroups.add(chosenGrp.group.raw);
              statEntry.joined = acc.joinedGroups.size;
            }
            acc.invited += 1;
            acc.consecutiveLimits = 0;
            acc.consecutiveShortFlood = 0;
            chosenGrp.invited += 1;
            const nextPerGrp = (acc.perGroup.get(chosenGrp.group.raw) || 0) + 1;
            acc.perGroup.set(chosenGrp.group.raw, nextPerGrp);
            statEntry.invited = acc.invited;
            statEntry.statusText = `已拉 ${acc.invited}`;
            job.success += 1;
            outcome = 'success';
            appendLog(job, `${chosenGrp.group.raw} ← ${user.raw} 成功（账号：${acc.label}）`, 'success');

            if (config.leaveAfterDone && (config.perAccountGroupLimit === 0 || nextPerGrp >= config.perAccountGroupLimit)) {
              await leaveGroupEntity(client, teleproto.Api, teleproto.utils, entity);
              acc.groupEntities.delete(chosenGrp.group.raw);
            }
          } catch (error) {
            const info = classifyInviteError(error);
            errorCode = info.code;
            job.failed += 1;
            statEntry.failed += 1;
            job.failedItems.push({ user: user.raw, group: chosenGrp.group.raw, error: info.code });
            appendLog(job, `${chosenGrp.group.raw} ← ${user.raw} 失败：${info.code}（账号：${acc.label}）`, 'error');

            if (info.seconds > 0 && info.seconds <= 60) {
              acc.consecutiveShortFlood = (acc.consecutiveShortFlood || 0) + 1;
              if (acc.consecutiveShortFlood <= 2) {
                const waitSec = info.seconds + 2;
                cooldownMs = waitSec * 1000;
                statEntry.statusText = `冷却中(${waitSec}s)`;
                appendLog(job, `账号 ${acc.label} 触发短冷却（${info.code}），等待 ${waitSec} 秒后继续`, 'warn');
              }
            } else {
              acc.consecutiveShortFlood = 0;
            }

            if (info.isAccountLimit && cooldownMs === 0) {
              acc.consecutiveLimits = (acc.consecutiveLimits || 0) + 1;
              statEntry.hasIssue = true;
              const issueText = info.seconds ? `限流(${info.seconds}s)` : info.code;
              onAccountIssue?.(acc.account.id, { module: 'invite', code: info.code, message: issueText });
              if (config.disableOnLimit || acc.consecutiveLimits >= 3) {
                acc.disabled = true;
                statEntry.disabled = true;
                statEntry.statusText = info.code;
                const reason = config.disableOnLimit
                  ? `账号 ${acc.label} 触发限制（${info.code}），已停用`
                  : `账号 ${acc.label} 连续触发限制 ${acc.consecutiveLimits} 次（${info.code}），已强制熔断停用`;
                appendLog(job, reason, 'warn');
              }
            }
            if (
              (info.code === 'CHAT_MEMBER_ADD_FAILED' && config.stopOnAddFailed) ||
              ((info.code === 'INVITE_HASH_EXPIRED' || info.code === 'INVITE_HASH_INVALID') && config.stopOnInviteExpired) ||
              (['CHAT_RESTRICTED', 'CHANNEL_PRIVATE', 'CHAT_ADMIN_REQUIRED', 'CHAT_WRITE_FORBIDDEN'].includes(info.code) && config.stopOnChatRestricted)
            ) {
              chosenGrp.stopped = true;
              chosenGrp.stopReason = info.code;
              appendLog(job, `群 ${chosenGrp.group.raw} 触发 ${info.code}，已停止向该群拉人`, 'warn');
            }
          } finally {
            chosenGrp.inFlight = Math.max(0, chosenGrp.inFlight - 1);
            job.inFlight.delete(userIdx);
          }

          job.results.push({
            index: userIdx + 1,
            user: user.raw,
            group: chosenGrp.group.raw,
            account: acc.label,
            status: outcome,
            error: errorCode,
            time: shanghaiTimestamp(),
          });
          job.history?.changed();

          if (!cancelRequested && job.userIndex < users.length && !acc.disabled) {
            if (cooldownMs > 0) {
              await sleep(cooldownMs);
            } else {
              const delaySec = config.minDelaySec + Math.random() * Math.max(0, config.maxDelaySec - config.minDelaySec);
              if (delaySec > 0) await sleep(Math.round(delaySec * 1000));
            }
          }
        }
      }

      let failure;
      try {
        const settled = await Promise.allSettled(accountState.map(runAccountWorker));
        const rejected = settled.find(result => result.status === 'rejected');
        if (rejected) throw rejected.reason;
      } catch (error) {
        failure = classifyInviteError(error).code;
        appendLog(job, '任务中断：' + failure, 'error');
      } finally {
        const pending = job.inFlight.size + (users.length - job.userIndex);
        appendLog(job, `总计 ${users.length}，成功 ${job.success}，失败 ${job.failed}，未处理 ${pending}`, 'summary');
        if (!failure) appendLog(job, cancelRequested ? '批量拉人已停止' : '批量拉人工作完成', 'info');
        job.running = false;
        job.finishedAt = Date.now();
        await job.history?.finish(cancelRequested, failure);
      }
    })();

    return publicState();
  }

  return { start, stop, state: publicState };
}
