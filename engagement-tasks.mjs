import { randomUUID } from 'node:crypto';
import { AccountError } from './personal-accounts.mjs';

const minute = 60_000;
const key = /^[\w-]{1,80}$/;
const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const tonePresets = ['账号人格', '亲切引导', '简洁专业', '轻松提问'];
const local = at => new Date(at + 8 * 60 * minute).toISOString();
const day = at => local(at).slice(0, 10);

export function taskAccounts(value, allowMany = false) {
  if (!Array.isArray(value) || !value.length || (!allowMany && value.length > 10) || new Set(value).size !== value.length || value.some(id => typeof id !== 'string' || !key.test(id))) {
    throw new AccountError(400, allowMany ? '请选择至少一个执行账号' : '请选择 1 到 10 个不同的执行账号');
  }
  return value;
}

export function commonGroups(lists) {
  return lists[0]?.filter(group => lists.every(list => list.some(row => row.id === group.id))) || [];
}

export function groupsWithAccounts(accountIds, lists) {
  const groups = new Map();
  for (const [index, list] of lists.entries()) {
    const accountId = accountIds[index];
    for (const group of list) {
      let target = groups.get(group.id);
      if (!target) {
        target = { ...group, accountIds: [] };
        groups.set(group.id, target);
      }
      if (!target.accountIds.includes(accountId)) target.accountIds.push(accountId);
    }
  }
  return [...groups.values()];
}

export function engagementTaskInput(input, allowManyAccounts = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AccountError(400, '请输入任务配置');
  const { name, accountIds, groupId, brief, start = '', end = '', interval = 60, limit = 3, quiet = 0, tones = {}, expertise = {} } = input;
  const automatic = input.automatic === true;
  taskAccounts(accountIds, allowManyAccounts);
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || typeof brief !== 'string' || !brief.trim() || brief.length > 4000 || typeof groupId !== 'string' || !/^-[1-9]\d{0,19}$/.test(groupId)) throw new AccountError(400, '请填写任务名称、目标群和群主题（最多 4000 字）');
  if (typeof start !== 'string' || typeof end !== 'string' || ((start || end) && (!time.test(start) || !time.test(end) || start === end))) throw new AccountError(400, '请填写不同的起止时间，或选择全天');
  if (!Number.isInteger(interval) || interval < (automatic ? 1 : 15) || interval > 1440 || !Number.isInteger(limit) || limit < 1 || limit > (automatic ? 600 : 12) || !Number.isInteger(quiet) || quiet < 0 || quiet > 100) throw new AccountError(400, `间隔为 ${automatic ? 1 : 15} 到 1440 分钟，日上限为 1 到 ${automatic ? 600 : 12}，活跃阈值为 0 到 100`);
  if (!tones || typeof tones !== 'object' || Array.isArray(tones) || Object.entries(tones).some(([id, tone]) => !accountIds.includes(id) || !tonePresets.includes(tone))) throw new AccountError(400, '账号风格配置无效');
  if (!expertise || typeof expertise !== 'object' || Array.isArray(expertise) || Object.entries(expertise).some(([id, value]) => !accountIds.includes(id) || typeof value !== 'string' || value.length > 120)) throw new AccountError(400, '专业方向最多 120 字');
  return { automatic, name: name.trim(), accountIds, groupId, brief: brief.trim(), start, end, interval, limit, quiet, tones, expertise };
}

export function insideWindow({ start, end }, at) {
  const clock = local(at).slice(11, 16);
  return !start || (start < end ? start <= clock && clock < end : clock >= start || clock < end);
}

export function engagementTasks({ rows, persist, findAccount, ready, activity, observe, readContext, deliver, generate, deliveryInfo = () => ({}), now = Date.now }) {
  const busy = new Map();
  const savingReviewBatches = new Map();
  const todayCount = (counter, at) => counter?.day === day(at) ? counter.count : 0;
  // Older tasks charged failed requests. Without any analysis, none has succeeded.
  const generatedToday = (row, at) => row.lastError && !row.lastAnalysis && !row.draft ? 0 : todayCount(row.attempts, at);
  const get = id => {
    const row = rows.find(item => item.id === id);
    if (!row) throw new AccountError(404, '互动任务不存在');
    return row;
  };
  const view = row => {
    const at = now(), observed = row.automatic ? observe(row, at) : null;
    const seen = observed ? observed.count : activity(row.groupId, at);
    const todayGenerated = generatedToday(row, at);
    const status = busy.get(row.id) || (!row.enabled ? 'paused' : row.draft ? 'review' : !ready() ? 'no-model' : !row.accountIds.some(id => findAccount(id)?.connected) ? 'no-account' : !insideWindow(row, at) ? 'outside' : todayGenerated >= row.limit ? 'limit' : row.quiet && seen !== null && seen >= row.quiet && !observed?.trigger ? 'active' : 'waiting');
    const { missingToday = 0, lastDelivery } = deliveryInfo(row, day(at));
    return { ...row, status, activity: seen, speakers: observed?.speakers, initiative: row.quiet && observed ? Math.max(0, Math.round(100 * (1 - seen / row.quiet))) : 100, todayGenerated, todaySent: Math.max(0, todayCount(row.sends, at) - missingToday), lastDelivery };
  };
  async function save(id, input, group) {
    const previous = id ? get(id) : null;
    if (previous && Boolean(previous.automatic) !== input.automatic) throw new AccountError(400, '任务类型不能修改');
    if (previous && (busy.has(id) || previous.draft)) throw new AccountError(409, '请先完成或丢弃待审草稿');
    if (!previous && rows.length >= 60) throw new AccountError(409, '最多保存 60 个互动任务');
    const row = { ...previous, ...input, id: id || randomUUID(), title: group.title, enabled: previous?.enabled ?? false };
    if (previous && previous.groupId !== row.groupId) {
      delete row.lastPost;
      delete row.lastReplyId;
      delete row.lastContextReplyId;
    }
    const index = previous ? rows.indexOf(previous) : 0;
    rows.splice(index, previous ? 1 : 0, row);
    try { await persist(); } catch (error) { rows.splice(rows.indexOf(row), 1, ...(previous ? [previous] : [])); throw error; }
    return view(row);
  }
  async function saveForReview(entries, reviewBatchId) {
    if (savingReviewBatches.has(reviewBatchId)) return savingReviewBatches.get(reviewBatchId);
    const previous = rows.filter(row => row.reviewBatchId === reviewBatchId);
    if (previous.length) return previous.map(view);
    if (rows.length + entries.length > 60) {
      throw new AccountError(409, `当前可再保存 ${Math.max(0, 60 - rows.length)} 个任务，请调整所选群组`);
    }
    const added = entries.map(({ input, group }) => ({
      ...input, id: randomUUID(), title: group.title, reviewOnly: true, reviewBatchId, enabled: false,
    }));
    rows.unshift(...added);
    const write = (async () => {
      try { await persist(); }
      catch (error) {
        for (const row of added) {
          const index = rows.indexOf(row);
          if (index !== -1) rows.splice(index, 1);
        }
        throw error;
      }
      return added.map(view);
    })();
    savingReviewBatches.set(reviewBatchId, write);
    try { return await write; }
    finally { savingReviewBatches.delete(reviewBatchId); }
  }
  async function change(id, action) {
    const row = get(id);
    if (action === 'pause' || action === 'resume') {
      const enabled = row.enabled;
      row.enabled = action === 'resume';
      try { await persist(); } catch (error) { row.enabled = enabled; throw error; }
      return view(row);
    }
    if (busy.has(id)) throw new AccountError(409, '任务正在处理，请稍后再试');
    if (action === 'discard') { delete row.draft; await persist(); return view(row); }
    if (action === 'delete') { rows.splice(rows.indexOf(row), 1); await persist(); return null; }
    throw new AccountError(400, '任务操作无效');
  }
  async function run(id, manual = false, replaceDraftId) {
    const row = get(id), at = now();
    if (busy.size) throw new AccountError(409, '有互动任务正在处理，请稍后再试');
    if (replaceDraftId && (!manual || row.draft?.id !== replaceDraftId || row.draft?.unknown)) throw new AccountError(409, '草稿已变更或发送待核对，请刷新后再试');
    if (row.draft && !replaceDraftId) throw new AccountError(409, '还有待审核的草稿，请先处理');
    if (!ready()) throw new AccountError(409, '请先在 AI 模型页配置并启用模型');
    const generated = generatedToday(row, at);
    if (generated >= row.limit) throw new AccountError(409, '已达到今日生成上限');
    const wait = Math.ceil(((row.lastAttempt || 0) + (manual ? 1 : row.interval) * minute - at) / 1000);
    if (row.lastAttempt && wait > 0) throw new AccountError(409, `请在 ${wait} 秒后再生成`);
    const observation = row.automatic ? observe(row, at) : null;
    const trigger = observation?.trigger;
    const first = (row.accountIds.indexOf(row.lastAccountId) + 1) % row.accountIds.length;
    const ordered = row.accountIds.slice(first).concat(row.accountIds.slice(0, first));
    const account = (trigger ? [trigger.accountId] : ordered).map(findAccount).find(item => item?.connected);
    if (!account) throw new AccountError(409, '没有可用的执行账号');
    busy.set(id, 'generating');
    try {
      row.lastAttempt = at;
      if (row.automatic) row.lastAccountId = account.id;
      await persist();
      const preset = row.tones[account.id];
      try {
        if (!manual && !row.enabled) return view(row);
        const goal = !row.automatic ? '拟一条由社群运营者审核的讨论邀请。' : '根据最近的讨论接话，或主动提一个相关的具体问题。';
        const context = row.automatic ? await readContext(row, account.id, trigger?.id) : undefined;
        const persona = row.automatic ? { modelId:account.persona?.modelId, role: (row.expertise?.[account.id] ?? account.persona?.role ?? '').trim() }
          : { ...account.persona, ...(preset && preset !== tonePresets[0] ? { tone: preset } : {}) };
        const result = await generate({ brief: row.brief, goal, context }, persona);
        if (manual || row.enabled) {
          row.lastAnalysis = result.analysis;
          row.lastError = '';
          if (result.draft) {
            const replyTo = result.replyTo;
            row.draft = { id: randomUUID(), accountId: account.id, text: result.draft, createdAt: now(),
              ...(replyTo ? { replyTo } : {}), ...(replyTo && replyTo === trigger?.id ? { addressed: true } : {}) };
          } else if (replaceDraftId) {
            row.lastError = '这次没有合适的切入点，已保留上次草稿';
          }
          if (trigger) row.lastReplyId = trigger.id;
        }
        row.attempts = { day: day(at), count: generated + 1 };
      } catch (error) {
        row.attempts = { day: day(at), count: generated };
        row.lastError = error instanceof AccountError ? error.message : 'AI 生成失败';
      }
      await persist();
    } finally { busy.delete(id); }
    return view(row);
  }
  async function tick() {
    if (busy.size || !ready()) return;
    const at = now();
    const row = rows.filter(item => {
      if (view(item).status !== 'waiting') return false;
      const observed = item.automatic && item.quiet ? observe(item, at) : null;
      const slowdown = observed && !observed.trigger ? 1 + observed.count / item.quiet : 1;
      return !item.lastAttempt || at - item.lastAttempt >= item.interval * minute * slowdown;
    })
      .sort((a, b) => (a.lastAttempt || 0) - (b.lastAttempt || 0)).at(0);
    if (!row) return;
    const result = await run(row.id);
    if (!row.automatic || row.reviewOnly || !row.enabled || !result.draft || !insideWindow(row, now())) return;
    const seen = observe(row, now());
    if (!result.draft.addressed && row.quiet && seen.count >= row.quiet) { await change(row.id, 'discard'); return; }
    await publish(row.id, result.draft.id, result.draft.text, deliver);
  }
  async function publish(id, draftId, text, send) {
    const row = get(id), draft = row.draft;
    if (busy.has(id) || !draft || draft.id !== draftId || draft.unknown) throw new AccountError(409, '草稿已变更、正在处理或发送待核对');
    if (typeof text !== 'string' || !text.trim() || text.length > 3500) throw new AccountError(400, '请输入不超过 3500 字的消息');
    busy.set(id, 'sending');
    try {
      const outcome = await send(row, draft, text.trim());
      if (outcome.status === 'sent') {
        if (row.automatic && draft.replyTo) row.lastContextReplyId = Math.max(row.lastContextReplyId || 0, draft.replyTo);
        delete row.draft;
        const at = now();
        row.sends = { day: day(at), count: todayCount(row.sends, at) + 1 };
      } else if (outcome.status === 'unknown') {
        draft.unknown = true;
      } else {
        row.lastError = outcome.error || '发送未成功，请检查任务详情';
        draft.id = randomUUID();
        draft.text = text.trim();
      }
      await persist();
      return outcome;
    } finally { busy.delete(id); }
  }
  return { list: () => rows.map(view), get, save, saveForReview, change, run, tick, publish };
}
