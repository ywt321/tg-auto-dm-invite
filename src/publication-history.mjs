import { createHash } from 'node:crypto';
import { AccountError, tgAccountError } from './personal-accounts.mjs';
import { validatePublication } from './personal-chats.mjs';

const stamp = () => new Date().toISOString();

function append(run, action, target) {
  run.events.push({ at: stamp(), action, ...(target ? { id: target.id, title: target.title, status: target.status } : {}) });
}

function finish(run, error) {
  if (error) run.error = error;
  for (const row of run.results) if (row.status === 'sending') {
    row.status = 'unknown';
    row.error = '发送未确认，请先到 Telegram 核对';
    append(run, 'target-result', row);
  }
  const sent = run.results.filter(row => row.status === 'sent').length;
  run.state = run.results.some(row => row.status === 'unknown') ? 'unknown' : sent === run.results.length ? 'completed' : sent ? 'partial' : 'failed';
  run.finishedAt = stamp();
  append(run, 'finished');
}

export function recoverPublications(runs) {
  let recovered = false;
  for (const run of runs) {
    if (run.state === 'running') {
      append(run, 'interrupted');
      finish(run, '工作台重启，未执行的目标不会自动发送');
      recovered = true;
    }
    if (run.source !== 'assistant' || run.engagementTaskId) continue;
    for (const row of run.results) {
      if (row.status !== 'sent' || row.messageId > 0) continue;
      row.status = 'unknown';
      row.missingReceipt = true;
      row.error = '旧记录缺少 Telegram 消息 ID，请先核对群聊';
      append(run, 'target-result', row);
      run.state = 'unknown';
      recovered = true;
    }
  }
  return recovered;
}

export function publicationHistory(runs) {
  return runs.map(({ fingerprint, ...run }) => run);
}

export function personalExecutionHistory(groupRuns, noticeRuns, storedNotices) {
  let legacy = [];
  try {
    const rows = JSON.parse(storedNotices || '[]');
    if (Array.isArray(rows)) legacy = rows;
  } catch { /* Invalid cached records do not hide server history. */ }
  const notices = new Map(noticeRuns.map(run => [run.id, run]));
  for (const row of legacy) {
    if (!row?.id || notices.has(row.id) || !Array.isArray(row.results)) continue;
    const results = row.results;
    const count = Math.max(Number(row.count) || 0, results.length);
    const sent = results.filter(result => result.status === 'sent').length;
    const unknown = results.some(result => ['unknown','sending'].includes(result.status));
    const state = row.state === 'running' || unknown || results.length < count ? 'unknown' :
      sent === count && count ? 'completed' : sent ? 'partial' : 'failed';
    const stopped = results.find(result => typeof result.error === 'string' && result.error.includes('PEER_FLOOD'));
    notices.set(row.id, {
      id:row.id, accountId:row.accountId, account:row.account, title:row.name || '群发私信',
      source:'notice', startedAt:row.at, finishedAt:row.finishedAt, text:row.text, count,
      results, state, events:[], error:row.error || (stopped ? stopped.error : undefined),
    });
  }
  return publicationHistory([...groupRuns, ...notices.values()]).sort((a,b) => new Date(b.startedAt) - new Date(a.startedAt));
}

export async function recordPublication(runs, persist, account, input, send, { engagementTaskId, notice = false } = {}) {
  const { ids, nonce, text } = validatePublication(input, notice);
  const id = nonce.toLowerCase();
  const fingerprint = createHash('sha256').update(JSON.stringify(notice ? input : [ids, text])).digest('hex');
  const prior = runs.find(run => run.id === id && run.accountId === account.id);
  if (prior) {
    if (prior.fingerprint !== fingerprint || prior.state === 'running') throw new AccountError(409, '该执行记录已存在，请先查看个人执行历史');
    let historySaved = true;
    try { await persist(); } catch { historySaved = false; }
    return { results: prior.results, runId: prior.id, error: prior.error, historySaved };
  }
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 80) : '';
  const run = { id, fingerprint, accountId: account.id, account: account.label, title: title || (notice ? '群发私信' : '群消息'), text,
    source: notice ? 'notice' : input.source === 'assistant' ? 'assistant' : 'broadcast', state: 'running', startedAt: stamp(),
    results: ids.map(id => ({ id, status: 'skipped' })), events: [],
    ...(engagementTaskId ? { engagementTaskId } : {}), ...(notice ? { mode: input.mode || 'text' } : {}) };
  append(run, 'submitted');
  runs.unshift(run);
  try { await persist(); }
  catch {
    runs.splice(runs.indexOf(run), 1);
    throw new AccountError(500, '无法保存执行记录，本次未发送');
  }
  let failure;
  const resultsById = new Map(run.results.map(row => [row.id, row]));
  try {
    const data = await send(async result => {
      const row = resultsById.get(result.id);
      Object.assign(row, result);
      append(run, result.status === 'sending' ? 'target-started' : 'target-result', row);
      await persist();
    });
    run.results = data.results;
    failure = data.error;
  } catch (error) {
    failure = tgAccountError(error).message;
  }
  finish(run, failure);
  let historySaved = true;
  try { await persist(); } catch { historySaved = false; }
  return { results: run.results, runId: run.id, error: run.error, historySaved };
}
