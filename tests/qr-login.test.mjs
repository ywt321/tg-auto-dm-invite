import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import QRCode from 'qrcode';
import {Api} from 'teleproto';
import {telegramQrProtocol,qrLogins} from '../src/qr-login.mjs';

const credentials={apiId:12345,apiHash:'dummy'};
const wait=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(options={}){
  let now=1700000000000, changed, token=0, saves=0, disconnected=0;
  const user={id:'123',firstName:'测试账号'}, client={disconnect(){disconnected++;}};
  const f={inputs:[],migrations:0,advance(ms){now+=ms;},update(){changed?.();},get saves(){return saves;},get disconnected(){return disconnected;}};
  const protocol={
    listen(c,onChange){changed=onChange;return ()=>{changed=null;};},
    async exchange(){return f.response ? f.response() : {kind:'token',token:Buffer.from([255,++token]),expires:now/1000+30};},
    async migrate(c,r,active){assert.equal(active(),true);f.migrations++;return {kind:'authorized',user};},
    async password(c,keys,pwd){if(pwd!=='example')throw Object.assign(Error('invalid'),{errorMessage:'PASSWORD_HASH_INVALID'});return user;},
  };
  f.api=qrLogins({connect:async()=>client,protocol,render:async uri=>{f.inputs.push(uri);return 'data:image/png;base64,abcdef'+f.inputs.length;},save:async(c,u)=>{saves++;return {id:u.id};},now:()=>now,...options});
  return f;
}
test('expires and refreshes QR image, handles DC migration, and saves once',async()=>{
  const f=fixture(), {loginId:id}=f.api.start(credentials);
  assert.throws(()=>f.api.start(credentials),{status:409});
  await wait();const first=f.api.status(id);
  assert.equal(first.state,'scan');
  assert.match(f.inputs[0],/^tg:\/\/login\?token=[A-Za-z0-9_-]+$/);
  assert.ok(!JSON.stringify(first).includes('tg://'));
  f.advance(30001);assert.equal(f.api.status(id).image,undefined);await wait();
  assert.notEqual(f.api.status(id).image,first.image);
  f.response=()=>({kind:'migrate',dcId:2,token:Buffer.from('mock')});
  f.update();f.update();await wait();
  assert.deepEqual(f.api.status(id).account,{id:'123'});
  assert.equal(f.api.status(id).image,undefined);
  assert.equal(f.migrations,1);assert.equal(f.saves,1);
  f.api.cancel(id);await wait();assert.equal(f.disconnected,0);
});
test('password step clears the QR, accepts retry, and can be cancelled without saving',async()=>{
  const f=fixture(), {loginId:id}=f.api.start(credentials);await wait();
  f.response=()=>{throw Object.assign(Error('needed'),{errorMessage:'SESSION_PASSWORD_NEEDED'});};
  f.update();await wait();
  assert.equal(f.api.status(id).state,'password');assert.equal(f.api.status(id).image,undefined);
  await assert.rejects(f.api.password(id,'wrong'),{message:'两步验证密码不正确'});
  assert.equal(f.api.status(id).state,'password');
  assert.equal((await f.api.password(id,'example')).state,'complete');
  f.api.cancel(id);
  const another=fixture(), {loginId:pending}=another.api.start(credentials);
  another.api.cancel(pending);await wait();
  assert.equal(another.disconnected,1);assert.equal(another.saves,0);
  assert.throws(()=>another.api.status(pending),{status:410});
});
test('flood wait throttles new attempts; expired sessions cannot be reused',async()=>{
  const f=fixture();f.response=()=>{throw Object.assign(Error('rate'),{errorMessage:'FLOOD_WAIT_15'});};
  const {loginId:id}=f.api.start(credentials);await wait();assert.equal(f.api.status(id).state,'failed');
  f.api.cancel(id);f.advance(3001);assert.throws(()=>f.api.start(credentials),{status:429});
  f.advance(15000);delete f.response;
  const next=f.api.start(credentials);await wait();f.advance(300001);
  assert.throws(()=>f.api.status(next.loginId),{status:410});
});
test('a stalled token exchange reports a timeout and ignores the late response',async()=>{
  const f=fixture({telegramTimeoutMs:10});
  let release;
  f.response=()=>new Promise(resolve=>{release=resolve;});
  const {loginId:id}=f.api.start(credentials);
  try {
    await delay(40);
    assert.equal(f.api.status(id).state,'failed');
    assert.match(f.api.status(id).error,/二维码超时/);
    assert.equal(f.disconnected,1);
    release({kind:'authorized',user:{id:'123'}});
    await wait();
    assert.equal(f.saves,0);
  } finally { f.api.cancel(id); }
});
test('Telegram adapter handles real TL object types and renderer returns a local PNG',async()=>{
  const protocol=await telegramQrProtocol();let cb, migrations=0, called=0;
  const token=Buffer.from('example'), auth=new Api.auth.Authorization({user:new Api.User({id:123n,firstName:'Test'})});
  const client={
    addEventHandler(handler){cb=handler;},removeEventHandler(handler){assert.equal(handler,cb);cb=null;},
    async _switchDC(id){assert.equal(id,4);migrations++;},
    async invoke(request){
      if(request instanceof Api.auth.ExportLoginToken)return new Api.auth.LoginTokenMigrateTo({dcId:4,token});
      assert.ok(request instanceof Api.auth.ImportLoginToken);
      return new Api.auth.LoginTokenSuccess({authorization:auth});
    },
  };
  const detach=protocol.listen(client,()=>called++);cb(new Api.UpdateLoginToken());detach();assert.equal(called,1);
  const from=await protocol.exchange(client,credentials);
  const to=await protocol.migrate(client,from,()=>true);
  assert.equal(migrations,1);assert.equal(to.kind,'authorized');assert.equal(String(to.user.id),'123');
  const image=await QRCode.toDataURL('tg://login?token=fixture');assert.match(image,/^data:image\/png;base64,iVBOR/);
});
