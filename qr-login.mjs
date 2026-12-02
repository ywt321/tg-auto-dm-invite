import { randomUUID } from 'node:crypto';
import { AccountError, floodSeconds, tgAccountError, telegramDeadline } from './personal-accounts.mjs';

const TTL = 5 * 60_000;
const live = new Set(['starting', 'scan', 'password', 'verifying', 'saving']);

export function qrLogins({ connect, protocol, render, save, now = Date.now, telegramTimeoutMs = 12_000 }) {
  const sessions = new Map();
  let nextStart = 0;

  function remove(id) {
    const s = sessions.get(id);
    if (!s || s.state === 'saving') return;
    sessions.delete(id);
    clearTimeout(s.timer);
    s.detach?.();
    s.image = null;
    if (s.state !== 'complete') void disconnect(s.client);
  }
  function disconnect(client) {
    return Promise.resolve().then(() => client?.disconnect()).catch(() => {});
  }
  function active(s) { return sessions.get(s.id) === s && s.expires > now(); }
  function lookup(id) {
    const s = sessions.get(id);
    if (!s || !active(s)) {
      remove(id);
      throw new AccountError(410, '扫码登录已过期，请重新开始');
    }
    return s;
  }
  function snapshot(s) {
    return { loginId:s.id, state:s.state, expiresAt:s.expires,
      ...(s.state === 'scan' && s.qrExpires > now() && s.image ? { image:s.image, qrExpiresAt:s.qrExpires } : {}),
      ...(s.state === 'complete' ? { account:s.account } : {}),
      ...(s.state === 'failed' ? { error:s.error } : {}) };
  }
  function fail(s, error) {
    if (sessions.get(s.id) !== s) return;
    const wait = floodSeconds(error);
    if (wait) nextStart = Math.max(nextStart, now()+wait*1000);
    s.state = 'failed'; s.error = tgAccountError(error).message; s.image = null;
    s.detach?.(); s.detach = null;
    void disconnect(s.client);
  }
  async function finish(s, user) {
    if (!active(s)) { await disconnect(s.client); return; }
    if (!user?.id || user.bot) throw new AccountError(409, 'Telegram 没有返回有效的个人账号');
    s.state = 'saving'; s.image = null;
    s.detach?.(); s.detach = null;
    s.account = await save(s.client,user);
    s.state = 'complete';
    if (!active(s)) remove(s.id);
  }
  async function update(s) {
    if (!active(s) || !['starting','scan'].includes(s.state)) return;
    if (s.updating) { s.queued = true; return; }
    s.updating = true;
    try {
      do {
        s.queued = false;
        const result = await telegramDeadline(async () => {
          const first = await protocol.exchange(s.client, s.credentials);
          if (first.kind === 'migrate' && active(s) && ['starting', 'scan'].includes(s.state)) {
            return protocol.migrate(s.client, first, () => active(s) && ['starting', 'scan'].includes(s.state));
          }
          return first;
        }, telegramTimeoutMs, '等待 Telegram 返回登录二维码超时，请检查网络后重试');
        if (!active(s)) { await disconnect(s.client); return; }
        if (result.kind === 'authorized') { await finish(s,result.user); return; }
        if (result.kind !== 'token' || result.expires*1000 <= now()) throw new AccountError(502, 'Telegram 未返回有效的登录二维码');
        const image = await render(`tg://login?token=${Buffer.from(result.token).toString('base64url')}`);
        if (!active(s)) return;
        s.state = 'scan'; s.image = image; s.qrExpires = result.expires*1000;
      } while (s.queued && active(s));
    } catch (error) {
      if (error.errorMessage === 'SESSION_PASSWORD_NEEDED' && active(s)) {
        s.state = 'password'; s.image = null;
        s.detach?.(); s.detach = null;
      } else fail(s,error);
    } finally { s.updating = false; }
  }
  async function open(s) {
    try {
      s.client = await connect(s.credentials);
      if (!active(s)) { await disconnect(s.client); return; }
      s.detach = protocol.listen(s.client, () => void update(s));
      await update(s);
    } catch (error) { fail(s,error); }
  }

  return {
    start(credentials) {
      for (const [id,s] of sessions) if (!active(s) || !live.has(s.state)) remove(id);
      if ([...sessions.values()].some(s=>live.has(s.state))) throw new AccountError(409, '已有扫码登录在进行，请先关闭原弹窗');
      if (nextStart > now()) throw new AccountError(429, `请在 ${Math.ceil((nextStart-now())/1000)} 秒后重新扫码`);
      nextStart = now()+3000;
      const id = randomUUID();
      const s = { id, credentials, state:'starting', expires:now()+TTL, attempts:0 };
      sessions.set(id,s);
      s.timer = setTimeout(()=>remove(id),TTL).unref();
      void open(s);
      return snapshot(s);
    },
    status(id) {
      const s = lookup(id);
      if (s.state === 'scan' && s.qrExpires <= now() && !s.updating) void update(s);
      return snapshot(s);
    },
    cancel(id) { remove(id); },
    async password(id, value) {
      const s = lookup(id);
      if (s.state !== 'password') throw new AccountError(409, '当前没有待验证的两步验证步骤');
      if (typeof value !== 'string' || !value || value.length > 512) throw new AccountError(400, '请输入有效的两步验证密码');
      s.state = 'verifying'; s.attempts++;
      try {
        const user = await protocol.password(s.client, s.credentials, value);
        if (!active(s)) { await disconnect(s.client); throw new AccountError(410, '扫码登录已结束'); }
        await finish(s,user);
        return snapshot(s);
      } catch (error) {
        if (error.errorMessage === 'PASSWORD_HASH_INVALID' && s.attempts < 5 && active(s)) s.state = 'password';
        else fail(s,error);
        throw tgAccountError(error);
      }
    }
  };
}

export async function telegramQrProtocol() {
  const { Api } = await import('teleproto');
  function unpack(result) {
    if (result instanceof Api.auth.LoginToken) return {kind:'token',token:result.token,expires:result.expires};
    if (result instanceof Api.auth.LoginTokenMigrateTo) return {kind:'migrate',dcId:result.dcId,token:result.token};
    if (result instanceof Api.auth.LoginTokenSuccess && result.authorization instanceof Api.auth.Authorization) return {kind:'authorized',user:result.authorization.user};
    throw new AccountError(502,'Telegram 返回了不支持的扫码登录结果');
  }
  return {
    listen(client, changed) {
      const handler = update => { if (update instanceof Api.UpdateLoginToken) changed(); };
      client.addEventHandler(handler);
      return () => client.removeEventHandler(handler);
    },
    async exchange(client,{apiId,apiHash}) {
      return unpack(await client.invoke(new Api.auth.ExportLoginToken({apiId,apiHash,exceptIds:[]})));
    },
    async migrate(client,{dcId,token},active) {
      await client._switchDC(dcId);
      if (!active()) return null;
      return unpack(await client.invoke(new Api.auth.ImportLoginToken({token})));
    },
    password(client,credentials,password) {
      return client.signInWithPassword(credentials, {password:async()=>password,onError:error=>{throw error;}});
    }
  };
}
