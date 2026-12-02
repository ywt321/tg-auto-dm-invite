import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, pbkdf2Sync } from 'node:crypto';
import initSqlJs from 'sql.js';
import { IGE } from 'teleproto/crypto/IGE.js';
import { StringSession } from 'teleproto/sessions';
import { readSessionSelection, readSessionUpload, telegramDcAddresses } from '../src/session-import.mjs';

test('Telethon imports retain the authorization key and use a trusted endpoint in the original DC', async () => {
  const SQL = await initSqlJs();
  const database = new SQL.Database();
  const key = Buffer.alloc(256, 42);
  try {
    database.run('CREATE TABLE sessions (dc_id INTEGER, server_address TEXT, port INTEGER, auth_key BLOB)');
    for (const [dcId, endpoint] of [[1,'149.154.175.55'],[4,'149.154.167.92'],[5,'91.108.56.138']]) {
      database.run('DELETE FROM sessions');
      database.run('INSERT INTO sessions VALUES (?, ?, ?, ?)', [dcId, '127.0.0.1', 1, key]);
      const [row] = await readSessionUpload(Buffer.from(database.export()));
      const imported = new StringSession(row.session);
      await imported.load();
      assert.equal(imported.dcId, dcId);
      assert.equal(imported.serverAddress, endpoint);
      assert.equal(imported.port, 443);
      assert.deepEqual(imported.authKey.getKey(), key);
      assert.ok(telegramDcAddresses(dcId).length > 1);
    }
    database.run('UPDATE sessions SET dc_id = 99');
    const [unsupported] = await readSessionUpload(Buffer.from(database.export()));
    assert.match(unsupported.error, /不支持的 Telegram 数据中心/);
  } finally {
    database.close();
  }
});

test('tdata folder selection decrypts key_datas and D877F783D5D3EF8Cs into a Teleproto StringSession', async () => {
  const sha1 = b => createHash('sha1').update(b).digest();
  const qBytes = b => {
    const h = Buffer.alloc(4);
    h.writeUInt32BE(b.length, 0);
    return Buffer.concat([h, b]);
  };
  const encryptLocal = (plain, localKey) => {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(4 + plain.length, 0);
    const padLen = (16 - ((4 + plain.length) % 16)) % 16;
    const full = Buffer.concat([lenBuf, plain, Buffer.alloc(padLen)]);
    const msgKey = sha1(full).subarray(0, 16);
    const shaA = sha1(Buffer.concat([msgKey, localKey.subarray(8, 40)]));
    const shaB = sha1(Buffer.concat([localKey.subarray(40, 56), msgKey, localKey.subarray(56, 72)]));
    const shaC = sha1(Buffer.concat([localKey.subarray(72, 104), msgKey]));
    const shaD = sha1(Buffer.concat([msgKey, localKey.subarray(104, 136)]));
    const aesKey = Buffer.concat([shaA.subarray(0, 8), shaB.subarray(8, 20), shaC.subarray(4, 16)]);
    const aesIv = Buffer.concat([shaA.subarray(8, 20), shaB.subarray(0, 8), shaC.subarray(16, 20), shaD.subarray(0, 8)]);
    return Buffer.concat([msgKey, new IGE(aesKey, aesIv).encryptIge(full)]);
  };
  const wrapTdf = payload => Buffer.concat([Buffer.from('TDF$'), Buffer.from([1, 0, 0, 0]), payload, Buffer.alloc(16)]);

  const salt = Buffer.alloc(32, 7);
  const passcodeKey = Buffer.alloc(256, 9);
  const passHash = createHash('sha512').update(salt).update(salt).digest();
  const localKey = pbkdf2Sync(passHash, salt, 1, 256, 'sha512');
  const keyDatas = wrapTdf(Buffer.concat([qBytes(salt), qBytes(encryptLocal(passcodeKey, localKey))]));

  const authKey = Buffer.alloc(256, 77);
  const inner = Buffer.alloc(16 + 4 + 4 + 4 + 256);
  inner.fill(0xff, 0, 8);
  inner.writeUInt32BE(5, 16);
  inner.writeUInt32BE(1, 20);
  inner.writeUInt32BE(5, 24);
  authKey.copy(inner, 28);
  const blockHdr = Buffer.alloc(4);
  blockHdr.writeUInt32BE(75, 0);
  const sessFile = wrapTdf(qBytes(encryptLocal(Buffer.concat([blockHdr, qBytes(inner)]), passcodeKey)));

  const form = new FormData();
  form.append('path', 'acct1/tdata/key_datas');
  form.append('session', new Blob([keyDatas]), 'key_datas');
  form.append('path', 'acct1/tdata/D877F783D5D3EF8Cs');
  form.append('session', new Blob([sessFile]), 'D877F783D5D3EF8Cs');
  form.append('path', 'acct2/tdata/D877F783D5D3EF8Cs');
  form.append('session', new Blob([sessFile]), 'D877F783D5D3EF8Cs');
  const req = new Request('http://localhost', { method: 'POST', body: form });
  const results = await readSessionSelection(Buffer.from(await req.arrayBuffer()), req.headers.get('content-type'));
  assert.equal(results.length, 2);
  assert.equal(results[0].name, 'acct1/tdata');
  const imported = new StringSession(results[0].session);
  await imported.load();
  assert.equal(imported.dcId, 5);
  assert.deepEqual(imported.authKey.getKey(), authKey);
  assert.match(results[1].error, /缺少 key_datas/);
});
