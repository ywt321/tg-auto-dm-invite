import { Api } from 'teleproto';
import { AccountError, telegramDeadline } from './personal-accounts.mjs';

const channels = new Map([
  ['auth.SentCodeTypeApp', 'telegram'], ['auth.SentCodeTypeSms', 'sms'],
  ['auth.SentCodeTypeCall', 'call'], ['auth.SentCodeTypeMissedCall', 'missedCall'],
  ['auth.SentCodeTypeEmailCode', 'email'], ['auth.SentCodeTypeFragmentSms', 'fragment'],
]);

export async function requestPhoneCode(client, phone, { apiId, apiHash }) {
  const request = new Api.auth.SendCode({ phoneNumber: phone, apiId, apiHash, settings: new Api.CodeSettings({}) });
  const startingDc = client.session?.dcId;
  const sent = await telegramDeadline(async () => {
    try { return await client.invoke(request); }
    catch (error) {
      if (error.errorMessage !== 'AUTH_RESTART') throw error;
      return client.invoke(request);
    }
  }, 15_000, 'Telegram 验证码接口超时，暂未收到投递方式。');
  if (sent?.className === 'auth.SentCodeSuccess') {
    throw new AccountError(409, 'Telegram 返回了直接授权结果，本次没有生成验证码。');
  }
  const delivery = channels.get(sent?.type?.className) || 'unspecified';
  if (!sent?.type || typeof sent.phoneCodeHash !== 'string' || !sent.phoneCodeHash) {
    throw new AccountError(409, 'Telegram 没有返回本工作台可用的数字验证码方式。');
  }
  const sentType = sent.type.className?.replace(/^auth\./, '') || null;
  const nextType = sent.nextType?.className?.replace(/^auth\./, '') || null;
  const timeout = Number.isInteger(sent.timeout) ? sent.timeout : null;
  console.info('[login-code] type=%s next=%s timeout=%s dc=%s→%s', sentType, nextType ?? '-', timeout ?? '-', startingDc ?? '-', client.session?.dcId ?? '-');
  return { delivery, sentType, nextType, timeout, phoneCodeHash: sent.phoneCodeHash };
}

export function phoneLoginStatus(pending, resumed = false) {
  if (pending.failure) throw pending.failure;
  return {
    loginId: pending.id, stage: pending.stage, resumed,
    delivery: pending.delivery, sentType: pending.sentType, nextType: pending.nextType,
    timeout: pending.timeout, expiresAt: pending.expiresAt,
    expiresIn: Math.max(0, Math.ceil((pending.expiresAt - Date.now()) / 1000)),
  };
}

export async function cancelPhoneCode(pending) {
  if (pending.busy || pending.stage !== 'code') {
    throw new AccountError(409, '当前登录步骤无法取消验证码请求');
  }
  pending.busy = true;
  try {
    const request = new Api.auth.CancelCode({ phoneNumber: pending.phone, phoneCodeHash: pending.phoneCodeHash });
    const cancelled = await telegramDeadline(() => pending.client.invoke(request), 15_000, 'Telegram 未确认取消，请稍后重试。');
    if (!cancelled) throw new AccountError(502, 'Telegram 未确认取消本次验证码请求');
  } catch (error) {
    if (error.errorMessage !== 'PHONE_CODE_EXPIRED') throw error;
  } finally { pending.busy = false; }
}
