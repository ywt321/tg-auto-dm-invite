import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { createWorkspace } from './workspace-runtime.mjs';

const derive = promisify(scrypt);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'public');
const dataDir = path.resolve(process.env.TG_DATA_DIR || path.join(root, 'data'));
const registry = path.join(dataDir, 'workspace-users.json');
const sessionFile = path.join(dataDir, 'workspace-sessions.json');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4173);
const sessions = new Map();
const failures = new Map();
const workspaces = new Map();
const lifetime = 30 * 24 * 3600_000;
let registering = Promise.resolve();
let savingSessions = Promise.resolve();
await mkdir(dataDir, { recursive: true });
let users;
try { users = JSON.parse(await readFile(registry, 'utf8')); }
catch (e) { if (e.code !== 'ENOENT') throw e; users = []; }
if (!Array.isArray(users) || users.some(u => !u.id || !u.name || !u.hash)) throw Error('登录账号文件损坏，请检查备份');
const sessionKey = token => createHash('sha256').update(token).digest('hex');
try {
  const saved = JSON.parse(await readFile(sessionFile, 'utf8'));
  const now = Date.now();
  if (Array.isArray(saved)) {
    for (const entry of saved) {
      if (entry && typeof entry.id === 'string' && entry.until > now && users.some(u => u.id === entry.userId)) {
        sessions.set(entry.id, { userId: entry.userId, until: entry.until });
      }
    }
  }
} catch {}
function persistSessions() {
  const payload = JSON.stringify([...sessions.entries()].map(([id, v]) => ({ id, userId: v.userId, until: v.until })));
  savingSessions = savingSessions.then(async () => {
    await writeFile(sessionFile + '.tmp', payload, { mode: 0o600 });
    await rename(sessionFile + '.tmp', sessionFile);
  }).catch(() => {});
  return savingSessions;
}

function workspace(user) {
  if (!workspaces.has(user.id)) {
    const directory = user.owner ? dataDir : path.join(dataDir, 'users', user.id);
    workspaces.set(user.id, createWorkspace(directory, { id:user.id, name:user.name, owner:!!user.owner }).catch(error => {
      workspaces.delete(user.id);
      throw error;
    }));
  }
  return workspaces.get(user.id);
}
function failure(status, message) { return Object.assign(new Error(message), { status }); }
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
function fromLocalMachine(req) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && ['localhost','127.0.0.1','[::1]'].some(name => req.headers.host === name + ':' + port)
    && !req.headers.forwarded && !req.headers['x-forwarded-for'];
}
async function credentials(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw failure(415,'请使用 JSON 提交登录信息');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    if ((size += chunk.length) > 4096) throw failure(413,'登录请求过大');
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks)); } catch { throw failure(400,'登录信息格式错误'); }
  const name = String(input?.username || '').trim().normalize('NFKC');
  const password = input?.password;
  if (!/^[\p{L}\p{N}_.@-]{1,64}$/u.test(name) || typeof password !== 'string' || !password.length || password.length > 256) throw failure(400,'请填写有效账号和密码');
  return { name, password };
}
const canonical = name => name.toLowerCase();
async function register(name, password) {
  if (password.length < 8) throw failure(400,'密码至少需要 8 个字符');
  if (users.some(u => canonical(u.name) === canonical(name))) throw failure(409,'该账号已存在');
  const salt = randomBytes(16).toString('hex');
  const hash = (await derive(password, salt, 64)).toString('hex');
  const user = { id:randomUUID(), owner:!users.length, name, salt, hash };
  const next = [...users, user];
  await writeFile(registry + '.tmp', JSON.stringify(next), {mode:0o600});
  await rename(registry + '.tmp', registry);
  users = next;
  return user;
}
function cookie(token, age) {
  return 'tg_workspace=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age;
}
const dummySalt = randomBytes(16).toString('hex');
setInterval(() => {
  let pruned = false;
  for (const [id, v] of sessions) if (v.until <= Date.now()) { sessions.delete(id); pruned = true; }
  for (const [id, v] of failures) if (v.until <= Date.now()) failures.delete(id);
  if (pruned) void persistSessions();
}, 60_000).unref();

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  try {
    const route = new URL(req.url, 'http://localhost').pathname;
    const origin = req.headers.origin;
    if (req.headers['sec-fetch-site'] === 'cross-site' || (origin && !['http://','https://'].some(p => origin === p + req.headers.host))) throw failure(403,'请从工作台地址访问');
    const token = /(?:^|;\s*)tg_workspace=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    const tokenKey = token ? sessionKey(token) : null;
    const session = tokenKey ? sessions.get(tokenKey) : null;
    let user = session?.until > Date.now() ? users.find(u => u.id === session.userId) : null;
    if (user && session.until - Date.now() < lifetime / 2) {
      session.until = Date.now() + lifetime;
      res.setHeader('Set-Cookie', cookie(token, lifetime / 1000));
      void persistSessions();
    }
    if (route === '/api/health' && req.method === 'GET') return json(res,200,{ok:true});
    if (req.method === 'POST' && ['/auth/login','/auth/register'].includes(route)) {
      const { name, password } = await credentials(req);
      if (route.endsWith('register')) {
        if (!fromLocalMachine(req)) throw failure(403,'请在运行工作台的电脑上创建账号');
        const task = registering.then(() => register(name,password));
        registering = task.catch(() => {});
        user = await task;
      } else {
        const address = req.socket.remoteAddress;
        let attempts = failures.get(address);
        if (!attempts || attempts.until <= Date.now()) failures.set(address, attempts = {count:0, until:Date.now()+300_000});
        if (attempts.count >= 20) throw failure(429,'尝试次数过多，请稍后再试');
        attempts.count++;
        user = users.find(u => canonical(u.name) === canonical(name));
        const hash = await derive(password, user?.salt || dummySalt, 64);
        if (!user || !timingSafeEqual(hash,Buffer.from(user.hash,'hex'))) throw failure(401,'账号或密码错误');
        failures.delete(address);
      }
      await workspace(user);
      if (tokenKey) sessions.delete(tokenKey);
      const id = randomBytes(32).toString('hex');
      sessions.set(sessionKey(id), {userId:user.id, until:Date.now()+lifetime});
      await persistSessions();
      res.setHeader('Set-Cookie',cookie(id,lifetime/1000));
      return json(res,200,{ok:true});
    }
    if (route === '/v1/chat/completions') {
      const id = /^Bearer tgk_([a-f0-9-]{36})\./.exec(req.headers.authorization || '')?.[1];
      user = id && users.find(u => u.id === id);
      if (!user) throw failure(401,'无效的模型访问 Key');
      return await (await workspace(user))(req,res);
    }
    const expected = req.headers['x-workspace-user'];
    if (expected && expected !== user?.id) throw failure(401,'登录账号已变更，请重新打开工作台');
    if (route === '/auth/logout' && req.method === 'POST') {
      if (tokenKey) {
        sessions.delete(tokenKey);
        await persistSessions();
      }
      res.setHeader('Set-Cookie',cookie('',0));
      return json(res,200,{ok:true});
    }
    if (!user) {
      if (route === '/' && req.method === 'GET') {
        const page = await readFile(path.join(publicDir,'login.html'),'utf8');
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
        return res.end(page.replace('<!--setup-->',users.length ? '' : '<p>首次使用，请在本机创建账号以接管原工作台数据。</p>'));
      }
      throw failure(401,'请先登录工作台');
    }
    return await (await workspace(user))(req,res);
  } catch (e) {
    if (!e.status) console.error('工作台请求失败',e.message);
    if (e.status === 401 && !res.headersSent) res.setHeader('X-Workspace-Login','required');
    if (!res.headersSent) json(res,e.status || 500,{error:e.status ? e.message : '工作台数据读取或保存失败，请检查服务日志'});
    else res.end();
  }
});
// Restore scheduled work even when its owner has no active browser session.
for (const user of users) await workspace(user);
server.listen(port,host,() => console.log(`TG workspace running at http://${host}:${port}`));
