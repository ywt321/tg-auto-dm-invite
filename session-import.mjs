import { createHash, pbkdf2Sync } from 'node:crypto';
import initSqlJs from 'sql.js';
import { IGE } from 'teleproto/crypto/IGE.js';
import yauzl from 'yauzl';
import { AccountError } from './personal-accounts.mjs';

const MiB = 1024 * 1024;
export const sessionUploadLimit = 128 * MiB;
export const sessionFormLimit = sessionUploadLimit + 16 * MiB;
const accountLimit = 3000;
const entryLimit = 12000;
const sessionFileLimit = 4 * MiB;
const missingSession = '这份 JSON 是账号资料，请同时选择同名的 .session 文件';
const sqliteHeader = Buffer.from('SQLite format 3\0');
// Production endpoints from Telegram's public configuration and the bundled client's seeds.
const telegramDcs = new Map([
  [1, ['149.154.175.55', '149.154.175.58', '149.154.175.50']],
  [2, ['149.154.167.51', '149.154.167.41']],
  [3, ['149.154.175.100']],
  [4, ['149.154.167.92', '149.154.167.91']],
  [5, ['91.108.56.138', '149.154.171.5']],
]);

export function telegramDcAddresses(dcId) {
  return telegramDcs.get(dcId) ?? [];
}

let sqlite;

function isSqlite(bytes) {
  return bytes.subarray(0, sqliteHeader.length).equals(sqliteHeader);
}

const tdfMagic = Buffer.from('TDF$');
const sha1 = bytes => createHash('sha1').update(bytes).digest();

function sessionFileType(path) {
  const parts = path.split('/');
  const name = parts.at(-1);
  if (name.startsWith('._') || parts.includes('__MACOSX')) return undefined;
  const lower = name.toLowerCase();
  if (lower === 'key_datas') return 'tdata_key';
  if (lower === 'd877f783d5d3ef8cs') return 'tdata_data';
  return lower.match(/\.(session|json)$/)?.[1];
}

const pairingKey = path => path.replace(/\.[^.]+$/, '').toLowerCase();
const dirOf = path => {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx + 1) : '';
};

function buildStringSession(name, dcId, authKey) {
  if (!(authKey instanceof Uint8Array) || authKey.length !== 256 || !authKey.some(Boolean)) {
    return { name, error: '会话里没有有效的 Telegram 授权，请重新登录' };
  }
  const [address] = telegramDcAddresses(dcId);
  if (!address) return { name, error: '此会话使用了不支持的 Telegram 数据中心' };

  // Telethon's version 1 IPv4 StringSession is also accepted by Teleproto.
  const header = Buffer.alloc(7);
  header[0] = dcId;
  header.set(address.split('.').map(Number), 1);
  header.writeUInt16BE(443, 5);
  const key = Buffer.from(authKey);
  const session = '1' + Buffer.concat([header, key]).toString('base64');
  return { name, session, key };
}

function readQByteArray(buf, off) {
  if (off + 4 > buf.length) throw Error('Invalid QByteArray');
  const len = buf.readUInt32BE(off);
  if (len === 0xffffffff) return { val: Buffer.alloc(0), off: off + 4 };
  if (off + 4 + len > buf.length) throw Error('Truncated QByteArray');
  return { val: buf.subarray(off + 4, off + 4 + len), off: off + 4 + len };
}

function readTdfPayload(bytes) {
  if (bytes.length < 24 || !bytes.subarray(0, 4).equals(tdfMagic)) throw Error('Not a TDF file');
  return bytes.subarray(8, bytes.length - 16);
}

function decryptTdataLocal(encrypted, localKey) {
  if (encrypted.length < 32 || (encrypted.length - 16) % 16 !== 0) throw Error('Invalid encrypted block');
  const msgKey = encrypted.subarray(0, 16);
  const shaA = sha1(Buffer.concat([msgKey, localKey.subarray(8, 40)]));
  const shaB = sha1(Buffer.concat([localKey.subarray(40, 56), msgKey, localKey.subarray(56, 72)]));
  const shaC = sha1(Buffer.concat([localKey.subarray(72, 104), msgKey]));
  const shaD = sha1(Buffer.concat([msgKey, localKey.subarray(104, 136)]));
  const aesKey = Buffer.concat([shaA.subarray(0, 8), shaB.subarray(8, 20), shaC.subarray(4, 16)]);
  const aesIv = Buffer.concat([shaA.subarray(8, 20), shaB.subarray(0, 8), shaC.subarray(16, 20), shaD.subarray(0, 8)]);
  const dec = new IGE(aesKey, aesIv).decryptIge(encrypted.subarray(16));
  if (!sha1(dec).subarray(0, 16).equals(msgKey)) throw Error('TData passcode or integrity check failed');
  const len = dec.readUInt32LE(0);
  if (len < 4 || len > dec.length) throw Error('Invalid decrypted length');
  return dec.subarray(4, len);
}

function readTdataSession(name, keyBytes, dataBytes) {
  if (keyBytes.length > sessionFileLimit || dataBytes.length > sessionFileLimit) {
    return { name, error: '单个 tdata 会话文件不能超过 4 MB' };
  }
  let passcodeKey;
  let sessPlain;
  try {
    const kd = readTdfPayload(keyBytes);
    let off = 0;
    const salt = readQByteArray(kd, off); off = salt.off;
    const keyEnc = readQByteArray(kd, off);
    const passHash = createHash('sha512').update(salt.val).update(salt.val).digest();
    const localKey = pbkdf2Sync(passHash, salt.val, 1, 256, 'sha512');
    passcodeKey = decryptTdataLocal(keyEnc.val, localKey);

    const sd = readTdfPayload(dataBytes);
    const sessEnc = readQByteArray(sd, 0);
    sessPlain = decryptTdataLocal(sessEnc.val, passcodeKey);
  } catch {
    return { name, error: 'tdata 已设置本地密码或文件已损坏，暂不支持直接导入' };
  }

  let off = 0;
  while (off + 8 <= sessPlain.length) {
    const blockId = sessPlain.readUInt32BE(off);
    const block = readQByteArray(sessPlain, off + 4);
    off = block.off;
    if (blockId !== 75) continue;
    const inner = block.val;
    if (inner.length < 16) break;
    let p = 0;
    const is64 = inner.readUInt32BE(0) === 0xffffffff && inner.readUInt32BE(4) === 0xffffffff;
    p += is64 ? 16 : 4;
    if (p + 8 > inner.length) break;
    const mainDcId = inner.readUInt32BE(p); p += 4;
    const keysCount = inner.readUInt32BE(p); p += 4;
    let chosenKey = null;
    for (let i = 0; i < keysCount && p + 260 <= inner.length; i++) {
      const dcId = inner.readUInt32BE(p);
      const authKey = inner.subarray(p + 4, p + 260);
      p += 260;
      if (dcId === mainDcId || !chosenKey) {
        chosenKey = { dcId, authKey };
        if (dcId === mainDcId) break;
      }
    }
    if (chosenKey) return buildStringSession(name, chosenKey.dcId, chosenKey.authKey);
  }
  return { name, error: 'tdata 中缺少有效的 Telegram 授权记录' };
}

async function readFiles(files, totalLimit, limitMessage) {
  const pairs = new Set(files.filter(file => file.type === 'session').map(file => pairingKey(file.path)));
  const sessionAccounts = files.filter(file => file.type === 'session' || (file.type === 'json' && !pairs.has(pairingKey(file.path))));
  const tdataGroups = new Map();
  for (const file of files) {
    if (file.type !== 'tdata_key' && file.type !== 'tdata_data') continue;
    const dir = dirOf(file.path);
    const group = tdataGroups.get(dir) || { dir, size: 0 };
    group[file.type] = file;
    group.size += file.size ?? 0;
    tdataGroups.set(dir, group);
  }
  const totalAccounts = sessionAccounts.length + tdataGroups.size;
  if (!totalAccounts) throw new AccountError(400, '未找到 .session 或 tdata 会话文件');
  if (totalAccounts > accountLimit) throw new AccountError(400, `一次最多导入 ${accountLimit} 个账号`);
  const totalBytes = sessionAccounts.reduce((total, file) => total + (file.size ?? 0), 0)
    + [...tdataGroups.values()].reduce((total, g) => total + g.size, 0);
  if (totalBytes > totalLimit) throw new AccountError(413, limitMessage);

  const sessions = [];
  for (const file of sessionAccounts) {
    const name = file.path.replace(/[\x00-\x1f\x7f]/g, '').slice(-160);
    if (file.type === 'json') sessions.push({ name, error: missingSession });
    else if (file.size > sessionFileLimit) sessions.push({ name, error: '单个 .session 文件不能超过 4 MB' });
    else {
      const SQL = await (sqlite ??= initSqlJs());
      try { sessions.push(readSession(SQL, name, await file.read())); }
      catch { sessions.push({ name, error: '无法读取此文件' }); }
    }
  }
  for (const group of tdataGroups.values()) {
    const name = (group.dir ? group.dir.replace(/\/$/, '') : 'tdata').replace(/[\x00-\x1f\x7f]/g, '').slice(-160);
    if (!group.tdata_key || !group.tdata_data) {
      sessions.push({ name, error: 'tdata 缺少 key_datas 或会话数据文件' });
      continue;
    }
    try {
      const [keyBytes, dataBytes] = await Promise.all([group.tdata_key.read(), group.tdata_data.read()]);
      sessions.push(readTdataSession(name, keyBytes, dataBytes));
    } catch {
      sessions.push({ name, error: '无法读取此 tdata 目录' });
    }
  }
  return sessions;
}

function readSession(SQL, name, bytes) {
  if (bytes.length > sessionFileLimit) return { name, error: '单个 .session 文件不能超过 4 MB' };
  if (!isSqlite(bytes)) return { name, error: '文件不是 Telethon SQLite 会话' };
  let database;
  let rows;
  try {
    database = new SQL.Database(bytes);
    database.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON');
    const tables = database.exec("SELECT 1 FROM pragma_table_list WHERE schema = 'main' AND name = 'sessions' AND type = 'table'");
    if (tables.length) rows = database.exec('SELECT dc_id, auth_key FROM main.sessions LIMIT 2')[0]?.values;
  } catch {
    return { name, error: '无法读取此会话数据库' };
  } finally {
    database?.close();
  }
  if (rows?.length !== 1) return { name, error: '文件中缺少唯一的 Telethon 会话记录' };
  const [[dcId, authKey]] = rows;
  return buildStringSession(name, dcId, authKey);
}

async function archiveEntryBytes(archive, entry) {
  const stream = await archive.openReadStreamPromise(entry);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readArchive(bytes) {
  let archive;
  try {
    archive = await yauzl.fromBufferPromise(bytes, { autoClose: false });
    if (archive.entryCount > entryLimit) throw new AccountError(400, 'ZIP 文件条目过多');
    const files = [];
    for await (const entry of archive.eachEntry()) {
      const path = entry.fileName;
      const type = sessionFileType(path);
      if (!type) continue;
      files.push({ path, type, size: type === 'json' ? 0 : entry.uncompressedSize, read: () => archiveEntryBytes(archive, entry) });
    }
    return await readFiles(files, 256 * MiB, 'ZIP 解压后的会话文件总大小不能超过 256 MB');
  } catch (error) {
    if (error instanceof AccountError) throw error;
    throw new AccountError(400, '请选择有效的 ZIP 或 Telethon .session 文件');
  } finally {
    archive?.close();
  }
}

export async function readSessionUpload(bytes) {
  if (!bytes.length) throw new AccountError(400, '请选择 ZIP 或 .session 文件');
  if (isSqlite(bytes)) return [readSession(await (sqlite ??= initSqlJs()), '', bytes)];
  if (bytes.toString('utf8', 0, 128).trimStart().startsWith('{')) throw new AccountError(400, missingSession);
  return readArchive(bytes);
}

export async function readSessionSelection(bytes, contentType) {
  let form;
  try {
    const request = new Request('http://localhost', { method: 'POST', headers: { 'Content-Type': contentType }, body: bytes });
    form = await request.formData();
  } catch {
    throw new AccountError(400, '无法读取所选文件，请重新选择');
  }
  const paths = form.getAll('path');
  const blobs = form.getAll('session');
  if (paths.length > entryLimit) throw new AccountError(400, '所选文件过多');
  let nextBlob = 0;
  const files = paths.map(path => {
    const type = typeof path === 'string' && path.length <= 1024 && sessionFileType(path);
    if (!type) throw new AccountError(400, '所选文件名无效');
    if (type === 'json') return { path, type };
    const file = blobs[nextBlob++];
    if (!file || typeof file === 'string') throw new AccountError(400, '缺少所选的 .session 文件');
    return { path, type, size: file.size, read: async () => Buffer.from(await file.arrayBuffer()) };
  });
  if (nextBlob !== blobs.length) throw new AccountError(400, '文件数量与清单不一致');
  return readFiles(files, sessionUploadLimit, '会话文件总大小不能超过 128 MB');
}
