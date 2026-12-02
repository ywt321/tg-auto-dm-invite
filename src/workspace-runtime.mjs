import { NewMessage } from 'teleproto/events';
import { groupObservation } from './group-observation.mjs';
import { completeModel, modelEndpoint } from './ai-model.mjs';
import { copyFile, mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { personalDialogs, personalGroupMembers, personalGroupSpeakers, personalHistory, personalImage, personalProfile, personalPublication, personalSend, requireEngagementGroup } from './personal-chats.mjs';
import { engagementContext, engagementInput, generateEngagement } from './group-engagement.mjs';
import { commonGroups, engagementTaskInput, engagementTasks, groupsWithAccounts, taskAccounts, tonePresets } from './engagement-tasks.mjs';
import { personalExecutionHistory, publicationHistory, recordPublication, recoverPublications } from './publication-history.mjs';
import { telegramQrProtocol, qrLogins } from './qr-login.mjs';
import { requestPhoneCode, phoneLoginStatus, cancelPhoneCode } from './phone-login.mjs';
import { readSessionSelection, readSessionUpload, sessionFormLimit, sessionUploadLimit, telegramDcAddresses } from './session-import.mjs';
import { CommunityError, isGroup, isSubscriber, canPost, recordConsent, recordRequest, groupActivity, communitySnapshot, communityCommands } from './community.mjs';
import { AccountError, ACCOUNT_ISSUE_SCOPES, accountPersona, floodSeconds, normalizeAccountIssues, normalizeAccountModules, sessionInvalid, searchTarget, searchPublicGroups, joinTarget, joinPublicGroup, tgAccountError, telegramSendError, parseTelegramCredentials, telegramDeadline } from './personal-accounts.mjs';
import { createBulkInviteRunner } from './bulk-invite.mjs';
import { createBulkDmRunner } from './bulk-dm.mjs';
import { bulkExecutionHistory, bulkHistorySummary, recordBulkRun, recoverBulkRuns } from './bulk-history.mjs';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
export async function createWorkspace(dataDir, identity) {
  const stateFile = path.join(dataDir, 'state.json');
  const keyFile = path.join(dataDir, 'master.key');
  const telegramConfigFile = path.join(dataDir, 'telegram-api.enc');
  const port = Number(process.env.PORT || 4173);
  const host = process.env.HOST || '127.0.0.1';
  const bots = new Map();
  const userClients = new Map();
  const bulkHistory = () => bulkExecutionHistory(state.bulkRuns, state.browserData['tg-bulk-dm-history-v1']);
  const bulkInvite = createBulkInviteRunner({
    getClient: id => userClients.get(id),
    accountLabel: a => a.persona?.alias || [a.firstName, a.lastName].filter(Boolean).join(' ') || (a.username ? `@${a.username}` : a.userId),
    recordRun: details => recordBulkRun(state.bulkRuns, persistNow, 'invite', details),
    onAccountIssue: (accountId, detail) => recordAccountIssue(accountId, detail),
  });
  const bulkDm = createBulkDmRunner({
    getClient: id => userClients.get(id),
    accountLabel: a => a.persona?.alias || [a.firstName, a.lastName].filter(Boolean).join(' ') || (a.username ? `@${a.username}` : a.userId),
    recordRun: details => recordBulkRun(state.bulkRuns, persistNow, 'dm', details),
    onAccountIssue: (accountId, detail) => recordAccountIssue(accountId, detail),
  });
  const observation = groupObservation();
  function attachUserClient(account, client) {
    userClients.set(account.id, client);
    client.addEventHandler(event => {
      if (userClients.get(account.id) !== client || event.isPrivate || event.message.post) return;
      const groupId = String(event.chatId);
      if (state.engagementTasks.some(row => row.automatic && row.groupId === groupId && row.accountIds.includes(account.id))) {
        observation.observe(groupId, event.message, account, state.userAccounts);
      }
    }, new NewMessage({}));
  }
  const restoringUsers = new Map();
  const userConnectionState = new Map();
  const pendingLogins = new Map();
  const userRequests = new Map();
  const activeEngagement = new Set();
  const codeRequests = new Map();
  let state;
  let masterKey;
  let savedTelegramCredentials;
  let savingTelegramCredentials = false;
  let uploadingSessions = false;
  let sessionImport;
  async function runConcurrent(items, limit, worker) {
    const concurrency = Math.min(limit, Math.max(1, items.length));
    let cursor = 0;
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (cursor < items.length) await worker(items[cursor++]);
    }));
  }

  async function processSessionImport(job, sessions, credentials) {
    try {
      await runConcurrent(sessions, 10, async session => {
        job.results.push(await importUserSession(session, credentials));
        if (job.results.length % 64 === 0) await new Promise(resolve => setImmediate(resolve));
      });
    } catch (error) { job.error = tgAccountError(error).message; }
    finally { job.running = false; }
  }
  let saveTimer;
  let writes = Promise.resolve();
  const runningBots = new Set();
  let nextJobId = 1;
  let nextRuleId = 1;
  let nextResourceId = 1;
  let nextForwardRuleId = 1;

  const now = () => new Date().toISOString();

  const stateBackup = stateFile + '.bak';
  const secretPattern = /"(?:sessionEnc|apiKeyEnc|token)"\s*:\s*"[^"]+"/;

  async function readSavedState() {
    let found = false, secrets = false;
    for (const file of [stateFile, stateBackup]) {
      let text;
      try { text = await readFile(file, 'utf8'); }
      catch (error) {
        if (error.code === 'ENOENT') continue;
        throw new Error('无法读取 ' + file + '（' + error.code + '）。为避免覆盖已保存的数据，工作台已停止启动，请关闭占用该文件的程序后重试。');
      }
      found = true;
      if (secretPattern.test(text)) secrets = true;
      try {
        const value = JSON.parse(text);
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          if (file === stateBackup) console.error('state.json 无法读取，已从备份 state.json.bak 恢复。');
          return { value, secrets, primaryValid: file === stateFile };
        }
      } catch {}
      await copyFile(file, file + '.corrupt-' + Date.now()).catch(() => {});
      console.error(file + ' 内容损坏。');
    }
    if (found) throw new Error('state.json 和备份都无法解析，工作台已停止启动，请从可用的本机备份恢复。');
    return { value: null, secrets: false };
  }

  async function ensureStorage() {
    await mkdir(dataDir, { recursive: true });
    console.log('数据目录：' + dataDir);
    const saved = await readSavedState();
    backupPrimary = Boolean(saved.primaryValid);
    if (!existsSync(keyFile)) {
      if ((saved.secrets || existsSync(telegramConfigFile)) && !process.env.TG_MASTER_KEY) {
        throw new Error('数据目录里已有加密保存的账号或密钥，但缺少 master.key，无法解密。请把原来的 master.key 放回 ' + dataDir + ' 再启动。');
      }
      await writeFile(keyFile, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    }
    const keyText = process.env.TG_MASTER_KEY || await readFile(keyFile, 'utf8');
    masterKey = crypto.createHash('sha256').update(keyText.trim()).digest();
    try {
      const encrypted = await readFile(telegramConfigFile, 'utf8');
      savedTelegramCredentials = parseTelegramCredentials(JSON.parse(decrypt(encrypted)));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not read local Telegram application credentials');
    }
    state = saved.value || {};
    for (const key of ['bots', 'chats', 'messages', 'rules', 'forwardRules', 'resources', 'jobs', 'logs', 'userAccounts', 'invites', 'applicants', 'communityEvents', 'publicationRuns', 'engagementTasks', 'modelProfiles', 'modelKeys', 'noticeRuns']) if (!Array.isArray(state[key])) state[key] = [];
    state.browserData ||= {};
    if (!Array.isArray(state.bulkRuns)) state.bulkRuns = [];
    for (const a of state.applicants) if (a.state === 'checking') a.state = 'unknown';
    for (const j of state.jobs) if (['running','pausing'].includes(j.state)) {
      j.results ||= [];
      if (j.inFlight && !j.results.some(r=>r.chatId===j.inFlight)) j.results.push({chatId:j.inFlight,title:j.inFlight,state:'unknown',error:'重启时发送结果未确认'});
      j.inFlight = null; j.completed = j.results.length; j.state = j.cancelled ? 'cancelled' : 'paused';
    }
    if (!state.ai || typeof state.ai !== 'object') state.ai = { enabled: false, baseUrl: '', model: '', apiKeyEnc: '', updatedAt: null };
    for (const rule of state.rules) {
      if (rule.matchType === 'regex' && !validReplyPattern(rule.pattern)) {
        rule.enabled = false;
        rule.validationError = '正则表达式无效，请重新配置规则';
      }
    }
    nextRuleId = Math.max(0, ...state.rules.map(item => Number(item.id) || 0)) + 1;
    nextResourceId = Math.max(0, ...state.resources.map(item => Number(item.id) || 0)) + 1;
    nextJobId = Math.max(0, ...state.jobs.map(item => Number(item.id) || 0)) + 1;
    nextForwardRuleId = Math.max(0, ...state.forwardRules.map(item => Number(item.id) || 0)) + 1;
  }

  function persistSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => persistNow().catch(console.error), 150);
  }

  let backupPrimary = false;
  let lastBackupAt = 0;
  async function replaceFile(from, to) {
    for (let attempt = 0; ; attempt++) {
      try { await rename(from, to); return; }
      catch (error) {
        if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
        await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
      }
    }
  }

  function persistNow() {
    clearTimeout(saveTimer);
    const data = JSON.stringify(state, null, 2), temporary = stateFile + '.tmp';
    const next = writes.catch(()=>{}).then(async()=>{
      const handle = await open(temporary, 'w', 0o600);
      try { await handle.writeFile(data, 'utf8'); await handle.sync(); }
      finally { await handle.close(); }
      if (backupPrimary && Date.now() - lastBackupAt > 60_000 && (await stat(stateFile).catch(() => null))?.size > 2) {
        const backupTemp = stateBackup + '.tmp';
        await copyFile(stateFile, backupTemp);
        await replaceFile(backupTemp, stateBackup);
        lastBackupAt = Date.now();
      }
      await replaceFile(temporary, stateFile);
      backupPrimary = true;
    });
    writes = next;
    return next;
  }

  function encrypt(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${encrypted.toString('base64')}`;
  }

  function decrypt(value) {
    const [iv64, tag64, data64] = value.split('.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, Buffer.from(iv64, 'base64'));
    decipher.setAuthTag(Buffer.from(tag64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data64, 'base64')), decipher.final()]).toString('utf8');
  }

  function json(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }

  function originAllowed(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    if (origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}` || origin === `http://${host}:${port}`) return true;
    return host === '0.0.0.0' && new RegExp(`^https?://[^/:]+:${port}$`).test(origin);
  }

  function isLoopbackRequest(req) {
    const address = req.socket.remoteAddress || '';
    const localHosts = ['127.0.0.1', 'localhost', '[::1]'].map(name => `${name}:${port}`);
    const localHost = req.headers.host?.toLowerCase();
    const localOrigin = !req.headers.origin || req.headers.origin === `http://${localHost}`;
    return (address === '127.0.0.1' || address === '::1' || address.startsWith('::ffff:127.')) && localHosts.includes(localHost) && localOrigin && !req.headers.forwarded && !req.headers['x-forwarded-for'];
  }

  async function readRequestBody(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > limit) {
        req.resume();
        throw new AccountError(413, '请求内容过大');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  }

  async function body(req, limit = 128_000) {
    const bytes = await readRequestBody(req, limit);
    return bytes.length ? JSON.parse(bytes.toString('utf8')) : {};
  }

  async function telegram(bot, method, payload = {}) {
    if (bot.retryAt > Date.now()) throw Object.assign(new Error('Telegram 限流，等待恢复'),{code:429,retryAt:bot.retryAt});
    try {
      const response = await fetch(`https://api.telegram.org/bot${bot.token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), redirect:'error', signal: AbortSignal.timeout(25_000) });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        const code = result.error_code || response.status;
        if (code === 429) bot.retryAt = Date.now() + 1000 * Math.max(1,Math.min(86400,Number(result.parameters?.retry_after)||30));
        throw Object.assign(new Error(String(result.description || `Telegram API ${code}`).replaceAll(bot.token,'[REDACTED]')),{code,retryAt:bot.retryAt});
      }
      return result.result;
    } catch (e) {
      if (Number.isInteger(e.code)) throw e;
      throw Object.assign(new Error('无法确认 Telegram 响应'),{code:0});
    }
  }

  function displayChat(chat) { return chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || (chat.username ? `@${chat.username}` : String(chat.id)); }
  function getStoredBot(id) { return state.bots.find(item => String(item.id) === String(id)); }
  function getChat(botId, chatId) { return state.chats.find(item => String(item.botId) === String(botId) && String(item.id) === String(chatId)); }
  function isBroadcastTarget(chat) { return ['group', 'supergroup', 'channel'].includes(chat.type); }

  function publicBot(bot) {
    return { id: bot.id, username: bot.username, firstName: bot.firstName, connectedAt: bot.connectedAt, lastSyncAt: bot.lastSyncAt || null, lastError: bot.lastError || '', syncing: bot.syncing, chatCount: state.chats.filter(chat => chat.botId === bot.id).length, messageCount: state.messages.filter(message => message.botId === bot.id).length };
  }

  function publicJob(job) {
    return { id:job.id, botId:job.botId, type:job.type, name:job.name, text:job.text, chatIds:job.chatIds, total:job.total, completed:job.completed, state:job.state, results:job.results || [], history:job.history || [], repeat:!!job.repeat, error:job.error || '', createdAt:job.createdAt, scheduleAt:job.scheduleAt || null, startedAt:job.startedAt || null, finishedAt:job.finishedAt || null };
  }

  function savedModel(id = 'default') {
    if (!id || id === 'default') return state.ai;
    const profile = state.modelProfiles.find(row => row.id === id);
    if (!profile) throw new AccountError(404, '该模型配置不存在');
    return profile;
  }

  function publicAI(config = state.ai) {
    return { id:config.id || 'default', name:config.name || '默认模型', enabled:Boolean(config.enabled), baseUrl:config.baseUrl || '', model:config.model || '', hasKey:Boolean(config.apiKeyEnc), updatedAt:config.updatedAt || null };
  }

  function modelLibrary() {
    return [state.ai, ...state.modelProfiles].map(publicAI);
  }

  function publicKey({ id, name, profileId, createdAt }) { return { id, name, profileId, createdAt }; }
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const storageKeys = ['tg-safe-groups','tg-safe-tasks','tg-safe-drafts','tg-safe-reply-rules','tg-group-engagement-targets-v1','tg-chat-autosync','tg-notice-drafts-v1','tg-notice-runs-v1','tg-personal-group-drafts-v1','tg-bulk-invite-users-v1','tg-bulk-invite-groups-v1','tg-bulk-invite-config-v1','tg-bulk-dm-users-v1','tg-bulk-dm-messages-v1','tg-bulk-dm-config-v1','tg-bulk-dm-history-v1','tg-bulk-dm-pending-v1','tg-bulk-dm-failed-v1'];

  function publicUserAccount(account) {
    return {
      id: account.id,
      userId: account.userId,
      username: account.username || '',
      firstName: account.firstName || '',
      lastName: account.lastName || '',
      bio: account.bio || '',
      phone: account.phone || '',
      connectedAt: account.connectedAt,
      profileUpdatedAt: account.profileUpdatedAt || null,
      connected: userClients.has(account.id),
      connection: userClients.has(account.id) ? 'connected' : restoringUsers.has(account.id) ? 'restoring' : userConnectionState.get(account.id) || 'offline',
      persona: accountPersona(account.persona),
      modules: normalizeAccountModules(account.modules),
      issues: normalizeAccountIssues(account.issues),
      aiReady: profileReady(savedModel(account.persona?.modelId)),
    };
  }

  function recordAccountIssue(accountId, { module = 'global', code = 'ACCOUNT_ISSUE', message = '' } = {}) {
    const account = state?.userAccounts?.find(item => item.id === accountId);
    if (!account) return;
    const scope = Object.hasOwn(ACCOUNT_ISSUE_SCOPES, module) ? module : 'global';
    const current = normalizeAccountIssues(account.issues);
    current[scope] = {
      code: String(code || 'ACCOUNT_ISSUE').trim().slice(0, 80) || 'ACCOUNT_ISSUE',
      message: String(message || code || '账号异常').trim().slice(0, 240) || '账号异常',
      at: now(),
    };
    account.issues = current;
    persistSoon();
  }

  function environmentTelegramCredentials() {
    try { return parseTelegramCredentials({ apiId: process.env.TG_API_ID, apiHash: process.env.TG_API_HASH }); }
    catch { return null; }
  }

  function telegramCredentials() {
    const credentials = environmentTelegramCredentials() || savedTelegramCredentials;
    if (!credentials) throw new AccountError(400, '请先在 TG 账号页面配置 Telegram API 凭据');
    return credentials;
  }

  function publicTelegramConfig() {
    const fromEnvironment = Boolean(environmentTelegramCredentials());
    return {
      configured: fromEnvironment || Boolean(savedTelegramCredentials),
      credentialSource: fromEnvironment ? 'environment' : savedTelegramCredentials ? 'local' : null
    };
  }

  async function saveTelegramCredentials(input) {
    if (environmentTelegramCredentials()) throw new AccountError(409, '当前使用服务端环境变量配置的凭据，不能在页面覆盖');
    if (savingTelegramCredentials) throw new AccountError(409, '正在保存凭据，请稍后再试');
    const credentials = parseTelegramCredentials(input);
    const tempFile = `${telegramConfigFile}.${crypto.randomUUID()}.tmp`;
    savingTelegramCredentials = true;
    try {
      await writeFile(tempFile, encrypt(JSON.stringify(credentials)), { mode: 0o600, flag: 'wx' });
      await rename(tempFile, telegramConfigFile);
      savedTelegramCredentials = credentials;
    } catch {
      await unlink(tempFile).catch(() => {});
      throw new AccountError(500, '无法保存本机凭据，请检查服务端数据目录的写入权限');
    } finally {
      savingTelegramCredentials = false;
    }
  }

  async function makeUserClient(session = '', { apiId, apiHash } = telegramCredentials()) {
    const [{ TelegramClient }, { StringSession }] = await Promise.all([import('teleproto'), import('teleproto/sessions')]);
    const proxyPort = process.env.TG_SOCKS5_PORT?.trim();
    if (proxyPort && (!/^\d{1,5}$/.test(proxyPort) || Number(proxyPort) < 1 || Number(proxyPort) > 65535)) {
      throw new AccountError(400, '本机 SOCKS5 端口 TG_SOCKS5_PORT 无效');
    }
    const proxy = proxyPort ? { ip: '127.0.0.1', port: Number(proxyPort), socksType: 5, timeout: 5 } : undefined;
    const candidates = [new StringSession(session)];
    if (session) {
      const original = candidates[0];
      for (const address of telegramDcAddresses(original.dcId)) {
        if (address === original.serverAddress && original.port === 443) continue;
        const alternate = new StringSession(session);
        alternate.setDC(original.dcId, address, 443);
        candidates.push(alternate);
      }
    } else {
      // Use the tested DC2 bootstrap address first for new logins.
      candidates[0].setDC(2, '149.154.167.51', 80);
      candidates.push(new StringSession(''));
    }
    for (const [index, candidate] of candidates.entries()) {
      const route = proxy ? `本机 SOCKS5 端口 ${proxyPort}` : '直连';
      const dc = candidate.dcId ? `（DC${candidate.dcId}）` : '';
      const timeoutMessage = `通过${route}连接 Telegram${dc}超时，请检查网络或代理线路`;
      const failureMessage = `未能通过${route}连接 Telegram${dc}，请检查网络或代理线路`;
      const client = new TelegramClient(candidate, apiId, apiHash, { proxy, connectionRetries: 2, requestRetries: 2, floodSleepThreshold: 0 });
      client.setLogLevel('none');
      let abandoned = false;
      try {
        await telegramDeadline(async () => {
          try {
            const connected = await client.connect();
            if (!connected || !client.connected) throw new AccountError(502, failureMessage);
          } finally {
            if (abandoned) void client.destroy().catch(() => {});
          }
        }, session ? 12_000 : 8_000, timeoutMessage);
        return { client, apiId, apiHash };
      } catch (error) {
        abandoned = true;
        void client.destroy().catch(() => {});
        if (index === candidates.length - 1 || sessionInvalid(error) || floodSeconds(error)) throw error;
      }
    }
  }

  function publicUserAccounts() { return state.userAccounts.map(publicUserAccount); }

  async function restoreUserAccount(account) {
    if (userClients.has(account.id)) return publicUserAccount(account);
    if (restoringUsers.has(account.id)) return restoringUsers.get(account.id);
    if (userConnectionState.get(account.id) === 'relogin') throw new AccountError(409, 'Telegram 授权已失效，请重新扫码登录');
    const restoring = (async () => {
      let client;
      try {
        ({ client } = await makeUserClient(decrypt(account.sessionEnc)));
        const me = await telegramDeadline(() => client.getMe(), 10_000, 'Telegram 授权检查超时，请尝试重连');
        if (String(me?.id) !== String(account.userId)) throw new AccountError(409, '保存的账号与 Telegram 授权不一致，请重新扫码登录');
        if (state.userAccounts.includes(account) && !userClients.has(account.id)) attachUserClient(account, client);
        else void disconnectUserClient(client);
        userConnectionState.delete(account.id);
        return publicUserAccount(account);
      } catch (error) {
        void disconnectUserClient(client);
        const invalid = sessionInvalid(error) || error.status === 409;
        userConnectionState.set(account.id, invalid ? 'relogin' : 'offline');
        if (invalid) recordAccountIssue(account.id, { module: 'global', code: error?.errorMessage || 'SESSION_INVALID', message: '授权已失效，请重新登录' });
        throw invalid ? new AccountError(409, 'Telegram 授权已失效，请重新扫码登录') : tgAccountError(error);
      }
    })();
    restoringUsers.set(account.id, restoring);
    try { return await restoring; }
    finally { restoringUsers.delete(account.id); }
  }

  async function disconnectUserClient(client) { await client?.disconnect().catch(() => {}); }

  async function discardLogin(pending) {
    pendingLogins.delete(pending.id);
    await disconnectUserClient(pending.client);
  }

  function requirePendingLogin(id) {
    const pending = pendingLogins.get(String(id));
    if (!pending || pending.expiresAt < Date.now()) {
      if (pending && !pending.busy) void discardLogin(pending);
      throw new AccountError(410, '登录步骤已过期，请重新开始');
    }
    if (pending.busy) throw new AccountError(409, '登录请求正在处理中');
    return pending;
  }

  function saveProfile(account, me) {
    Object.assign(account, { username: me.username || '', firstName: me.firstName || '', lastName: me.lastName || '', phone: me.phone ? `+${String(me.phone).replace(/^\+/, '')}` : account.phone, profileUpdatedAt: now() });
  }

  async function saveUserAccount(pending, authorizedUser = null) {
    const me = authorizedUser || await pending.client.getMe();
    let account = state.userAccounts.find(account => String(account.userId) === String(me.id));
    const hasIssues = Boolean(account && Object.keys(normalizeAccountIssues(account.issues)).length);
    let previousClient = null;
    if (account && userClients.has(account.id)) {
      if (!hasIssues && userConnectionState.get(account.id) !== 'relogin') {
        if (pending.id) await discardLogin(pending);
        throw new AccountError(409, '这个 Telegram 账号已经连接，无需重复登录');
      }
      previousClient = userClients.get(account.id);
      userClients.delete(account.id);
    }
    const before = account ? { ...account, issues: normalizeAccountIssues(account.issues) } : null;
    const sessionEnc = encrypt(pending.client.session.save());
    if (!account) {
      account = { id: crypto.randomUUID(), userId: String(me.id) };
      state.userAccounts.push(account);
    }
    Object.assign(account, { phone: pending.phone || account.phone || '', sessionEnc, connectedAt: now(), issues: {} });
    saveProfile(account, me);
    attachUserClient(account, pending.client);
    userConnectionState.delete(account.id);
    if (pending.id) {
      pendingLogins.delete(pending.id);
      persistSoon();
    } else try { await persistNow(); }
    catch {
      userClients.delete(account.id);
      if (previousClient) userClients.set(account.id, previousClient);
      if (before) Object.assign(account,before);
      else state.userAccounts = state.userAccounts.filter(a => a !== account);
      throw new AccountError(500,'无法保存 Telegram 登录，请检查本机数据目录');
    }
    if (previousClient) void disconnectUserClient(previousClient);
    return publicUserAccount(account);
  }

  async function importUserSession({ name, session, key, error }, credentials) {
    if (error) return { name, state: 'failed', error };
    if ([...userClients.values()].some(client => {
      const connectedKey = client.session.authKey?.getKey();
      return connectedKey && key.equals(connectedKey);
    })) return { name, state: 'duplicate' };

    let client;
    let saved = false;
    try {
      ({ client } = await makeUserClient(session, credentials));
      const me = await telegramDeadline(() => client.getMe(), 10_000, 'Telegram 授权检查超时，请检查网络或代理');
      if (!/^[1-9]\d{0,19}$/.test(String(me?.id))) throw new AccountError(409, '会话授权已失效，请重新登录');
      if (me.bot) throw new AccountError(400, '这里只能导入个人 Telegram 账号');
      const existing = state.userAccounts.find(account => account.userId === String(me.id));
      if (existing && userClients.has(existing.id) && !Object.keys(normalizeAccountIssues(existing.issues)).length) {
        return { name, state: 'duplicate' };
      }
      const account = await saveUserAccount({ client }, me);
      saved = true;
      return { name, state: 'imported', account };
    } catch (cause) {
      const message = cause.errorMessage === 'AUTH_KEY_DUPLICATED'
        ? 'Telegram 已撤销重复使用的会话，请重新扫码或用验证码登录'
        : tgAccountError(cause).message;
      return { name, state: 'failed', error: message };
    } finally {
      if (!saved && client) void client.destroy().catch(() => {});
    }
  }

  const userReadTimeout = 'Telegram 响应超时，请检查网络或代理，然后在 TG 账号页重连';

  async function userRequest(account, operation, limit, timeoutMessage) {
    const { id } = account;
    const client = userClients.get(id);
    if (!client) throw new AccountError(409, userConnectionState.get(id) === 'relogin' ? 'Telegram 授权已失效，请重新扫码登录' : '个人账号未连接，请先重连');
    const gate = userRequests.get(id) || { busy: false, nextAt: 0 };
    if (gate.busy) throw new AccountError(409, '此账号已有 Telegram 请求正在处理');
    if (gate.nextAt > Date.now()) throw new AccountError(429, `请在 ${Math.ceil((gate.nextAt - Date.now()) / 1000)} 秒后重试`);
    if (limit && gate[limit] > Date.now()) throw new AccountError(429, '操作过于频繁，请稍后重试');
    gate.busy = true;
    if (limit) gate[limit] = Date.now() + (limit === 'join' ? 5000 : 1000);
    userRequests.set(id, gate);
    try {
      const run = () => operation(client, error => noteUserError(id, client, gate, error));
      return await (timeoutMessage ? telegramDeadline(run, 18_000, timeoutMessage) : run());
    } catch (error) {
      noteUserError(id, client, gate, error);
      throw limit === 'send' ? telegramSendError(error) : tgAccountError(error);
    } finally {
      gate.busy = false;
    }
  }

  function noteUserError(id, client, gate, error) {
    const waitSeconds = floodSeconds(error);
    gate.nextAt = Math.max(gate.nextAt, Date.now() + waitSeconds * 1000);
    const invalid = sessionInvalid(error);
    const code = String(error?.errorMessage || '');
    const restricted = waitSeconds > 0 || ['PEER_FLOOD', 'FROZEN_METHOD_INVALID', 'USER_DEACTIVATED', 'USER_DEACTIVATED_BAN', 'AUTH_KEY_DUPLICATED', 'USER_RESTRICTED'].includes(code);
    if (invalid) {
      recordAccountIssue(id, { module: 'global', code: code || 'SESSION_INVALID', message: '授权已失效，请重新登录' });
    } else if (restricted) {
      recordAccountIssue(id, { module: 'global', code: code || 'FLOOD_WAIT', message: waitSeconds > 0 ? `限流(${Math.ceil(waitSeconds)}s)` : code });
    }
    const timedOut = error instanceof AccountError && error.status === 504;
    if ((invalid || timedOut) && userClients.get(id) === client) {
      userClients.delete(id);
      userConnectionState.set(id, invalid ? 'relogin' : 'offline');
      void disconnectUserClient(client);
    }
  }

  function modelConfig(input = {}, profile = state.ai) {
    const { baseUrl: savedUrl, apiKeyEnc } = profile;
    const baseUrl = String(input.baseUrl ?? savedUrl).trim().replace(/\/+$/, '');
    const endpoint = baseUrl ? modelEndpoint(baseUrl) : null;
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    const keepKey = !input.clearKey && !apiKey && apiKeyEnc;
    if (keepKey && endpoint && endpoint.url.origin !== (savedUrl ? modelEndpoint(savedUrl).url.origin : null)) {
      throw new AccountError(400, '模型服务地址已切换，请填写新服务的 API Key，或勾选清除已保存的 API Key');
    }
    return {
      baseUrl,
      model: String(input.model ?? profile.model ?? '').trim(),
      enabled: Boolean(input.enabled ?? profile.enabled),
      apiKey: input.clearKey ? '' : apiKey || (keepKey ? decrypt(apiKeyEnc) : ''),
    };
  }

  async function aiChat(messages, profileId) {
    const profile = savedModel(profileId);
    if (!profile.enabled) throw new AccountError(400, '请在 AI 模型中启用 AI 辅助');
    return completeModel(modelConfig({}, profile), messages);
  }

  function profileReady({ enabled, baseUrl, model, apiKeyEnc }) {
    if (!enabled || !baseUrl || !model) return false;
    try { return !modelEndpoint(baseUrl).anthropic || Boolean(apiKeyEnc); }
    catch { return false; }
  }

  function aiReady() { return [state.ai, ...state.modelProfiles].some(profileReady); }

  function personaGeneration(input, persona) {
    return generateEngagement(input, persona, messages => aiChat(messages, persona?.modelId));
  }

  function logEvent(type, details) {
    state.logs.unshift({ id: crypto.randomUUID(), type, details, at: now() });
    state.logs = state.logs.slice(0, 500);
    persistSoon();
  }

  async function sendMessage(bot, chat, text, { allowPrivate = true } = {}) {
    const cleanText = typeof text === 'string' ? text.trim() : '';
    if (!cleanText || cleanText.length > 4096) throw new Error('消息不能为空且最多 4096 个字符');
    if (!chat) throw new Error('目标会话不存在');
    if (chat.type === 'private' && (!allowPrivate || !chat.inbound)) throw new Error('只能回复主动联系过机器人的用户');
    const sent = await telegram(bot, 'sendMessage', { chat_id: chat.id, text: cleanText });
    state.messages.unshift({ botId: bot.id, chatId: chat.id, title: chat.title, type: chat.type, text: cleanText, date: Math.floor(Date.now() / 1000), inbound: false, messageId: sent.message_id });
    state.messages = state.messages.slice(0, 2000);
    logEvent('send', { botId: bot.id, chatId: chat.id, title: chat.title });
    return sent;
  }

  function validReplyPattern(pattern) {
    try {
      new RegExp(pattern, 'i');
      return true;
    } catch {
      return false;
    }
  }

  function replyRuleFields(input) {
    const botId = String(input.botId || '');
    const pattern = String(input.pattern ?? '');
    const response = String(input.response ?? '');
    if (!botId || !pattern.trim() || !response.trim()) {
      throw new CommunityError('机器人、匹配内容和回复内容不能为空');
    }
    const matchType = input.matchType === 'regex' ? 'regex' : 'contains';
    if (matchType === 'regex' && !validReplyPattern(pattern)) {
      throw new CommunityError('正则表达式无效，请检查匹配内容');
    }
    const cooldownSec = Number(input.cooldownSec ?? 60);
    if (!Number.isFinite(cooldownSec) || cooldownSec < 0) {
      throw new CommunityError('冷却秒数必须为非负数');
    }
    return { botId, pattern, response, matchType, cooldownSec, enabled: input.enabled !== false, onlyPrivate: input.onlyPrivate !== false };
  }

  function matchRule(rule, text) {
    if (!rule.enabled || !text) return false;
    if (rule.matchType === 'regex') { try { return new RegExp(rule.pattern, 'i').test(text); } catch { return false; } }
    return text.toLowerCase().includes(String(rule.pattern || '').toLowerCase());
  }

  async function applyReplyRules(bot, chat, message) {
    const rules = state.rules.filter(rule => String(rule.botId) === String(bot.id) && rule.enabled && (!rule.onlyPrivate || chat.type === 'private'));
    for (const rule of rules) {
      if (!matchRule(rule, message.text || message.caption || '')) continue;
      const cooldownKey = `${rule.id}:${chat.id}`;
      const last = bot.ruleCooldown.get(cooldownKey) || 0;
      if (Date.now() - last < Number(rule.cooldownSec ?? 60) * 1000) continue;
      bot.ruleCooldown.set(cooldownKey, Date.now());
      try { await sendMessage(bot, chat, rule.response, { allowPrivate: true }); } catch (error) { logEvent('rule-error', { ruleId: rule.id, error: error.message }); }
      break;
    }
  }

  async function applyForwardRules(bot, chat, message) {
    if (!isBroadcastTarget(chat) || !message.message_id) return;
    const text = message.text || message.caption || '';
    const rules = state.forwardRules.filter(rule => rule.enabled && String(rule.botId) === String(bot.id) && String(rule.sourceChatId) === String(chat.id));
    for (const rule of rules) {
      if (rule.pattern && !matchRule({ ...rule, enabled: true }, text)) continue;
      const cooldownKey = `${rule.id}:${chat.id}`;
      const last = bot.forwardCooldown.get(cooldownKey) || 0;
      if (Date.now() - last < Number(rule.cooldownSec || 0) * 1000) continue;
      const target = getChat(bot.id, rule.targetChatId);
      if (!target || !isBroadcastTarget(target)) continue;
      bot.forwardCooldown.set(cooldownKey, Date.now());
      try {
        await telegram(bot, 'forwardMessage', { chat_id: target.id, from_chat_id: chat.id, message_id: message.message_id });
        logEvent('forward', { ruleId: rule.id, botId: bot.id, sourceChatId: chat.id, targetChatId: target.id });
      } catch (error) {
        logEvent('forward-error', { ruleId: rule.id, error: error.message });
      }
    }
  }

  function recordUpdate(bot, update) {
    if (update.chat_join_request) { recordRequest(state,bot,update.chat_join_request); return; }
    const message = update.message || update.edited_message || update.channel_post || update.edited_channel_post;
    const member = update.my_chat_member || update.chat_member;
    const chat = message?.chat || member?.chat;
    if (!chat) return;
    const chatId = String(chat.id);
    let saved = getChat(bot.id, chatId);
    if (!saved) { saved = { botId: bot.id, id: chatId, title: displayChat(chat), username: chat.username || '', type: chat.type, lastMessage: '', lastDate: 0, inbound: false, botStatus: '', subscribed: false, leadStatus: 'new', notes: '' }; state.chats.push(saved); }
    saved.title = displayChat(chat); saved.username = chat.username || saved.username; saved.type = chat.type;
    if (message) {
      const text = message.text || message.caption || '[非文字消息]';
      const inbound = message.from?.id !== bot.telegramId;
      saved.lastMessage = text; saved.lastDate = message.date || Math.floor(Date.now() / 1000); if (inbound) saved.inbound = true;
      state.messages.unshift({ botId: bot.id, chatId, title: saved.title, type: chat.type, text, date: saved.lastDate, inbound, messageId: message.message_id });
      state.messages = state.messages.slice(0, 2000);
      if (update.message) recordConsent(saved,bot,message);
      if (saved.authorized && isGroup(saved) && (update.message || update.channel_post) && inbound) {
        const at = saved.lastDate * 1000;
        if (message.new_chat_members?.some(user=>!user.is_bot)) groupActivity(state,bot,saved,'join',at);
        else if (message.left_chat_member) groupActivity(state,bot,saved,'depart',at);
        else groupActivity(state,bot,saved,'message',at);
        const text = String(message.text || '').trim().toLowerCase(), last = bot.ruleCooldown.get(`faq:${chatId}`)||0;
        if (saved.type!=='channel' && saved.faq && message.from && !message.from.is_bot && ['/faq',`/faq@${bot.username.toLowerCase()}`].includes(text) && Date.now()-at<120000 && Date.now()-last>=60000) {
          bot.ruleCooldown.set(`faq:${chatId}`,Date.now());
          telegram(bot,'getChatMember',{chat_id:chatId,user_id:bot.telegramId}).then(m=>{
            if(canPost(saved,m) && saved.authorized && saved.faq) return sendMessage(bot,saved,saved.faq,{allowPrivate:false});
          }).catch(error=>logEvent('faq-error',{botId:bot.id,chatId,error:error.message}));
        }
      }
      if (inbound && text !== '[非文字消息]') applyReplyRules(bot, saved, message).catch(error => logEvent('rule-error', { error: error.message }));
      if (inbound) applyForwardRules(bot, saved, message).catch(error => logEvent('forward-error', { error: error.message }));
    }
    if (update.my_chat_member) {
      const m = member.new_chat_member;
      saved.botStatus = m?.status || '';
      if (isGroup(saved)) {
        if (saved.authorized) groupActivity(state,bot,saved,'membership',member.date*1000);
        saved.posting = canPost(saved,m);
        saved.inviting = m?.status === 'creator' || (m?.status === 'administrator' && m.can_invite_users === true);
        if (!saved.posting && !saved.inviting) saved.authorized = false;
      } else if (saved.botStatus === 'kicked') saved.subscribed = false;
    }
  }

  async function syncBot(bot) {
    if (bot.syncing) return { received: 0, skipped: true };
    bot.syncing = true;
    try {
      const updates = await telegram(bot, 'getUpdates', { offset: bot.offset, timeout: 0, allowed_updates: ['message', 'edited_message', 'channel_post', 'edited_channel_post', 'my_chat_member', 'chat_member', 'chat_join_request'] });
      const stored = getStoredBot(bot.id);
      if (!stored) return { received:0 };
      for (const update of updates) {
        if (update.update_id<bot.offset) continue;
        recordUpdate(bot, update); bot.offset = update.update_id + 1;
      }
      stored.offset = bot.offset; stored.lastSyncAt = now(); bot.lastSyncAt = stored.lastSyncAt; bot.lastError = ''; bot.backlog = updates.length>=100;
      if (updates.length) await persistNow(); else persistSoon();
      return { received: updates.length, chats: state.chats.filter(chat => chat.botId === bot.id).length };
    } catch (error) {
      bot.lastError = error.message || '同步失败'; const stored = getStoredBot(bot.id); if (stored) stored.lastError = bot.lastError; persistSoon(); throw error;
    } finally { bot.syncing = false; }
  }

  function startBot(stored) {
    let token;
    try { token = decrypt(stored.token); } catch { stored.lastError = 'Token 解密失败，请重新连接'; return; }
    const bot = { id: String(stored.id), telegramId: stored.telegramId, username: stored.username, firstName: stored.firstName, token, offset: Number(stored.offset || 0), syncing: false, timer: null, lastSyncAt: stored.lastSyncAt || null, lastError: stored.lastError || '', connectedAt: stored.connectedAt, ruleCooldown: new Map(), forwardCooldown: new Map() };
    bots.set(bot.id, bot); bot.timer = setInterval(() => syncBot(bot).catch(() => {}), 2500); syncBot(bot).catch(() => {});
  }

  function stopBot(id) { const bot = bots.get(String(id)); if (bot?.timer) clearInterval(bot.timer); bots.delete(String(id)); }

  async function runBroadcast(job) {
    const bot = bots.get(String(job.botId));
    if (!bot) throw new Error('机器人未连接');
    const direct = job.type === 'subscription';
    job.state = 'running'; job.startedAt ||= now(); await persistNow();
    for (const chatId of job.chatIds) {
      if (job.cancelled || job.state==='pausing') break;
      if (job.results.some(r=>String(r.chatId)===String(chatId))) continue;
      const chat = getChat(bot.id, chatId);
      const result = {chatId:String(chatId),title:chat?.title||String(chatId)};
      let sending = false;
      try {
        if (direct) {
          await syncBot(bot);
          if (bot.syncing || bot.backlog) {
            if (!job.cancelled && job.state!=='pausing') { job.state='queued'; await persistNow(); return; }
            break;
          }
          if (!isSubscriber(chat)) { job.results.push({...result,state:'skipped',error:'订阅已取消或已屏蔽'}); continue; }
        } else if (!isGroup(chat) || (job.requireAuthorization && !chat.authorized) || !canPost(chat,await telegram(bot,'getChatMember',{chat_id:chat.id,user_id:bot.telegramId}))) {
          job.results.push({...result,state:'skipped',error:'目标未授权或机器人无法发言'}); continue;
        }
        if (job.cancelled || job.state==='pausing') break;
        job.inFlight = String(chatId); await persistNow();
        if (job.cancelled || job.state==='pausing') break;
        if (direct && !isSubscriber(chat)) { job.results.push({...result,state:'skipped',error:'订阅已取消或已屏蔽'}); continue; }
        sending = true;
        await sendMessage(bot,chat,direct?`${job.text}\n\n退订：/stop`:job.text,{allowPrivate:direct});
        job.results.push({...result,state:'sent'});
      } catch (e) {
        if (e.code===429) {
          job.notBefore = e.retryAt || (Date.now()+30000);
          if (job.state!=='pausing' && !job.cancelled) job.state='queued';
        } else if (!sending && direct && e.code!==403) {
          job.notBefore = Date.now()+15000;
          if (job.state!=='pausing' && !job.cancelled) job.state='queued';
        } else {
          if (direct && e.code===403) chat.subscribed = false;
          job.results.push({...result,state:sending&&(e.code===0||e.code>=500)?'unknown':'failed',error:e.message||'发送失败'});
        }
      } finally { job.inFlight=null; job.completed=job.results.length; await persistNow(); }
      if (job.state==='queued') return;
      if (!job.cancelled && job.completed < job.total) await new Promise(resolve => setTimeout(resolve, Math.max(800, Math.min(10_000, Number(job.delayMs) || 1200))));
    }
    job.state = job.cancelled?'cancelled':job.state==='pausing'?'paused':'completed';
    if(job.state!=='paused')job.finishedAt=now();
    if(job.repeat && job.state==='completed'){
      const last=Date.parse(job.scheduleAt||job.startedAt), day=86400000;
      job.history=[...job.results.map(result=>({...result,at:job.finishedAt})),...(job.history||[])].slice(0,300);
      job.scheduleAt=new Date(last+(Math.floor(Math.max(0,Date.now()-last)/day)+1)*day).toISOString();
      Object.assign(job,{state:'queued',results:[],completed:0,startedAt:null,finishedAt:null});
    }
    await persistNow();
  }

  function scheduleJobs() {
    for (const job of state.jobs.slice().reverse()) {
      if (job.state!=='queued' || job.notBefore>Date.now() || (job.scheduleAt && Date.parse(job.scheduleAt)>Date.now()) || runningBots.has(job.botId)) continue;
      runningBots.add(job.botId);
      runBroadcast(job).catch(error=>{ job.state='failed'; job.error=error.message; persistSoon(); }).finally(()=>runningBots.delete(job.botId));
    }
  }

  function addResource(input) {
    const item = { id: String(nextResourceId++), name: String(input.name || '').trim(), handle: String(input.handle || '').trim(), kind: input.kind === '频道' ? '频道' : '群组', visibility: input.visibility === '私有' ? '私有' : '公开', link: String(input.link || '').trim(), description: String(input.description || '').trim(), authorized: Boolean(input.authorized), status: input.status || '待确认', botId: input.botId ? String(input.botId) : '', chatId: input.chatId ? String(input.chatId) : '', createdAt: now() };
    if (!item.name) throw new Error('资源名称不能为空');
    state.resources.unshift(item); persistSoon(); return item;
  }

  await ensureStorage();
  const recoveredGroups = recoverPublications(state.publicationRuns);
  const recoveredBulk = recoverBulkRuns(state.bulkRuns);
  if (recoverPublications(state.noticeRuns) || recoveredGroups || recoveredBulk) await persistNow();
  let qr;
  async function qrService() {
    return qr ??= telegramQrProtocol().then(protocol=>qrLogins({
      protocol,
      connect:async credentials=>(await makeUserClient('',credentials)).client,
      render:value=>QRCode.toDataURL(value,{width:280,margin:4,errorCorrectionLevel:'M'}),
      save:(client,user)=>saveUserAccount({client},user),
    }));
  }
  const operate = communityCommands({state,getBot:id=>bots.get(id),getChat,telegram,persist:persistNow});
  const findAccount = id => state.userAccounts.find(row => row.id === id);
  const tasks = engagementTasks({ rows: state.engagementTasks, persist: persistNow, ready: aiReady, observe: observation.snapshot, readContext: taskContext, deliver: sendTaskDraft, deliveryInfo: taskDeliveryInfo, generate: personaGeneration,
    findAccount(id) { const account = findAccount(id); return account && { id, persona: account.persona, connected: userClients.has(id) }; },
    activity(groupId, at) {
      const sources = state.chats.filter(chat => chat.id === groupId && chat.authorized && bots.has(chat.botId));
      if (!sources.length) return null;
      const counts = new Map(sources.map(chat => [chat.botId, 0]));
      for (const event of state.communityEvents) if (event.chatId === groupId && event.kind === 'message' && event.time >= at - 900_000 && counts.has(event.botId)) counts.set(event.botId, counts.get(event.botId) + 1);
      return Math.max(...counts.values());
    },
  });
  const snapshots = new WeakMap();
  const syncingTaskGroups = new WeakMap();
  async function taskGroups(account, force = false) {
    if (!account) throw new AccountError(404, '执行账号不存在');
    const client = userClients.get(account.id), cached = client && snapshots.get(client);
    if (client && syncingTaskGroups.has(client)) return syncingTaskGroups.get(client);
    if (!force && cached && cached.expires > Date.now()) return cached;
    const sync = userRequest(account, async client => {
      const groups = new Map();
      let truncated = false;
      for (const folder of [0, 1]) {
        let cursor = '';
        for (let i = 0; i < 5; i++) {
          const page = await personalDialogs(client, folder, cursor, { managedOnly: true });
          for (const row of page.dialogs) if (row.type === 'group') groups.set(row.id, row);
          cursor = page.nextCursor;
          if (!cursor) break;
        }
        truncated ||= Boolean(cursor);
      }
      const snapshot = { groups: [...groups.values()], truncated, expires: Date.now() + 3 * 60_000 };
      snapshots.set(client, snapshot);
      return snapshot;
    }, 'taskGroups', userReadTimeout);
    if (client) syncingTaskGroups.set(client, sync);
    try { return await sync; }
    finally { if (client) syncingTaskGroups.delete(client); }
  }
  async function taskTargets(ids, { refresh = false, includeAll = false, allowMany = includeAll } = {}) {
    const accountIds = taskAccounts(ids, allowMany);
    const results = await Promise.all(accountIds.map(id => taskGroups(findAccount(id), refresh)));
    const lists = results.map(row => row.groups);
    return { groups: includeAll ? groupsWithAccounts(accountIds, lists) : commonGroups(lists), truncated: results.some(row => row.truncated) };
  }
  async function taskContext(row, accountId, targetId) {
    const account = findAccount(accountId);
    const client = account && userClients.get(accountId);
    if (!client) throw new AccountError(409, '执行账号未连接');
    try { requireEngagementGroup(client, row.groupId); }
    catch (error) {
      if (!(error instanceof AccountError) || error.status !== 404) throw error;
      await taskGroups(account, true);
    }
    const recent = await userRequest(account, async client => {
      const peer = requireEngagementGroup(client, row.groupId);
      const history = await client.getMessages(peer, { limit: 24 });
      if (!targetId || history.some(message => message?.id === targetId)) return history.filter(Boolean);
      const [target] = await client.getMessages(peer, { ids: [targetId] });
      return [...history.filter(Boolean), ...(target ? [target] : [])];
    }, 'engagement-context', userReadTimeout);
    const messages = engagementContext(recent, new Set(state.userAccounts.map(item => item.userId)), {
      afterReply: row.lastContextReplyId, targetId,
    });
    return { title: row.title, messages, targetId };
  }
  async function sendTaskDraft(row, draft, text) {
    const account = findAccount(draft.accountId);
    const prior = state.publicationRuns.find(run => run.id === draft.id && run.accountId === draft.accountId);
    if (prior) return { status: prior.results[0]?.status || 'unknown', error: prior.results[0]?.error || prior.error };
    const client = account && userClients.get(account.id);
    if (!client) throw new AccountError(409, '草稿的执行账号未连接');
    try { requireEngagementGroup(client, row.groupId); }
    catch {
      await taskGroups(account, true);
      requireEngagementGroup(client, row.groupId);
    }
    const label = accountPersona(account.persona).alias || account.firstName || account.username || account.userId;
    const input = { ids: [row.groupId], nonce: draft.id, text, title: row.name, source: 'assistant' };
    const result = await recordPublication(state.publicationRuns, persistNow, { id: account.id, label }, input,
      onProgress => userRequest(account, (client, onError) => personalPublication(client, input, onError, { onProgress, replyTo: draft.replyTo, requireReceipt: true }), 'publications'),
      { engagementTaskId: row.id });
    return { status: result.results[0]?.status || 'unknown', error: result.results[0]?.error || result.error };
  }
  function taskDeliveryInfo(task, date) {
    const matchesLegacy = (row, run) => row.name === run.title && row.groupId === run.results[0]?.id && row.accountIds.includes(run.accountId);
    const runs = state.publicationRuns.filter(run => run.engagementTaskId === task.id ||
      (!run.engagementTaskId && run.source === 'assistant' && run.results.length === 1 && matchesLegacy(task, run)
        && state.engagementTasks.filter(row => matchesLegacy(row, run)).length === 1));
    const last = runs.find(run => run.state !== 'running');
    return {
      missingToday: runs.filter(run => {
        const finished = Date.parse(run.finishedAt);
        return run.results[0]?.missingReceipt && Number.isFinite(finished) &&
          new Date(finished + 8 * 60 * 60_000).toISOString().slice(0, 10) === date;
      }).length,
      lastDelivery: last?.results[0],
    };
  }
  for (const stored of state.bots) startBot(stored);
  setInterval(scheduleJobs, 1000);
  setInterval(() => { void tasks.tick().catch(error => console.error('Engagement scheduler:', error.message)); }, 30_000);
  setInterval(() => {
    for (const pending of pendingLogins.values()) if (!pending.busy && pending.expiresAt < Date.now()) void discardLogin(pending);
    for (const [phone, nextAt] of codeRequests) if (nextAt < Date.now()) codeRequests.delete(phone);
  }, 60_000);
  async function handle(req, res) {
    if (!originAllowed(req)) return json(res, 403, { error: '仅允许配置的内网来源访问此服务' });
    const url = new URL(req.url, `http://${host}:${port}`);
    try {
      const isPersonal = url.pathname.startsWith('/api/user-accounts');
      const isSessionImport = url.pathname === '/api/user-accounts/import-session' && req.method === 'POST';
      if (isPersonal && (!isLoopbackRequest(req) || req.headers['sec-fetch-site'] === 'cross-site')) return json(res, 403, { error: '请从本机 127.0.0.1 或 localhost 打开个人账号工作台' });
      if (isPersonal && !isSessionImport && ['POST', 'PATCH'].includes(req.method) && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: '请求必须使用 JSON 格式' });
      if (req.method === 'GET' && url.pathname === '/api/user-accounts/import-session') {
        if (!sessionImport) return json(res, 200, { job: null });
        const { id, total, running, results, error } = sessionImport;
        const after = url.searchParams.get('id') === id ? Math.max(0, Number(url.searchParams.get('after')) || 0) : 0;
        return json(res, 200, { job: { id, total, running, error, results: results.slice(after) } });
      }
      if (isSessionImport) {
        const contentType = req.headers['content-type'] || '';
        const selection = /^multipart\/form-data(?:\s*;|$)/i.test(contentType);
        if (!selection && contentType !== 'application/octet-stream') return json(res, 415, { error: '请选择会话文件、文件夹或 ZIP 上传' });
        const limit = selection ? sessionFormLimit : sessionUploadLimit;
        if (Number(req.headers['content-length']) > limit) return json(res, 413, { error: '会话上传超过允许的大小' });
        if (uploadingSessions || sessionImport?.running) return json(res, 409, { error: '已有一批会话正在导入，请等待完成' });
        const credentials = telegramCredentials();
        uploadingSessions = true;
        try {
          const bytes = await readRequestBody(req, limit);
          const sessions = selection ? await readSessionSelection(bytes, contentType) : await readSessionUpload(bytes);
          sessionImport = { id: crypto.randomUUID(), total: sessions.length, running: true, results: [] };
          void processSessionImport(sessionImport, sessions, credentials);
          return json(res, 202, { id: sessionImport.id });
        } finally {
          uploadingSessions = false;
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { ok: true, host, port, bots: bots.size, jobs: state.jobs.length });
      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, { bots: [...bots.values()].map(publicBot), chats: state.chats, messages: state.messages.slice(0, 500), rules: state.rules, forwardRules: state.forwardRules, resources: state.resources, jobs: state.jobs.map(publicJob), logs: state.logs.slice(0, 100), bulkHistory: bulkHistory().slice(0, 500).map(bulkHistorySummary), ai: publicAI(), community:isLoopbackRequest(req)?communitySnapshot(state):null });
      if (req.method === 'GET' && url.pathname === '/api/bots') return json(res, 200, [...bots.values()].map(publicBot));
      if (req.method === 'GET' && url.pathname === '/api/user-accounts') {
        return json(res, 200, { ...publicTelegramConfig(), aiReady: aiReady(), accounts: publicUserAccounts() });
      }
      if (req.method === 'POST' && url.pathname === '/api/user-accounts/batch-login') {
        const input = await body(req);
        const ids = Array.isArray(input?.accountIds) ? new Set(input.accountIds.map(String)) : null;
        const targets = state.userAccounts.filter(a => (!ids || !ids.size || ids.has(a.id)) && !userClients.has(a.id));
        const results = [];
        await runConcurrent(targets, 10, async account => {
          try {
            const updated = await restoreUserAccount(account);
            results.push({ id: account.id, ok: true, account: updated });
          } catch (error) {
            results.push({ id: account.id, ok: false, error: error.message });
          }
        });
        return json(res, 200, {
          total: targets.length,
          connected: results.filter(r => r.ok).length,
          failed: results.filter(r => !r.ok).length,
          results,
          accounts: publicUserAccounts(),
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/user-accounts/batch-offline') {
        const input = await body(req);
        const ids = Array.isArray(input?.accountIds) ? new Set(input.accountIds.map(String)) : null;
        const targets = state.userAccounts.filter(a => (!ids || !ids.size || ids.has(a.id)) && userClients.has(a.id));
        const results = [];
        for (const account of targets) {
          if (userRequests.get(account.id)?.busy || restoringUsers.has(account.id)) {
            results.push({ id: account.id, ok: false, error: '账号有请求正在处理' });
            continue;
          }
          const client = userClients.get(account.id);
          userClients.delete(account.id);
          userConnectionState.set(account.id, 'offline');
          await disconnectUserClient(client);
          results.push({ id: account.id, ok: true });
        }
        return json(res, 200, {
          total: targets.length,
          disconnected: results.filter(r => r.ok).length,
          skipped: results.filter(r => !r.ok).length,
          results,
          accounts: publicUserAccounts(),
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/user-accounts/bulk-invite') {
        return json(res, 200, bulkInvite.state());
      }
      if (req.method === 'POST' && url.pathname === '/api/user-accounts/bulk-invite/start') {
        const input = await body(req, 512_000);
        const ids = Array.isArray(input?.accountIds) ? input.accountIds.map(String) : [];
        const selectedAccounts = ids
          .map(id => state.userAccounts.find(a => a.id === id))
          .filter(a => a && userClients.has(a.id));
        const status = await bulkInvite.start({
          accounts: selectedAccounts,
          usersText: input?.usersText,
          groupsText: input?.groupsText,
          config: input?.config,
        });
        return json(res, 202, status);
      }
      if (req.method === 'POST' && url.pathname === '/api/user-accounts/bulk-invite/stop') {
        return json(res, 200, { stopped: bulkInvite.stop(), state: bulkInvite.state() });
      }
      if (req.method === 'GET' && url.pathname === '/api/user-accounts/bulk-dm') {
        return json(res, 200, bulkDm.state());
      }
      if (req.method === 'POST' && url.pathname === '/api/user-accounts/bulk-dm/start') {
        const input = await body(req, 10_000_000);
        const ids = Array.isArray(input?.accountIds) ? input.accountIds.map(String) : [];
        const selectedAccounts = ids
          .map(id => state.userAccounts.find(a => a.id === id))
          .filter(a => a && userClients.has(a.id));
        const status = await bulkDm.start({
          accounts: selectedAccounts,
          usersText: input?.usersText,
          messages: input?.messages,
          config: input?.config,
        });
        return json(res, 202, status);
      }
      if (req.method === 'POST' && url.pathname === '/api/user-accounts/bulk-dm/stop') {
        return json(res, 200, { stopped: bulkDm.stop(), state: bulkDm.state() });
      }
      if (req.method === 'GET' && url.pathname === '/api/user-accounts/bulk-history') {
        const id = url.searchParams.get('id');
        const run = state.bulkRuns.find(item => item.id === id) || bulkHistory().find(item => item.id === id);
        if (!run) throw new AccountError(404, '未找到该执行记录');
        return json(res, 200, { run });
      }
      if (req.method === 'GET' && url.pathname === '/api/user-accounts/notice-history') {
        const runs = state.noticeRuns.map(run => ({ id:run.id, name:run.title, account:run.account, accountId:run.accountId, at:Date.parse(run.startedAt), mode:run.mode, count:run.results.length, results:run.results, error:run.error, state:run.state === 'running' ? 'running' : 'finished' }));
        return json(res,200,{runs});
      }
      if (req.method === 'GET' && url.pathname === '/api/user-accounts/publication-history') {
        const runs = url.searchParams.get('includeNotices') === '1'
          ? personalExecutionHistory(state.publicationRuns, state.noticeRuns, state.browserData['tg-notice-runs-v1'])
          : publicationHistory(state.publicationRuns);
        return json(res, 200, { runs });
      }
      if (url.pathname === '/api/user-accounts/engagement-tasks') {
        if (req.method === 'GET') return json(res, 200, { tasks: tasks.list(), aiReady: aiReady(), tones: tonePresets });
        if (req.method === 'POST') {
          const input = engagementTaskInput(await body(req, 30_000));
          const { groups } = await taskTargets(input.accountIds);
          const group = groups.find(item => item.id === input.groupId);
          if (!group) throw new AccountError(403, '目标群不在所选账号的共同群组中');
          return json(res, 201, { task: await tasks.save(null, input, group) });
        }
      }
      if (url.pathname === '/api/user-accounts/engagement-tasks/batch' && req.method === 'POST') {
        const payload = await body(req, 30_000);
        const groupIds = payload?.groupIds;
        if (!Array.isArray(groupIds) || !groupIds.length || new Set(groupIds).size !== groupIds.length ||
            groupIds.some(id => typeof id !== 'string' || !/^-[1-9]\d{0,19}$/.test(id))) {
          throw new AccountError(400, '请选择至少一个不同的目标群');
        }
        if (typeof payload.requestId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(payload.requestId)) {
          throw new AccountError(400, '请重新打开表单后保存批量审核任务');
        }
        const template = engagementTaskInput({ ...payload, automatic: true, groupId: groupIds[0] }, true);
        const { groups } = await taskTargets(template.accountIds, { includeAll: true });
        const availableGroups = new Map(groups.map(group => [group.id, group]));
        const entries = groupIds.map(groupId => {
          const group = availableGroups.get(groupId);
          if (!group) throw new AccountError(403, '有目标群已不可用，请同步群组后重新选择');
          const { accountIds } = group;
          const byAccount = settings => Object.fromEntries(Object.entries(settings).filter(([id]) => accountIds.includes(id)));
          return { group, input: { ...template, groupId, accountIds, tones: byAccount(template.tones), expertise: byAccount(template.expertise) } };
        });
        return json(res, 201, { tasks: await tasks.saveForReview(entries, payload.requestId) });
      }
      if (url.pathname === '/api/user-accounts/engagement-task-groups' && req.method === 'POST') {
        const input = await body(req, 30_000);
        return json(res, 200, await taskTargets(input?.accountIds, { refresh: input?.refresh === true, includeAll: input?.includeAll === true }));
      }
      const taskMatch = url.pathname.match(/^\/api\/user-accounts\/engagement-tasks\/([\w-]{1,80})$/);
      if (taskMatch && ['PATCH', 'POST'].includes(req.method)) {
        const id = taskMatch[1], payload = await body(req, 30_000);
        if (req.method === 'PATCH') {
          const current = tasks.get(id);
          const input = engagementTaskInput(payload, current.reviewOnly === true);
          const { groups } = await taskTargets(input.accountIds, { allowMany: current.reviewOnly === true });
          const group = groups.find(row => row.id === input.groupId);
          if (!group) throw new AccountError(403, '目标群不在所选账号的共同群组中');
          return json(res, 200, { task: await tasks.save(id, input, group) });
        }
        if (payload?.action === 'generate') return json(res, 200, { task: await tasks.run(id, true) });
        if (payload?.action === 'regenerate' && typeof payload.draftId === 'string' && payload.draftId) {
          return json(res, 200, { task: await tasks.run(id, true, payload.draftId) });
        }
        if (payload?.action === 'publish') return json(res, 200, { outcome: await tasks.publish(id, payload.draftId, payload.text, sendTaskDraft) });
        return json(res, 200, { task: await tasks.change(id, payload?.action) });
      }
      if (req.method === 'POST' && url.pathname === '/api/user-accounts/credentials') {
        await saveTelegramCredentials(await body(req));
        return json(res, 200, publicTelegramConfig());
      }
      if (req.method === 'GET' && url.pathname === '/api/jobs') return json(res, 200, state.jobs.map(publicJob));
      if (req.method === 'GET' && url.pathname === '/api/rules') return json(res, 200, state.rules);
      if (req.method === 'GET' && url.pathname === '/api/resources') return json(res, 200, state.resources);
      if (req.method === 'GET' && url.pathname === '/api/logs') return json(res, 200, state.logs.slice(0, 200));
      if (req.method === 'GET' && url.pathname === '/api/ai/config') return json(res, 200, publicAI());
      if (url.pathname.startsWith('/api/community/')) {
        if (!isLoopbackRequest(req)) return json(res,403,{error:'请在运行工作台的电脑上管理群组和任务'});
        if (req.method!=='POST' || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')) return json(res,415,{error:'需要 JSON 请求'});
        const action=url.pathname.slice('/api/community/'.length), input=await body(req);
        if (!input || typeof input!=='object' || Array.isArray(input)) throw new CommunityError('请求必须为对象');
        if (action==='job-action') {
          const {ids,mode}=input;
          if (!Array.isArray(ids) || !ids.length || ids.length>100 || !['pause','resume','cancel','archive'].includes(mode)) throw new CommunityError('请选择任务和操作');
          for(const j of state.jobs.filter(j=>ids.includes(j.id))){
            if(mode==='pause' && ['queued','running'].includes(j.state))j.state=j.state==='running'?'pausing':'paused';
            if(mode==='resume' && j.state==='paused')j.state='queued';
            if(mode==='cancel' && ['queued','running','pausing','paused'].includes(j.state)){
              j.cancelled=true;
              if(!['running','pausing'].includes(j.state)){j.state='cancelled'; j.finishedAt=now();}
            }
            if(mode==='archive' && ['completed','cancelled','failed','paused','queued'].includes(j.state)){j.state='archived';j.finishedAt ||= now();}
          }
          await persistNow(); return json(res,200,{ok:true});
        }
        if(action==='job'){
          const {type,botId,chatIds,name,text,scheduleAt}=input, bot=bots.get(String(botId));
          const targets=Array.isArray(chatIds)?[...new Set(chatIds.map(String))]:[];
          if(!bot||!['group-broadcast','subscription','topic'].includes(type))throw new CommunityError('请选择执行机器人和任务类型');
          if(typeof name!=='string'||!name.trim()||name.trim().length>80||typeof text!=='string'||!text.trim()||text.length>3500)throw new CommunityError('请输入任务名称和消息内容');
          if (type === 'subscription') {
            const subscribers = new Set(state.chats.filter(chat => String(chat.botId) === bot.id && isSubscriber(chat)).map(chat => String(chat.id)));
            if (!targets.length || targets.some(id => !subscribers.has(id))) throw new CommunityError('请选择已订阅此机器人的收件人', 409);
          } else if (!targets.length || targets.length > 100 || targets.some(id => {
            const chat = getChat(bot.id, id);
            return !isGroup(chat) || !chat.authorized || !chat.posting;
          })) throw new CommunityError('请选择 1 到 100 个已授权目标', 409);
          if(scheduleAt!=null&&(!Number.isFinite(Date.parse(scheduleAt))||Date.parse(scheduleAt)<Date.now()-60000||Date.parse(scheduleAt)>Date.now()+366*86400000))throw new CommunityError('请选择未来一年内的发送时间');
          let job=input.id==null?null:state.jobs.find(j=>j.id===input.id);
          if(input.id!=null&&(!job||job.startedAt||!['queued','paused'].includes(job.state)||job.botId!==bot.id||job.type!==type))throw new CommunityError('已开始的任务不能编辑',409);
          const fields={botId:bot.id,type,name:name.trim(),text:text.trim(),chatIds:targets,delayMs:3000,total:targets.length,completed:0,results:[],scheduleAt:scheduleAt||null,repeat:type==='topic'&&input.repeat===true,requireAuthorization:true};
          if(job)Object.assign(job,fields);
          else{job={...fields,id:String(nextJobId++),state:'queued',createdAt:now(),cancelled:false};state.jobs.unshift(job);}
          await persistNow();return json(res,202,publicJob(job));
        }
        return json(res,200,await operate(action,input));
      }

      const qrPath = url.pathname.match(/^\/api\/user-accounts\/qr(?:\/([\w-]{36})(\/password)?)?$/);
      if (qrPath) {
        res.setHeader('Cross-Origin-Resource-Policy','same-origin');
        if (req.headers['sec-fetch-site']==='cross-site') return json(res,403,{error:'仅允许从本机工作台发起扫码登录'});
        const [,id,password] = qrPath;
        if (req.method==='POST' && !id) {
          const credentials = telegramCredentials();
          return json(res,202,(await qrService()).start(credentials));
        }
        if (req.method==='GET' && id && !password) return json(res,200,(await qrService()).status(id));
        if (req.method==='DELETE' && id && !password) {
          if (qr) (await qr).cancel(id);
          return json(res,200,{ok:true});
        }
        if (req.method==='POST' && id && password) return json(res,200,await (await qrService()).password(id,(await body(req))?.password));
        return json(res,405,{error:'扫码登录操作不支持此请求方式'});
      }

      if (req.method === 'POST' && url.pathname === '/api/user-accounts/login') {
        const input = await body(req);
        const phone = String(input?.phone || '').trim();
        if (!/^\+[1-9]\d{7,14}$/.test(phone)) return json(res, 400, { error: '手机号请使用国际格式，例如 +14155550123' });
        const credentials = telegramCredentials();
        if (state.userAccounts.some(account => account.phone === phone && userClients.has(account.id))) return json(res, 409, { error: '这个手机号的 Telegram 账号已连接' });
        const requestKey = input.requestKey;
        if (requestKey !== undefined && (typeof requestKey !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(requestKey))) {
          return json(res, 400, { error: '登录请求标识无效，请重新打开登录窗口' });
        }
        for (const pending of pendingLogins.values()) {
          if (pending.phone !== phone) continue;
          if (pending.busy) throw new AccountError(409, '这个手机号正在验证，请稍后再试');
          if (pending.failure || pending.expiresAt <= Date.now()) { void discardLogin(pending); continue; }
          if (requestKey && pending.requestKey === requestKey) {
            if (input.background !== true && pending.ready) await pending.ready;
            return json(res, pending.ready ? 202 : 200, phoneLoginStatus(pending, true));
          }
          throw new AccountError(409, '该号码已有验证码请求，请在原浏览器标签页继续，或等本次请求过期后再申请');
        }
        const nextAt = codeRequests.get(phone) || 0;
        if (nextAt > Date.now()) return json(res, 429, { error: `请在 ${Math.ceil((nextAt - Date.now()) / 1000)} 秒后再发验证码` });
        if (pendingLogins.size >= 8 || codeRequests.size >= 20) return json(res, 429, { error: '登录请求过多，请稍后再试' });
        codeRequests.set(phone, Date.now() + 60_000);
        const pending = { id: crypto.randomUUID(), credentials, phone, requestKey, expiresAt: Date.now() + 300_000, attempts: 0, stage: 'connecting' };
        pendingLogins.set(pending.id, pending);
        pending.ready = (async () => {
          try {
            const { client } = await makeUserClient('', credentials);
            pending.client = client;
            pending.stage = 'requesting';
            Object.assign(pending, await requestPhoneCode(client, phone, credentials));
            pending.stage = 'code';
            pending.expiresAt = Date.now() + 300_000;
          } catch (error) {
            codeRequests.set(phone, Math.max(codeRequests.get(phone) || 0, Date.now() + floodSeconds(error) * 1000));
            pending.failure = tgAccountError(error);
            pending.stage = 'failed';
            void disconnectUserClient(pending.client);
          } finally { delete pending.ready; }
        })();
        if (input.background === true) return json(res, 202, phoneLoginStatus(pending));
        await pending.ready;
        return json(res, 200, phoneLoginStatus(pending));
      }

      const phoneStatus = url.pathname.match(/^\/api\/user-accounts\/login\/([\w-]{36})\/status$/);
      const cancelCode = url.pathname.match(/^\/api\/user-accounts\/login\/([\w-]{36})\/cancel$/);
      if (req.method === 'POST' && cancelCode) {
        const pending = pendingLogins.get(cancelCode[1]);
        if (pending) {
          try { await cancelPhoneCode(pending); }
          catch (error) {
            const wait = floodSeconds(error);
            if (wait) codeRequests.set(pending.phone, Math.max(codeRequests.get(pending.phone) || 0, Date.now() + wait * 1000));
            throw error;
          }
          await discardLogin(pending);
        }
        return json(res, 200, { cancelled: true });
      }
      if (req.method === 'GET' && phoneStatus) {
        const pending = requirePendingLogin(phoneStatus[1]);
        return json(res, 200, phoneLoginStatus(pending));
      }

      const userLoginMatch = url.pathname.match(/^\/api\/user-accounts\/login\/([\w-]+)\/(code|password)$/);
      if (req.method === 'POST' && userLoginMatch) {
        const input = await body(req);
        const pending = requirePendingLogin(userLoginMatch[1]);
        const { apiId, apiHash } = pending.credentials;
        const stage = userLoginMatch[2];
        if (stage !== pending.stage) return json(res, 409, { error: '当前登录步骤已变更，请按页面提示继续' });
        const value = stage === 'code' ? String(input?.code || '').replace(/\s/g, '') : input?.password;
        if (stage === 'code' && !/^\d{4,8}$/.test(value)) return json(res, 400, { error: '请输入 Telegram 发来的数字验证码' });
        if (stage === 'password' && (typeof value !== 'string' || !value || value.length > 512)) return json(res, 400, { error: '请输入有效的两步验证密码' });
        pending.busy = true;
        pending.attempts += 1;
        try {
          if (stage === 'code') {
            const { Api } = await import('teleproto');
            const auth = await pending.client.invoke(new Api.auth.SignIn({ phoneNumber: pending.phone, phoneCodeHash: pending.phoneCodeHash, phoneCode: value }));
            if (auth.className === 'auth.AuthorizationSignUpRequired') {
              await discardLogin(pending);
              throw new AccountError(400, '此手机号尚未注册，请先在 Telegram 注册');
            }
          } else {
            await pending.client.signInWithPassword({ apiId, apiHash }, { password: async () => value, onError: error => { throw error; } });
          }
          const account = await saveUserAccount(pending);
          return json(res, 201, { account });
        } catch (error) {
          if (stage === 'code' && error.errorMessage === 'SESSION_PASSWORD_NEEDED') {
            pending.stage = 'password';
            pending.attempts = 0;
            return json(res, 200, { requiresPassword: true });
          }
          const seconds = floodSeconds(error);
          if (seconds > 0) codeRequests.set(pending.phone, Math.max(codeRequests.get(pending.phone) || 0, Date.now() + seconds * 1000));
          if (pendingLogins.has(pending.id) && (pending.attempts >= 5 || seconds > 0 || error.errorMessage === 'PHONE_CODE_EXPIRED')) await discardLogin(pending);
          throw tgAccountError(error);
        } finally {
          pending.busy = false;
        }
      }

      if (req.method === 'POST' && url.pathname === '/api/user-accounts/batch-modules') {
        const input = await body(req);
        const ids = Array.isArray(input?.accountIds) ? new Set(input.accountIds.map(String)) : new Set();
        const modules = normalizeAccountModules(input?.modules ?? [], true);
        const mode = ['set', 'add', 'remove'].includes(input?.mode) ? input.mode : 'set';
        const updated = [];
        for (const account of state.userAccounts) {
          if (!ids.has(account.id)) continue;
          const current = new Set(normalizeAccountModules(account.modules));
          if (mode === 'set') account.modules = modules;
          else if (mode === 'add') account.modules = normalizeAccountModules([...current, ...modules]);
          else account.modules = normalizeAccountModules([...current].filter(m => !modules.includes(m)));
          updated.push(publicUserAccount(account));
        }
        await persistNow();
        return json(res, 200, { accounts: updated });
      }
      if (req.method === 'POST' && url.pathname === '/api/user-accounts/clear-issues') {
        const input = await body(req);
        const ids = Array.isArray(input?.accountIds) ? new Set(input.accountIds.map(String)) : new Set();
        const targetModule = typeof input?.module === 'string' && Object.hasOwn(ACCOUNT_ISSUE_SCOPES, input.module) ? input.module : '';
        const updated = [];
        for (const account of state.userAccounts) {
          if (!ids.has(account.id)) continue;
          if (!targetModule) {
            account.issues = {};
          } else {
            const next = { ...normalizeAccountIssues(account.issues) };
            delete next[targetModule];
            account.issues = next;
          }
          updated.push(publicUserAccount(account));
        }
        await persistNow();
        return json(res, 200, { accounts: updated });
      }

      const userAccountMatch = url.pathname.match(/^\/api\/user-accounts\/([\w-]+)(?:\/(profile|persona|modules|issues|draft|group-engagement|dialogs|group-members|group-speakers|history|peer-profile|image|send|reconnect|publication-groups|publications|notice-dialogs|notice-preview|notices|groups(?:\/(?:search|join))?))?$/);
      if (userAccountMatch) {
        const [, accountId, action] = userAccountMatch;
        const account = state.userAccounts.find(item => item.id === accountId);
        if (!account) return json(res, 404, { error: '个人账号不存在' });
        if (req.method === 'POST' && action === 'reconnect') return json(res, 200, { account: await restoreUserAccount(account) });
        if (req.method === 'POST' && action === 'publications') {
          const input = await body(req);
          const label = accountPersona(account.persona).alias || [account.firstName, account.lastName].filter(Boolean).join(' ') || account.username || account.userId;
          const result = await recordPublication(state.publicationRuns, persistNow, { id: accountId, label }, input,
            onProgress => userRequest(account, (client, onError) => personalPublication(client, input, onError, { onProgress }), action));
          return json(res, 200, result);
        }
        if (req.method === 'POST' && ['notice-preview', 'notices'].includes(action)) {
          const input = await body(req, 740_000);
          const options = { notice: true, preview: action === 'notice-preview' };
          const send = onProgress => userRequest(account, (client, onError) => personalPublication(client, input, onError, {...options, onProgress}), action);
          const label = account.persona?.alias || account.firstName || account.username || account.userId;
          const result = options.preview ? await send() : await recordPublication(state.noticeRuns, persistNow, {id:account.id,label}, input, send, {notice:true});
          return json(res, 200, result);
        }
        if (req.method === 'GET' && action === 'image') {
          const key = url.searchParams.get('key') || '';
          if (!/^[ap]-[\d-]{1,75}$/.test(key)) throw new AccountError(400, '图片参数无效');
          const client = userClients.get(accountId);
          if (!client) throw new AccountError(409, '个人账号未连接');
          const bytes = await telegramDeadline(() => personalImage(client, key), 12_000, '图片加载超时');
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
          return res.end(bytes);
        }
        if ((req.method === 'GET' && ['dialogs', 'group-members', 'group-speakers', 'history', 'peer-profile', 'publication-groups', 'notice-dialogs'].includes(action)) || (req.method === 'POST' && action === 'send')) {
          const { searchParams } = url;
          let operation;
          if (['dialogs', 'publication-groups', 'notice-dialogs'].includes(action)) {
            const folder = searchParams.get('folder') ?? '0';
            const cursor = searchParams.get('cursor') ?? '';
            if (!/^[01]$/.test(folder) || (cursor && !/^[\da-f-]{36}$/.test(cursor))) throw new AccountError(400, '会话分页参数无效');
            operation = client => personalDialogs(client, Number(folder), cursor, { managedOnly: action === 'publication-groups', privateOnly: action === 'notice-dialogs' });
          } else {
            const peer = searchParams.get('peer') ?? '';
            if (!/^-?\d{1,20}$/.test(peer)) throw new AccountError(400, '会话参数无效');
            if (action === 'group-members') {
              const offset = searchParams.get('offset') ?? '0';
              if (!/^-\d{1,20}$/.test(peer) || !/^\d{1,10}$/.test(offset) || Number(offset) > 2147483647) throw new AccountError(400, '群成员分页参数无效');
              operation = client => personalGroupMembers(client, peer, Number(offset));
            } else if (action === 'group-speakers') {
              if (!/^-\d{1,20}$/.test(peer)) throw new AccountError(400, '群组参数无效');
              operation = client => personalGroupSpeakers(client, peer);
            } else if (action === 'peer-profile') operation = client => personalProfile(client, peer);
            else if (action === 'send') {
              const input = await body(req);
              operation = client => personalSend(client, peer, input);
            } else {
              const before = searchParams.get('before') ?? '0';
              const search = (searchParams.get('q') || '').trim();
              const pinned = searchParams.get('mode') === 'pinned';
              if (!/^\d{1,10}$/.test(before) || Number(before) > 2147483647 || search.length > 120 || (pinned && search)) throw new AccountError(400, '消息查询参数无效');
              operation = client => personalHistory(client, peer, Number(before), { search, pinned });
            }
          }
          try {
            const wait = action === 'send' ? '发送尚未确认，请先同步查看，不要重复提交' : userReadTimeout;
            const limiter = action === 'history' && searchParams.get('mode') === 'pinned' ? 'pinned' : action;
            const result = await userRequest(account, operation, limiter, wait);
            return json(res, 200, result);
          } catch (error) {
            const result = tgAccountError(error);
            const gate = userRequests.get(accountId);
            const retryAfter = Math.max(0, Math.ceil(((gate?.nextAt || 0) - Date.now()) / 1000));
            const diagnostic = action === 'send' ? { scope: result.scope, rpcCode: result.rpcCode } : {};
            return json(res, result.status, { error: result.message, ...diagnostic, retryAfter, disconnected: !userClients.has(accountId), connection: publicUserAccount(account).connection });
          }
        }
        if (req.method === 'POST' && action === 'profile') {
          const result = await userRequest(account, async client => {
            const { Api } = await import('teleproto');
            const data = await client.invoke(new Api.users.GetFullUser({ id: new Api.InputUserSelf() }));
            const me = data.users.find(user => String(user.id) === account.userId);
            if (!me) throw new AccountError(502, 'Telegram 没有返回当前账号的资料');
            saveProfile(account, me);
            account.bio = data.fullUser.about || '';
            persistSoon();
            return publicUserAccount(account);
          }, 'read', userReadTimeout);
          return json(res, 200, { account: result });
        }
        if (req.method === 'PATCH' && action === 'persona') {
          const input = await body(req);
          if (!state.userAccounts.includes(account)) throw new AccountError(404, '个人账号不存在');
          const persona = accountPersona(input, true);
          if (input.modelId) savedModel(input.modelId);
          if (input.modelId === undefined && account.persona?.modelId) persona.modelId = account.persona.modelId;
          account.persona = persona;
          await persistNow();
          return json(res, 200, { account: publicUserAccount(account) });
        }
        if (req.method === 'PATCH' && action === 'modules') {
          const input = await body(req);
          if (!state.userAccounts.includes(account)) throw new AccountError(404, '个人账号不存在');
          account.modules = normalizeAccountModules(input?.modules ?? [], true);
          await persistNow();
          return json(res, 200, { account: publicUserAccount(account) });
        }
        if (req.method === 'PATCH' && action === 'issues') {
          const input = await body(req);
          if (!state.userAccounts.includes(account)) throw new AccountError(404, '个人账号不存在');
          const scope = typeof input?.module === 'string' && Object.hasOwn(ACCOUNT_ISSUE_SCOPES, input.module) ? input.module : 'global';
          if (input?.action === 'clear') {
            if (input?.module) {
              const next = { ...normalizeAccountIssues(account.issues) };
              delete next[scope];
              account.issues = next;
            } else {
              account.issues = {};
            }
          } else {
            const next = { ...normalizeAccountIssues(account.issues) };
            next[scope] = {
              code: String(input?.code || 'MANUAL_FLAG').trim().slice(0, 80) || 'MANUAL_FLAG',
              message: String(input?.message || input?.code || '手动标记异常').trim().slice(0, 240) || '手动标记异常',
              at: now(),
            };
            account.issues = next;
          }
          await persistNow();
          return json(res, 200, { account: publicUserAccount(account) });
        }
        if (req.method === 'POST' && action === 'group-engagement') {
          const input = engagementInput(await body(req, 12_000));
          if (!state.userAccounts.includes(account)) throw new AccountError(404, '个人账号不存在');
          const client = userClients.get(accountId);
          if (!client) throw new AccountError(409, '个人账号未连接，请先重连');
          requireEngagementGroup(client, input.id);
          if (!aiReady()) throw new AccountError(409, '请先配置并启用 AI 模型');
          if (activeEngagement.has(accountId)) throw new AccountError(409, '此账号已有互动建议正在生成');
          activeEngagement.add(accountId);
          try {
            return json(res, 200, await personaGeneration(input, account.persona));
          } finally {
            activeEngagement.delete(accountId);
          }
        }
        if (req.method === 'POST' && action === 'draft') {
          const input = await body(req);
          const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
          if (!prompt || prompt.length > 4000) throw new AccountError(400, '请提供 1 到 4000 字的草稿要求');
          const { role, language, tone, guidelines } = accountPersona(account.persona);
          let text;
          try {
            text = await aiChat([
              { role: 'system', content: '你是文案助手，只生成由用户审核的草稿。遵守用户提供的写作风格，但不生成骚扰、欺骗性冒充或规避平台限制的内容。只输出草稿。' },
              { role: 'user', content: JSON.stringify({ role, language, tone, guidelines, prompt }) }
            ], account.persona?.modelId);
          } catch (error) { if (error instanceof AccountError) throw error; throw new AccountError(502, '未能生成草稿，请检查 AI 模型配置与连接'); }
          return json(res, 200, { text });
        }
        if (req.method === 'GET' && action === 'groups/search') {
          const target = searchTarget(url.searchParams.get('q'));
          const groups = await userRequest(account, async client => searchPublicGroups(client, (await import('teleproto')).Api, target), 'read', userReadTimeout);
          return json(res, 200, { groups });
        }
        if (req.method === 'POST' && action === 'groups/join') {
          const target = joinTarget(await body(req));
          const group = await userRequest(account, async client => joinPublicGroup(client, (await import('teleproto')).Api, target), 'join', '加群结果尚未确认，请先到 Telegram 核对');
          if (group.status === 'requested' || group.status === 'joined') logEvent('user-account-group', { accountId, groupId: group.id, status: group.status });
          return json(res, 200, { group });
        }
        if (req.method === 'GET' && action === 'groups') {
          const dialogs = await userRequest(account, client => client.getDialogs({ limit: 500 }), 'read', userReadTimeout);
          const groups = dialogs.flatMap(dialog => {
            const entity = dialog.entity;
            if (!entity || entity.left || entity.deactivated || entity.migratedTo) return [];
            let type = '';
            if (entity.className === 'Chat') type = 'group';
            else if (entity.className === 'Channel') type = entity.megagroup ? 'supergroup' : 'channel';
            if (!type) return [];
            return [{ id: String(entity.id), title: entity.title || '', username: entity.username || '', type, participantsCount: Number(entity.participantsCount) || null, date: Number(dialog.date) || null }];
          });
          return json(res, 200, { groups, totalDialogs: dialogs.total || dialogs.length, returned: groups.length, limit: 500 });
        }
        if (req.method === 'DELETE' && !action) {
          if (url.searchParams.get('only') === 'relogin' && publicUserAccount(account).connection !== 'relogin') {
            throw new AccountError(409, '此账号已不处于待重新登录状态，已跳过');
          }
          if (userRequests.get(accountId)?.busy || restoringUsers.has(accountId)) throw new AccountError(409, '此账号已有 Telegram 请求正在处理，请稍后断开');
          const client = userClients.get(accountId);
          userClients.delete(accountId);
          userRequests.delete(accountId);
          userConnectionState.delete(accountId);
          state.userAccounts = state.userAccounts.filter(item => item !== account);
          logEvent('user-account-disconnect', { accountId, userId: account.userId });
          await disconnectUserClient(client);
          return json(res, 200, { ok: true });
        }
      }

      if (req.method === 'POST' && url.pathname === '/api/bots') {
        const { token } = await body(req);
        if (typeof token !== 'string' || !/^\d+:[A-Za-z0-9_-]{30,}$/.test(token.trim())) return json(res, 400, { error: 'Bot Token 格式不正确' });
        const me = await telegram({ token: token.trim() }, 'getMe');
        if (state.bots.some(item => item.telegramId === me.id)) return json(res, 409, { error: `机器人 @${me.username || me.id} 已连接` });
        const stored = { id: crypto.randomUUID(), telegramId: me.id, username: me.username || '', firstName: me.first_name || '', token: encrypt(token.trim()), offset: 0, connectedAt: now(), lastSyncAt: null, lastError: '' };
        state.bots.push(stored); persistSoon(); startBot(stored); logEvent('connect', { botId: stored.id, username: stored.username }); return json(res, 201, publicBot(bots.get(stored.id)));
      }

      const botMatch = url.pathname.match(/^\/api\/bots\/([\w-]+)$/);
      if (req.method === 'DELETE' && botMatch) {
        const id = botMatch[1];
        if (!getStoredBot(id)) return json(res, 404, { error: '机器人未连接' });
        stopBot(id);
        state.bots = state.bots.filter(bot => String(bot.id) !== id);
        state.chats = state.chats.filter(chat => String(chat.botId) !== id);
        await persistNow();
        return json(res, 200, { ok: true });
      }
      const syncMatch = url.pathname.match(/^\/api\/bots\/([\w-]+)\/sync$/);
      if (req.method === 'POST' && syncMatch) { const bot = bots.get(syncMatch[1]); if (!bot) return json(res, 404, { error: '机器人未连接' }); return json(res, 200, await syncBot(bot)); }
      const chatsMatch = url.pathname.match(/^\/api\/bots\/([\w-]+)\/chats$/);
      if (req.method === 'GET' && chatsMatch) return json(res, 200, { chats: state.chats.filter(chat => String(chat.botId) === String(chatsMatch[1])).sort((a, b) => b.lastDate - a.lastDate), messages: state.messages.filter(message => String(message.botId) === String(chatsMatch[1])).slice(0, 500) });

      if (req.method === 'POST' && url.pathname === '/api/send') { const { botId, chatId, text } = await body(req); const bot = bots.get(String(botId)); const chat = getChat(botId, chatId); if (!bot || !chat) return json(res, 404, { error: '机器人或目标会话不存在' }); await sendMessage(bot, chat, text); return json(res, 200, { ok: true }); }
      if (req.method === 'POST' && url.pathname === '/api/broadcast') {
        const { botId, chatIds, text, delayMs = 1200, scheduleAt = null } = await body(req); const bot = bots.get(String(botId)); const ids = [...new Set(Array.isArray(chatIds) ? chatIds.map(String) : [])];
        if (!bot) return json(res, 404, { error: '机器人未连接' }); if (!ids.length || ids.length > 100) return json(res, 400, { error: '请选择 1 到 100 个已同步目标' }); if (typeof text !== 'string' || !text.trim() || text.length > 4096) return json(res, 400, { error: '消息不能为空且最多 4096 个字符' });
        const job = { id: String(nextJobId++), botId: String(botId), type: 'group-broadcast', text: text.trim(), chatIds: ids, delayMs, total: ids.length, completed: 0, state: 'queued', results: [], scheduleAt: scheduleAt || null, createdAt: now(), cancelled: false }; state.jobs.unshift(job); persistSoon(); scheduleJobs(); return json(res, 202, publicJob(job));
      }

      if (req.method === 'GET' && url.pathname === '/api/ai/library') {
        return json(res, 200, { profiles:modelLibrary(), keys:state.modelKeys.map(publicKey) });
      }
      if ((req.method === 'PUT' && url.pathname === '/api/ai/config') || (req.method === 'POST' && url.pathname === '/api/ai/profiles')) {
        const input = await body(req, 12_000);
        const creating = req.method === 'POST';
        const profile = creating ? { id:crypto.randomUUID(), baseUrl:'', apiKeyEnc:'' } : savedModel(input.id);
        const { baseUrl, model, enabled } = modelConfig(input, profile);
        const name = String(input.name ?? profile.name ?? (creating ? '' : '默认模型')).trim();
        if (!name || name.length > 80) throw new AccountError(400,'配置名称限 1 至 80 个字符');
        if ((enabled || creating) && (!baseUrl || !model)) throw new AccountError(400,'请填写模型地址和名称');
        const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
        const apiKeyEnc = input.clearKey ? '' : apiKey ? encrypt(apiKey) : profile.apiKeyEnc;
        Object.assign(profile, { name, baseUrl, model, enabled, apiKeyEnc, updatedAt:now() });
        if (creating) state.modelProfiles.push(profile);
        await persistNow();
        return json(res, creating ? 201 : 200, publicAI(profile));
      }
      if (req.method === 'POST' && url.pathname === '/api/ai/test') {
        const input = await body(req, 12_000);
        const profile = input.id === 'new' ? {baseUrl:'',model:''} : savedModel(input.id);
        const text = await completeModel(modelConfig(input, profile), [{ role:'user', content:'hi' }], 64);
        return json(res, 200, { ok:true, text });
      }
      if (req.method === 'POST' && url.pathname === '/api/ai/keys') {
        const input = await body(req,4096);
        const profile = savedModel(input.profileId);
        const name = String(input.name || '').trim();
        if (!name || name.length > 80) throw new AccountError(400,'请输入 1 至 80 字的 Key 名称');
        if (!profileReady(profile)) throw new AccountError(400,'请先保存并启用该模型');
        const secret = 'tgk_' + identity.id + '.' + crypto.randomBytes(32).toString('hex');
        const key = { id:crypto.randomUUID(), name, profileId:profile.id || 'default', hash:digest(secret), createdAt:now() };
        state.modelKeys.push(key);
        await persistNow();
        return json(res,201,{...publicKey(key),secret});
      }
      if (req.method === 'DELETE' && url.pathname.startsWith('/api/ai/keys/')) {
        const index = state.modelKeys.findIndex(row => row.id === url.pathname.split('/').pop());
        if (index < 0) throw new AccountError(404,'Key 不存在');
        state.modelKeys.splice(index,1);
        await persistNow();
        return json(res,200,{ok:true});
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const hash = digest((req.headers.authorization || '').slice(7));
        const key = state.modelKeys.find(row => row.hash === hash);
        if (!key) throw new AccountError(401,'模型访问 Key 无效或已撤销');
        const input = await body(req);
        const profile = savedModel(key.profileId);
        if (input.model && input.model !== profile.model) throw new AccountError(400,'Key 与请求的模型不匹配');
        if (input.stream) throw new AccountError(400,'此接口支持非流式文本请求');
        if (!Array.isArray(input.messages) || !input.messages.length || input.messages.some(m => !['system','user','assistant'].includes(m?.role) || typeof m.content !== 'string')) throw new AccountError(400,'请提供文本消息');
        const content = await aiChat(input.messages,key.profileId);
        return json(res,200,{id:'chatcmpl-'+crypto.randomUUID(),object:'chat.completion',created:Math.floor(Date.now()/1000),model:profile.model,choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}]});
      }
      if (req.method === 'PUT' && url.pathname === '/api/workspace/storage') {
        const {key, value, previous} = await body(req, 32 * 1024 * 1024);
        if (!storageKeys.includes(key) || typeof value !== 'string') throw new AccountError(400,'无效的数据字段');
        if (state.browserData[key] !== value && (state.browserData[key] ?? null) !== previous) throw new AccountError(409,'数据已在其他页面修改，请刷新后重试');
        state.browserData[key] = value;
        await persistNow();
        return json(res,200,{ok:true});
      }

      if (req.method === 'POST' && url.pathname === '/api/ai/draft') {
        const input = await body(req);
        const prompt = String(input.prompt || '').trim();
        if (!prompt || prompt.length > 4000) return json(res, 400, { error: '请提供 1 到 4000 字的内容要求' });
        const text = await aiChat([
          { role: 'system', content: '你是社群运营文案助手。只生成用于已授权 Telegram 群组、频道或已同意接收通知的用户的草稿。不要生成骚扰陌生人、批量私信、自动拉群、刷屏、规避平台限制或伪装身份的内容。输出纯文本，不要解释。' },
          { role: 'user', content: prompt }
        ]);
        return json(res, 200, { ok: true, text });
      }
      const jobMatch = url.pathname.match(/^\/api\/jobs\/([\w-]+)(?:\/(cancel|retry))?$/);
      if (req.method === 'POST' && jobMatch) { const job = state.jobs.find(item => String(item.id) === String(jobMatch[1])); if (!job) return json(res, 404, { error: '任务不存在' }); if (jobMatch[2] === 'cancel') job.cancelled = true; if (jobMatch[2] === 'retry') { job.state = 'queued'; job.cancelled = false; job.completed = 0; job.results = []; job.error = ''; job.scheduleAt = null; scheduleJobs(); } persistSoon(); return json(res, 200, publicJob(job)); }

      if (req.method === 'POST' && url.pathname === '/api/rules') {
        const fields = replyRuleFields(await body(req));
        const rule = { id: String(nextRuleId++), ...fields, createdAt: now() };
        state.rules.unshift(rule);
        persistSoon();
        return json(res, 201, rule);
      }
      const ruleMatch = url.pathname.match(/^\/api\/rules\/([\w-]+)$/);
      if (req.method === 'PATCH' && ruleMatch) {
        const rule = state.rules.find(item => String(item.id) === ruleMatch[1]);
        if (!rule) return json(res, 404, { error: '规则不存在' });
        const fields = replyRuleFields({ ...rule, ...await body(req) });
        Object.assign(rule, fields);
        delete rule.validationError;
        persistSoon();
        return json(res, 200, rule);
      }
      if (req.method === 'DELETE' && ruleMatch) { state.rules = state.rules.filter(item => String(item.id) !== String(ruleMatch[1])); persistSoon(); return json(res, 200, { ok: true }); }

      if (req.method === 'POST' && url.pathname === '/api/forward-rules') {
        const input = await body(req);
        const botId = String(input.botId || ''), sourceChatId = String(input.sourceChatId || ''), targetChatId = String(input.targetChatId || '');
        const bot = bots.get(botId), source = getChat(botId, sourceChatId), target = getChat(botId, targetChatId);
        if (!bot || !source || !target) return json(res, 400, { error: 'Choose synced chats for the same bot' });
        if (!isBroadcastTarget(source) || !isBroadcastTarget(target)) return json(res, 400, { error: 'Source and target must be synced groups or channels' });
        if (sourceChatId === targetChatId) return json(res, 400, { error: 'Source and target must differ' });
        const pattern = String(input.pattern || '').trim();
        const matchType = input.matchType === 'regex' ? 'regex' : 'contains';
        if (pattern.length > 200) return json(res, 400, { error: 'Pattern is limited to 200 characters' });
        if (matchType === 'regex' && pattern) { try { new RegExp(pattern, 'i'); } catch { return json(res, 400, { error: 'Invalid regular expression' }); } }
        const rule = { id: String(nextForwardRuleId++), botId, sourceChatId, targetChatId, pattern, matchType, cooldownSec: Math.max(0, Math.min(86400, Number(input.cooldownSec) || 0)), enabled: true, createdAt: now() };
        state.forwardRules.unshift(rule); persistSoon(); return json(res, 201, rule);
      }
      const forwardRuleMatch = url.pathname.match(/^\/api\/forward-rules\/([\w-]+)$/);
      if (req.method === 'PATCH' && forwardRuleMatch) { const rule = state.forwardRules.find(item => String(item.id) === String(forwardRuleMatch[1])); if (!rule) return json(res, 404, { error: 'Forward rule not found' }); const input = await body(req); if (input.enabled !== undefined) rule.enabled = Boolean(input.enabled); persistSoon(); return json(res, 200, rule); }
      if (req.method === 'DELETE' && forwardRuleMatch) { state.forwardRules = state.forwardRules.filter(item => String(item.id) !== String(forwardRuleMatch[1])); persistSoon(); return json(res, 200, { ok: true }); }

      if (req.method === 'POST' && url.pathname === '/api/resources') return json(res, 201, addResource(await body(req)));
      const resourceMatch = url.pathname.match(/^\/api\/resources\/([\w-]+)$/);
      if (req.method === 'PATCH' && resourceMatch) { const item = state.resources.find(resource => String(resource.id) === String(resourceMatch[1])); if (!item) return json(res, 404, { error: '资源不存在' }); Object.assign(item, await body(req)); persistSoon(); return json(res, 200, item); }
      if (req.method === 'DELETE' && resourceMatch) { state.resources = state.resources.filter(item => String(item.id) !== String(resourceMatch[1])); persistSoon(); return json(res, 200, { ok: true }); }
      const chatMatch = url.pathname.match(/^\/api\/chats\/([^/]+)$/);
      if (req.method === 'PATCH' && chatMatch) {
        const id = decodeURIComponent(chatMatch[1]);
        const input = await body(req);
        let chat;
        if (input.botId != null) {
          chat = getChat(input.botId, id);
        } else {
          const matches = state.chats.filter(item => String(item.id) === id);
          if (matches.length > 1) return json(res, 409, { error: '此会话关联多个机器人，请指定机器人' });
          chat = matches[0];
        }
        if (!chat) return json(res, 404, { error: '会话不存在' });
        if (typeof input.notes === 'string') chat.notes = input.notes.slice(0, 500);
        if (typeof input.leadStatus === 'string') chat.leadStatus = input.leadStatus.slice(0, 40);
        if (input.subscribed === false) chat.subscribed = false;
        persistSoon();
        return json(res, 200, chat);
      }

      if (req.method === 'GET' && url.pathname === '/') {
        const template = await readFile(path.join(publicDir, 'index.html'), 'utf8');
        const payload = JSON.stringify({identity, values:state.browserData, keys:storageKeys}).replaceAll('<','\\u003c');
        const html = template.replace('<!--workspace-bootstrap-->', () => '<script id="workspace-bootstrap" type="application/json">' + payload + '</script>');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(html);
      }
      if (req.method === 'GET' && url.pathname === '/lucide-sprite.svg') {
        const sprite = await readFile(new URL(import.meta.resolve('lucide-static/sprite.svg')));
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
        return res.end(sprite);
      }
      if (req.method === 'GET' && ['/workspace-storage.js','/model-settings.js','/personal-accounts.js','/personal-chats.js','/personal-publications.js','/personal-notices.js','/multi-account-send.js','/group-engagement.js','/engagement-tasks.js','/bulk-invite.js','/bulk-dm.js','/personal-chats.css','/personal-chats-wallpaper.svg','/community-ui.js','/community.css'].includes(url.pathname)) { const asset = await readFile(path.join(publicDir,url.pathname.slice(1))); res.writeHead(200, { 'Content-Type': url.pathname.endsWith('.css')?'text/css; charset=utf-8':url.pathname.endsWith('.svg')?'image/svg+xml':'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end(asset); }
      return json(res, 404, { error: '接口不存在' });
    } catch (error) {
      if (error instanceof AccountError || error instanceof CommunityError) return json(res,error.status,{error:error.message});
      if (url.pathname.startsWith('/api/ai/') || url.pathname === '/v1/chat/completions') {
        if (error instanceof SyntaxError) return json(res, 400, { error: '请求不是有效的 JSON' });
      }
      if (url.pathname.startsWith('/api/user-accounts')) {
        if (error.message === '请求内容过大') return json(res, 413, { error: '请求内容过大' });
        if (error instanceof SyntaxError) return json(res, 400, { error: '请求不是有效的 JSON' });
        const result = tgAccountError(error);
        return json(res, result.status, { error: result.message });
      }
      return json(res, error.message === '请求内容过大' ? 413 : 502, { error: error.message || '请求失败' });
    }
  }
  void runConcurrent([...state.userAccounts], 10, async account => {
    if (state.userAccounts.includes(account)) await restoreUserAccount(account).catch(() => {});
  });
  return handle;
}
