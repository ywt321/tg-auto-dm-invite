import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

test('bot identities, lead ownership and reply rules survive a workspace restart', async t => {
  const data = await mkdtemp(path.join(tmpdir(), 'tg-workspace-regression-'));
  const fixture = new URL('./fixtures/mock-telegram.mjs', import.meta.url).href;
  const entry = process.env.WORKSPACE_TEST_SERVER || fileURLToPath(new URL('../src/server.mjs', import.meta.url));
  const updatesFile = path.join(data, 'fixture-updates.json');
  await writeFile(updatesFile, '[]');
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const url = 'http://127.0.0.1:' + port + '/api/';
  let child, cookie;
  let registered = false;

  async function start() {
    child = spawn(process.execPath, ['--import', fixture, entry], {
      env: { ...process.env, TG_DATA_DIR: data, TG_MASTER_KEY: '', TG_API_ID: '', TG_API_HASH: '', HOST:'127.0.0.1', PORT:String(port) },
      windowsHide: true, stdio:['ignore','pipe','pipe']
    });
    let log = '';
    child.stderr.on('data', part => { log += part; });
    for await (const chunk of child.stdout.iterator({destroyOnReturn:false})) {
      log += chunk;
      if (log.includes('TG workspace running at')) {
        const auth = await fetch(new URL('/auth/' + (registered ? 'login' : 'register'), url), {
          method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({username:'owner',password:'fixture-password'})
        });
        assert.equal(auth.status,200);
        const setCookie = auth.headers.get('set-cookie');
        assert.match(setCookie, /SameSite=Lax/);
        cookie = setCookie.split(';')[0];
        registered = true;
        return;
      }
    }
    throw Error('Test server failed to start: ' + log);
  }
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
  }
  t.after(async () => { await stop(); await rm(data, {recursive:true, force:true}); });
  async function api(route, method = 'GET', body, status = 200) {
    const res = await fetch(url + route, {
      method, headers:{'Content-Type':'application/json',cookie}, body:JSON.stringify(body)
    });
    const response = await res.json();
    assert.equal(res.status, status, method + ' ' + route + ': ' + JSON.stringify(response));
    return response;
  }
  const connect = number => api('bots', 'POST', {token:number + ':' + 'T'.repeat(32)}, 201);
  const initialChat = botId => ({botId, id:'7001', type:'private', inbound:true, notes:'', leadStatus:'new'});
  const savedStart = '2026-11-01T00:00:00.000Z';
  await writeFile(path.join(data,'state.json'), JSON.stringify({
    userAccounts:[{id:'legacy-user',userId:'123',firstName:'Legacy'}],
    chats:[initialChat('1'),initialChat('2'),{...initialChat('1'),id:'7002'}],
    rules:[{id:'1',botId:'1',matchType:'regex',pattern:'[',response:'legacy',enabled:true}],
    bulkRuns: [{id:'fixture-invite',kind:'invite',state:'running',startedAt:'2026-11-02T00:00:00.000Z',totalUsers:2,totalGroups:1,success:1,failed:0,pending:1,accounts:['Fixture account'],groups:['@fixture_group'],messages:[],results:[],logs:[{time:'08:00:00',message:'Fixture log'}]}],
  }));
  await start();
  let chosenModel;
  await t.test('session gates, isolated workspaces and durable browser fields', async () => {
    assert.equal((await fetch(url+'state')).status,401);
    assert.deepEqual((await api('user-accounts/bulk-dm')).postBotFormats, ['card', 'photo-link']);
    const auth = (action,password) => fetch(new URL('/auth/'+action,url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'second',password})});
    const other = await auth('register','second-password');
    assert.equal(other.status,200);
    const headers={cookie:other.headers.get('set-cookie').split(';')[0]};
    assert.deepEqual((await (await fetch(url+'state',{headers})).json()).chats,[]);
    assert.deepEqual((await (await fetch(url+'user-accounts',{headers})).json()).accounts,[]);
    assert.deepEqual((await (await fetch(url+'state',{headers})).json()).bulkHistory, []);
    assert.equal((await fetch(url+'user-accounts/bulk-history?id=fixture-invite',{headers})).status,404);
    assert.equal((await fetch(url+'user-accounts/legacy-user/persona',{method:'PATCH',headers:{...headers,'Content-Type':'application/json'},body:'{}'})).status,404);
    const field={key:'tg-safe-drafts',value:'["owner draft"]',previous:null};
    await api('workspace/storage','PUT',field);
    await api('workspace/storage','PUT',{...field,value:'[]'},409);
    await api('workspace/storage','PUT',{key:'tg-bulk-invite-users-v1',value:JSON.stringify('@alice\n@bob'),previous:null});
    await api('workspace/storage','PUT',{key:'tg-bulk-dm-users-v1',value:JSON.stringify('13800138000'),previous:null});
    await api('workspace/storage','PUT',{key:'tg-bulk-dm-history-v1',value:JSON.stringify([
      {uid:savedStart + '#1',time:savedStart,user:'@fixture_user',account:'Fixture account',content:'old report text',status:'success'},
    ]),previous:null});
    const {bulkHistory} = await api('state');
    assert.deepEqual(bulkHistory.map(run=>[run.kind,run.state]), [['invite','unknown'],['dm','legacy']]);
    assert.equal(bulkHistory[0].logs, undefined);
    const {run} = await api('user-accounts/bulk-history?id=' + bulkHistory[1].id);
    assert.equal(run.results[0].content, 'old report text');
    assert.ok(!(await (await fetch(new URL('/',url),{headers})).text()).includes('owner draft'));
    assert.equal((await fetch(new URL('/auth/logout',url),{method:'POST',headers})).status,200);
    assert.equal((await fetch(url+'state',{headers})).status,401);
    assert.equal((await auth('login','incorrect')).status,401);
  });
  await t.test('the persona, hi probe and issued keys use the selected upstream model', async () => {
    const input={name:'Second model',model:'test-deployment',baseUrl:'https://model.example.test/v1',apiKey:'test-upstream-key',enabled:true};
    chosenModel=await api('ai/profiles','POST',input,201);
    assert.equal(chosenModel.hasKey,true);
    const {text}=await api('ai/test','POST',{id:chosenModel.id});
    assert.equal(text,'test-deployment / hi');
    await api('user-accounts/legacy-user/persona','PATCH',{modelId:chosenModel.id,alias:'Local'});
    assert.match((await api('user-accounts/legacy-user/draft','POST',{prompt:'hello'})).text,/^test-deployment .*hello/);
    const key=await api('ai/keys','POST',{name:'test caller',profileId:chosenModel.id},201);
    const call=()=>fetch(new URL('/v1/chat/completions',url),{method:'POST',headers:{Authorization:'Bearer '+key.secret,'Content-Type':'application/json'},body:JSON.stringify({model:input.model,messages:[{role:'user',content:'hi'}]})});
    assert.equal((await (await call()).json()).choices[0].message.content,text);
    const listing=JSON.stringify(await api('ai/library'));
    assert.ok(!listing.includes(key.secret) && !listing.includes(input.apiKey));
    assert.equal((await fetch(url+'state',{headers:{authorization:'Bearer '+key.secret}})).status,401);
    await api('ai/keys/'+key.id,'DELETE');
    assert.equal((await call()).status,401);
  });
  await t.test('a single upload accepts 1,200 session entries and exposes incremental progress', async () => {
    await api('user-accounts/credentials','POST',{apiId:'123456',apiHash:'a'.repeat(32)});
    const form = new FormData();
    const invalidSession = new Blob(['invalid fixture'],{type:'application/octet-stream'});
    for (let i = 0; i < 1200; i++) {
      form.append('path', `fixture/${i}.session`);
      form.append('session', invalidSession, `${i}.session`);
      form.append('path', `fixture/${i}.json`);
    }
    const response = await fetch(url+'user-accounts/import-session',{method:'POST',headers:{cookie},body:form});
    assert.equal(response.status,202,await response.clone().text());
    const {id} = await response.json();
    let job;
    for (let i = 0; i < 40; i++) {
      ({job} = await api('user-accounts/import-session?id='+id));
      if (!job.running) break;
      await delay(50);
    }
    assert.equal(job.id,id);
    assert.equal(job.total,1200);
    assert.equal(job.running,false);
    assert.equal(job.results.length,1200);
    assert.ok(job.results.every(row=>row.state==='failed' && row.name.endsWith('.session')));
    const page = await api('user-accounts/import-session?id='+id+'&after=1199');
    assert.equal(page.job.results.length,1);
    assert.equal((await api('user-accounts')).accounts.length,1);
  });
  await t.test('ambiguous legacy patches cannot change either lead', async () => {
    await api('chats/7001','PATCH',{notes:'wrong'},409);
    await api('chats/7001','PATCH',{botId:'missing',notes:'wrong'},404);
    await api('chats/7001','PATCH',{botId:'2',notes:'second',leadStatus:'won'});
    const rows = (await api('state')).chats.filter(chat => chat.id === '7001');
    assert.deepEqual(rows.map(r=>[r.botId,r.notes,r.leadStatus]),[['1','','new'],['2','second','won']]);
    assert.equal((await api('chats/7002','PATCH',{notes:'unique'})).notes,'unique');
  });
  const first = await connect('8001');
  const fields = {botId:first.id,matchType:'regex',pattern:'^ping$',response:'first-bot-only',cooldownSec:0};
  await t.test('invalid regex is rejected on create and edit; legacy rules expose the error', async () => {
    const [legacy] = await api('rules');
    assert.equal(legacy.enabled,false);
    assert.match(legacy.validationError,/正则/);
    await api('rules','POST',{...fields,pattern:'['},400);
    const rule = await api('rules','POST',fields,201);
    assert.equal(rule.cooldownSec,0);
    await api('rules/'+rule.id,'PATCH',{pattern:'['},400);
    assert.equal((await api('rules')).find(r=>r.id===rule.id).pattern,fields.pattern);
    const fixed = await api('rules/1','PATCH',{pattern:'valid',enabled:true});
    assert.equal(fixed.enabled,true);
    assert.equal(fixed.validationError,undefined);
  });
  await t.test('zero cooldown sends both immediate replies', async () => {
    const user = {id:7001,first_name:'Fixture',is_bot:false};
    const updates = [1,2].map(id=>({update_id:id,message:{
      message_id:id,chat:{...user,type:'private'},from:user,text:'ping',date:Math.floor(Date.now()/1000)
    }}));
    await writeFile(updatesFile,JSON.stringify(updates));
    await api('bots/'+first.id+'/sync','POST');
    let replies;
    for (let i=0;i<50;i++) {
      replies=(await api('state')).messages.filter(m=>m.botId===first.id && !m.inbound && m.text===fields.response);
      if (replies.length===2) break;
      await delay(60);
    }
    assert.equal(replies.length,2);
  });
  await t.test('a new bot after disconnect and restart never inherits the old rule', async () => {
    const previousCookie = cookie;
    await api('bots/'+first.id,'DELETE');
    await stop();
    await start();
    assert.equal((await fetch(url+'state',{headers:{cookie:previousCookie}})).status,200);
    assert.equal((await api('bots')).length,0);
    assert.equal((await api('ai/library')).profiles.find(row=>row.id===chosenModel.id).model,'test-deployment');
    assert.equal((await api('user-accounts')).accounts[0].persona.modelId,chosenModel.id);
    const indexHtml = await (await fetch(new URL('/',url),{headers:{cookie}})).text();
    assert.ok(indexHtml.includes('owner draft'));
    assert.ok(indexHtml.includes('tg-bulk-invite-users-v1'));
    assert.ok(indexHtml.includes('tg-bulk-dm-users-v1'));
    const second = await connect('8002');
    assert.notEqual(second.id,first.id);
    await api('bots/'+second.id+'/sync','POST');
    const {rules,messages} = await api('state');
    const {run} = await api('user-accounts/bulk-history?id=fixture-invite');
    assert.equal(run.state, 'unknown');
    assert.equal(run.logs[0].message, 'Fixture log');
    assert.ok(messages.some(m=>m.botId===second.id && m.inbound));
    assert.ok(!messages.some(m=>m.botId===second.id && !m.inbound));
    assert.ok(!rules.some(r=>r.botId===second.id));
  });
});
