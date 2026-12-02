import test from 'node:test';
import assert from 'node:assert/strict';
import { commonGroups, engagementTaskInput, engagementTasks, groupsWithAccounts, insideWindow } from '../src/engagement-tasks.mjs';
import { groupObservation } from '../src/group-observation.mjs';
import { AccountError } from '../src/personal-accounts.mjs';

const group = { id: '-100123', title: 'Test group' };
const config = { name: 'Test task', accountIds: ['a', 'b'], groupId: group.id, brief: 'Original operator notes' };

test('the complete target list includes distinct groups and records which selected accounts joined each', () => {
  const one = { id: '-101', title: 'First account only' };
  const two = { id: '-102', title: 'Second account only' };
  const lists = [[one, group, group], [two, group], []];
  assert.deepEqual(groupsWithAccounts(['a', 'b', 'c'], lists), [
    { ...one, accountIds: ['a'] },
    { ...group, accountIds: ['a', 'b'] },
    { ...two, accountIds: ['b'] },
  ]);
  assert.equal(Object.hasOwn(group, 'accountIds'), false);
});

test('bulk tasks save together, reuse a retried batch, and leave generated drafts for review', async () => {
  const rows = [];
  let storageFailure = true;
  const tasks = engagementTasks({ rows, ready: () => true,
    persist: async () => { if (storageFailure) throw new Error('Write failed'); },
    findAccount: id => ({ id, connected: true }), observe: () => ({ count: 0 }),
    readContext: async () => ({}), generate: async () => ({ draft: 'Review this draft' }),
    deliver: () => assert.fail('Bulk draft sent without manual confirmation'),
  });
  const other = { id: '-100124', title: 'Second group' };
  const entries = [group, other].map((target, index) => ({
    group: target, input: engagementTaskInput({ ...config, automatic: true, groupId: target.id, accountIds: [config.accountIds[index]] }),
  }));
  const batchId = '9b41e949-17c9-4980-ad38-6a127a694631';
  await assert.rejects(tasks.saveForReview(entries, batchId), /Write failed/);
  assert.equal(rows.length, 0);
  storageFailure = false;
  const [saved, retried] = await Promise.all([tasks.saveForReview(entries, batchId), tasks.saveForReview(entries, batchId)]);
  assert.deepEqual(saved.map(row => row.id), retried.map(row => row.id));
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.reviewOnly && !row.enabled));
  await tasks.change(saved[0].id, 'resume');
  await tasks.tick();
  assert.equal(tasks.get(saved[0].id).draft.text, 'Review this draft');
  assert.equal(tasks.get(saved[1].id).draft, undefined);
});

test('automatic tasks rotate, defer when busy and reply once to an addressed message', async () => {
  let at = Date.now();
  const accounts = ['a', 'b'].map((id, i) => ({ id, userId: String(i + 1), connected: true }));
  const observation = groupObservation(), deliveries = [];
  const tasks = engagementTasks({ rows: [], persist: async () => {}, now: () => at,
    findAccount: id => accounts.find(a => a.id === id), ready: () => true, observe: observation.snapshot,
    readContext: async (_, accountId, targetId) => ({ accountId, targetId }),
    generate: async ({ context }) => ({ analysis: 'ok', draft: 'hello', replyTo: context.targetId }),
    deliver: async (_, draft) => { deliveries.push([draft.accountId, draft.replyTo]); return { status: 'sent' }; }
  });
  const { id } = await tasks.save(null, engagementTaskInput({ ...config, automatic: true, interval: 1, limit: 3, quiet: 1 }), group);
  await tasks.tick();
  assert.equal(deliveries.length, 0);
  await tasks.change(id, 'resume');
  await tasks.tick();
  at += 60_000;
  await tasks.tick();
  const message = { id: 7, senderId: '44', date: Math.floor(at / 1000), message: 'hi' };
  for (const a of accounts) observation.observe(group.id, message, a, accounts);
  at += 60_000;
  await tasks.tick();
  assert.equal(tasks.list()[0].status, 'active');
  assert.equal(tasks.list()[0].activity, 1);
  assert.equal(tasks.list()[0].speakers, 1);
  observation.observe(group.id, { ...message, id: 8, mentioned: true }, accounts[1], accounts);
  await tasks.tick();
  at += 60_000;
  await tasks.tick();
  assert.deepEqual(deliveries, [['a', undefined], ['b', undefined], ['b', 8]]);
  assert.equal(tasks.list()[0].todaySent, 3);
});

test('rewriting a pending draft keeps the old one on error and replaces it without delivery on success', async () => {
  let at = Date.now(), fail = false;
  const tasks = engagementTasks({ rows: [], now: () => at, persist: async () => {}, ready: () => true,
    findAccount: id => ({ id, connected: true }), observe: () => ({ count: 0, speakers: 0 }),
    readContext: async () => ({ messages: [] }), deliver: () => assert.fail('manual draft published'),
    generate: async () => {
      if (fail) throw new AccountError(502, 'test failure');
      return { analysis: 'ok', draft: `Draft at ${at}` };
    }
  });
  const { id } = await tasks.save(null, engagementTaskInput({ ...config, automatic: true }), group);
  const first = await tasks.run(id, true);
  at += 60_000;
  fail = true;
  assert.equal((await tasks.run(id, true, first.draft.id)).draft.id, first.draft.id);
  at += 60_000;
  fail = false;
  const replaced = await tasks.run(id, true, first.draft.id);
  assert.notEqual(replaced.draft.id, first.draft.id);
  assert.equal(replaced.todayGenerated, 2);
});

test('task configuration bounds inputs and the target set is an exact intersection', () => {
  assert.deepEqual(commonGroups([[group, { id: '-8' }], [{ id: group.id }, { id: '-9' }]]), [group]);
  assert.deepEqual(commonGroups([[group], []]), []);
  assert.equal(engagementTaskInput({ ...config, tones: { a: '轻松提问' } }).interval, 60);
  for (const invalid of [{ accountIds: ['a', 'a'] }, { groupId: '1' }, { brief: ' ' }, { start: '09:00' }, { start: '24:00', end: '06:00' }, { start: '06:00', end: '06:00' }, { interval: 14 }, { limit: 13 }, { quiet: 101 }, { tones: { c: '轻松提问' } }]) {
    assert.throws(() => engagementTaskInput({ ...config, ...invalid }), { status: 400 });
  }
});

test('Beijing scheduling handles midnight and exclusive endpoints', () => {
  const schedule = { start: '21:00', end: '02:00' };
  assert.equal(insideWindow(schedule, Date.parse('2026-11-23T13:00:00Z')), true);
  assert.equal(insideWindow(schedule, Date.parse('2026-11-23T17:59:59Z')), true);
  assert.equal(insideWindow(schedule, Date.parse('2026-11-23T18:00:00Z')), false);
  assert.equal(insideWindow({ start: '08:00', end: '09:00' }, Date.parse('2026-11-23T00:30:00Z')), true);
});

test('scheduler respects pause, activity, interval, daily cap and one outstanding draft; only confirmation sends', async () => {
  let at = Date.parse('2026-11-23T07:00:00Z'), activity = 9, calls = 0, sends = 0, writes = 0;
  const rows = [], accounts = { a: { id:'a', connected:false }, b: { id:'b', connected:true, persona:{ tone:'test' } } };
  const tasks = engagementTasks({ rows, now: () => at, findAccount: id => accounts[id], ready: () => true, activity: () => activity,
    persist: async () => { writes++; }, generate: async (input, persona) => {
      calls++; assert.equal(input.brief, config.brief); assert.equal(persona.tone, '亲切引导');
      return { analysis: 'A reason', draft: 'A draft' };
    },
  });
  const { id } = await tasks.save(null, engagementTaskInput({ ...config, limit: 2, quiet: 5, tones: { b: '亲切引导' } }), group);
  await tasks.tick(); assert.equal(calls, 0);
  await tasks.change(id, 'resume'); await tasks.tick(); assert.equal(tasks.list()[0].status, 'active');
  activity = 0; await tasks.tick(); await tasks.tick(); assert.equal(calls, 1);
  const draft = tasks.list()[0].draft;
  assert.equal(draft.accountId, 'b');
  assert.equal(sends, 0);
  await assert.rejects(tasks.publish(id, 'stale', 'Edited', () => { sends++; }), { status: 409 });
  await tasks.publish(id, draft.id, 'Edited', async (row, current, text) => {
    sends++; assert.equal(row.groupId, group.id); assert.equal(current.id, draft.id); assert.equal(text, 'Edited'); return { status: 'sent' };
  });
  assert.equal(tasks.list()[0].todaySent, 1);
  assert.equal(sends, 1);
  await tasks.tick(); assert.equal(calls, 1);
  at += 60 * 60_000; await tasks.tick(); assert.equal(calls, 2);
  await tasks.change(id, 'discard'); at += 60 * 60_000; await tasks.tick(); assert.equal(calls, 2);
  at += 24 * 60 * 60_000; await tasks.tick(); assert.equal(calls, 3);
  assert.ok(writes > 0);
});

test('unknown Telegram outcomes never re-send the same draft', async () => {
  const tasks = engagementTasks({ rows: [], persist: async () => {}, findAccount: id => ({ id, connected: true }), ready: () => true,
    activity: () => null, generate: async () => ({ analysis: 'A reason', draft: 'A draft' }) });
  const { id } = await tasks.save(null, engagementTaskInput(config), group);
  const { draft } = await tasks.run(id, true);
  await tasks.publish(id, draft.id, draft.text, async () => ({ status: 'unknown' }));
  assert.equal(tasks.list()[0].draft.unknown, true);
  await assert.rejects(tasks.publish(id, draft.id, draft.text, () => assert.fail('unknown draft retried')), { status: 409 });
});

test('legacy failed attempts and new provider errors do not exhaust the generation allowance', async () => {
  let at = Date.parse('2026-11-23T07:00:00Z'), fail = true;
  const rows = [];
  const tasks = engagementTasks({ rows, now: () => at, persist: async () => {}, ready: () => true,
    findAccount: id => ({ id, connected: true }), activity: () => null,
    generate: async () => {
      if (fail) throw new AccountError(502, 'Model service unavailable');
      return { analysis: 'A reason', draft: 'A draft' };
    }
  });
  const { id } = await tasks.save(null, engagementTaskInput({ ...config, limit: 1 }), group);
  Object.assign(rows[0], { attempts: { day: '2026-11-23', count: 1 }, lastError: 'Legacy failure', lastAttempt: at - 60_000 });
  const failed = await tasks.run(id, true);
  assert.equal(failed.lastError, 'Model service unavailable');
  assert.equal(failed.todayGenerated, 0);
  await assert.rejects(tasks.run(id, true), { status: 409, message: '请在 60 秒后再生成' });
  at += 60_000;
  fail = false;
  const generated = await tasks.run(id, true);
  assert.equal(generated.todayGenerated, 1);
  assert.equal(generated.draft.text, 'A draft');
});
