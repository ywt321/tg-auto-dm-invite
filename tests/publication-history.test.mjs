import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountError } from '../src/personal-accounts.mjs';
import { personalExecutionHistory, publicationHistory, recordPublication, recoverPublications } from '../src/publication-history.mjs';

const account = { id: 'personal', label: 'QA account' };
const input = { ids: ['-123', '-456'], title: 'QA batch', text: 'Test only', nonce: '4bc44821-b808-45e4-b506-097ae682ba72' };

test('records before delivery, keeps per-target outcomes on disk, and does not resend the same confirmation', async () => {
  let runs = [], disk, calls = 0;
  const persist = async () => { disk = JSON.stringify(runs); };
  const send = async onProgress => {
    calls++;
    assert.equal(JSON.parse(disk)[0].events[0].action, 'submitted');
    await onProgress({ id: '-123', title: 'Group 1', status: 'sending' });
    assert.equal(JSON.parse(disk)[0].results[0].status, 'sending');
    const results = [{ id: '-123', title: 'Group 1', status: 'sent', messageId: 12 }, { id: '-456', title: 'Group 2', status: 'failed', error: 'Rejected' }];
    await onProgress(results[0]);
    await onProgress({ ...results[1], status: 'sending' });
    await onProgress(results[1]);
    return { results };
  };
  const first = await recordPublication(runs, persist, account, input, send);
  runs = JSON.parse(disk);
  const [history] = publicationHistory(runs);
  assert.equal(history.state, 'partial');
  assert.equal(history.results[0].messageId, 12);
  assert.equal(history.text, input.text);
  assert.equal('fingerprint' in history, false);
  assert.deepEqual(history.events.map(e => e.action), ['submitted', 'target-started', 'target-result', 'target-started', 'target-result', 'finished']);
  assert.deepEqual(await recordPublication(runs, persist, account, input, send), first);
  await assert.rejects(recordPublication(runs, persist, account, { ...input, text: 'Different body' }, send), { status: 409 });
  assert.equal(calls, 1);
});

test('restart preserves confirmed delivery, marks only an in-flight target uncertain, and does not replay it', () => {
  const run = { state: 'running', results: [{ id: '-1', status: 'sent' }, { id: '-2', status: 'sending' }, { id: '-3', status: 'skipped' }], events: [] };
  assert.equal(recoverPublications([run]), true);
  assert.equal(run.state, 'unknown');
  assert.deepEqual(run.results.map(row=>row.status), ['sent', 'unknown', 'skipped']);
  assert.deepEqual(run.events.map(row=>row.action), ['interrupted', 'target-result', 'finished']);
  assert.equal(recoverPublications([run]), false);
});

test('older assistant deliveries missing the Telegram message ID are unconfirmed', () => {
  const run = { source: 'assistant', state: 'completed', results: [{ id: '-1', status: 'sent' }], events: [] };
  assert.equal(recoverPublications([run]), true);
  assert.equal(run.state, 'unknown');
  assert.equal(run.results[0].missingReceipt, true);
  assert.equal(recoverPublications([run]), false);
});

test('storage failure before confirmation prevents delivery; a permission rejection remains visible', async () => {
  const runs = [];
  await assert.rejects(recordPublication(runs, async () => { throw Error('disk full'); }, account, input, async () => assert.fail('must not send')), { status: 500 });
  assert.deepEqual(runs, []);
  const result = await recordPublication(runs, async () => {}, account, input, async () => { throw new AccountError(403, 'Group unavailable'); });
  assert.equal(result.error, 'Group unavailable');
  assert.equal(runs[0].state, 'failed');
  assert.deepEqual(result.results.map(row => row.status), ['skipped', 'skipped']);
});


test('combined history includes old quick notices, shows account restrictions, and avoids duplicate runs', () => {
  const legacy = JSON.stringify([
    { id:'quick', name:'Quick private task', count:45, state:'finished', at:200, results:[
      { id:'1',status:'sent' }, { id:'2',status:'sent' }, { id:'3',status:'failed',error:'Telegram 限制了此账号的发送（PEER_FLOOD）' },
      ...Array.from({length:42}, (_, index)=>({id:String(index+4),status:'skipped'})),
    ] },
    { id:'notice', name:'Old browser copy', at:250, results:[] },
  ]);
  const groupRuns = [{ id:'group', source:'broadcast',startedAt:100, fingerprint:'private' }];
  const noticeRuns = [{ id:'notice', source:'notice',startedAt:300,fingerprint:'private' }];
  const runs = personalExecutionHistory(groupRuns, noticeRuns, legacy);
  assert.deepEqual(runs.map(run=>run.id), ['notice','quick','group']);
  assert.equal(runs[1].state,'partial');
  assert.equal(runs[1].count,45);
  assert.equal(runs[1].results.filter(row=>row.status==='skipped').length,42);
  assert.match(runs[1].error,/PEER_FLOOD/);
  assert.ok(runs.every(run=>!Object.hasOwn(run,'fingerprint')));
});
