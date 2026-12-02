import { randomUUID } from 'node:crypto';
import { AccountError } from './personal-accounts.mjs';

const limit = 500;
function preview(value, length = 400) {
  const text = typeof value === 'string' ? value : '';
  return text.length > length ? text.slice(0, length) + '…' : text;
}

function resultRow(row) {
  return {
    time: preview(row.time, 64), user: preview(row.user), resolvedUser: preview(row.resolvedUser),
    group: preview(row.group), account: preview(row.account), content: preview(row.content),
    status: row.status, error: preview(row.error),
  };
}

export async function recordBulkRun(runs, persist, kind, { read, accounts, config, messages = [], groups = [] }) {
  const initial = read();
  const run = {
    id: randomUUID(), kind, state: 'running', startedAt: initial.startedAt,
    totalUsers: initial.totalUsers, totalMessages: initial.totalMessages, totalGroups: initial.totalGroups,
    accountCount: accounts.length, accounts: accounts.map(account => preview(account, 120)), config,
    messages: messages.slice(0, 20).map(({ text, attachment }) => ({ text: preview(text), attachment: preview(attachment, 150) })),
    groups: groups.slice(0, 30).map(group => preview(group)),
  };
  const capture = snapshot => {
    run.finishedAt = snapshot.finishedAt;
    run.success = snapshot.success;
    run.failed = snapshot.failed;
    run.pending = snapshot.pendingUsers.length;
    run.pendingUsers = snapshot.pendingUsers.slice(0, limit).map(user => preview(user));
    run.results = snapshot.results.slice(-limit).map(resultRow);
    run.logs = snapshot.logs.map(log => ({ time: log.time, message: preview(log.message, 800) }));
  };
  capture(initial);
  runs.unshift(run);
  try { await persist(); }
  catch {
    runs.splice(runs.indexOf(run), 1);
    throw new AccountError(500, '无法保存执行记录，本次任务未开始');
  }

  const save = () => persist().catch(error => console.error('批量任务历史保存失败：', error.message));
  let timer;
  return {
    changed() {
      timer ??= setTimeout(() => {
        timer = undefined;
        capture(read());
        void save();
      }, 1000);
    },
    async finish(cancelled, error) {
      clearTimeout(timer);
      capture(read());
      run.error = preview(error);
      run.state = error ? 'failed' : cancelled ? 'cancelled' :
        run.pending || (run.success && run.failed) ? 'partial' : run.failed ? 'failed' : 'completed';
      await save();
    },
  };
}

export function recoverBulkRuns(runs) {
  let changed = false;
  for (const run of runs) {
    if (run.state !== 'running') continue;
    run.state = 'unknown';
    run.error = '工作台重启，剩余目标的执行结果待核对';
    changed = true;
  }
  return changed;
}

export function bulkExecutionHistory(runs, storedDm) {
  let saved;
  try { saved = JSON.parse(storedDm || '[]'); } catch { saved = []; }
  const starts = new Set(runs.filter(run => run.kind === 'dm').map(run => new Date(run.startedAt).getTime()));
  const legacy = new Map();
  for (const row of Array.isArray(saved) ? saved : []) {
    if (!row || !['success', 'failed'].includes(row.status) || typeof row.user !== 'string') continue;
    const separator = typeof row.uid === 'string' ? row.uid.lastIndexOf('#') : -1;
    const knownStart = separator > 0 ? Date.parse(row.uid.slice(0, separator)) : NaN;
    if (starts.has(knownStart)) continue;
    const at = Number.isFinite(knownStart) ? knownStart : Date.parse(row.time);
    if (!Number.isFinite(at)) continue;
    const id = 'legacy-dm-' + at;
    let run = legacy.get(id);
    if (!run) {
      run = { id, kind: 'dm', state: 'legacy', startedAt: at, accounts: [], groups: [], messages: [], results: [], logs: [], success: 0, failed: 0 };
      legacy.set(id, run);
    }
    const result = resultRow(row);
    run.results.push(result);
    run[row.status]++;
    if (result.account && !run.accounts.includes(result.account)) run.accounts.push(result.account);
    if (result.content && run.messages.length < 20 && !run.messages.some(message => message.text === result.content)) {
      run.messages.push({ text: result.content, attachment: '' });
    }
  }
  return [...runs, ...legacy.values()].sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
}

export function bulkHistorySummary(run) {
  const { results, logs, pendingUsers, config, messages, accounts, groups, ...summary } = run;
  return {
    ...summary,
    accounts: accounts.slice(0, 5),
    groups: groups.slice(0, 4),
    messages: messages.slice(0, 3).map(message => ({ text: preview(message.text, 150), attachment: message.attachment })),
  };
}
