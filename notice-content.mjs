import { Api } from 'teleproto';
import { AccountError } from './personal-accounts.mjs';

export const noticeImageLimit = 512 * 1024;
const utc8 = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
const invalid = message => { throw new AccountError(400, message); };

export function normalizeNotice(input) {
  const mode = input?.mode ?? 'text';
  const text = typeof input?.text === 'string' ? input.text.trim() : '';
  const seconds = input?.intervalSeconds ?? 0;
  if (!['text', 'image', 'checklist', 'forward'].includes(mode) || text.length > 3500 || !Number.isInteger(seconds) || seconds < 0 || seconds > 60) invalid('内容类型、正文或固定间隔不正确');
  if (mode === 'forward') {
    const { peer, messageId } = input.source || {};
    if (typeof peer !== 'string' || !/^-?[1-9]\d{0,19}$/.test(peer) || !Number.isInteger(messageId) || messageId < 1 || messageId > 2147483647) invalid('请选择要转发的原消息');
    return { mode, intervalSeconds: seconds, source: { peer, messageId } };
  }
  if (!text && mode !== 'image') invalid('请填写发送内容');
  let link;
  if (input.link != null && mode !== 'image') {
    const { label, url } = input.link;
    let parsed;
    try { if (typeof url === 'string' && url.length <= 1024) parsed = new URL(url); } catch { /* Report an invalid URL below. */ }
    if (typeof label !== 'string' || !label.trim() || label.length > 80 || !parsed || !['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) invalid('链接请使用 HTTP 或 HTTPS，并填写链接文字');
    link = { label: label.trim(), url: parsed.href };
  }
  const vars = Object.create(null);
  if (input.vars !== undefined) {
    if (!input.vars || typeof input.vars !== 'object' || Array.isArray(input.vars) || Object.keys(input.vars).length > 12) invalid('自定义变量最多 12 项');
    for (const [key, value] of Object.entries(input.vars).sort(([a],[b]) => a.localeCompare(b))) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key) || typeof value !== 'string' || value.length > 160 || ['time','username','name','target','link'].includes(key)) invalid('自定义变量名称或值不正确');
      vars[key] = value;
    }
  }
  let image;
  if (mode === 'image') {
    const data = input.image;
    if (typeof data !== 'string' || !data || data.length % 4 || data.length > Math.ceil(noticeImageLimit / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) invalid('请选择不超过 512 KB 的 PNG 或 JPEG 图片');
    const bytes = Buffer.from(data, 'base64');
    const png = bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (bytes.length < 20 || bytes.length > noticeImageLimit || (!png && !jpg)) invalid('图片必须为 PNG 或 JPEG，且不超过 512 KB');
    image = { data, name: png ? 'notice.png' : 'notice.jpg' };
  }
  return { mode, text, intervalSeconds: seconds, link, linkPreview: input.linkPreview === true && mode !== 'image', vars, image };
}

export function renderNotice(content, { id, title, username }, timestamp) {
  const handle = /^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(username || '') ? username : '';
  const vars = { ...content.vars, time: `${utc8.format(timestamp)} (UTC+8)`, username: handle ? `@${handle}` : '', name: title, target: handle ? `@${handle}` : title || id, link: handle ? `https://t.me/${handle}` : '' };
  const fill = value => value.replace(/\{([A-Za-z][A-Za-z0-9_]{0,31})\}/g, (whole, key) => Object.hasOwn(vars, key) ? vars[key] : whole);
  let text = fill(content.text).trim();
  if (content.mode === 'checklist') text = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(s => `☐ ${s}`).join('\n');
  const label = content.link ? fill(content.link.label).trim() : '';
  if (!text && !label && content.mode !== 'image') invalid('替换变量后没有可发送的内容');
  const offset = text.length + (text && label ? 1 : 0);
  const message = [text, label].filter(Boolean).join('\n');
  if (message.length > (content.mode === 'image' ? 1024 : 4096)) invalid('替换变量后内容过长，请缩短正文');
  const entities = label ? [new Api.MessageEntityTextUrl({ offset, length: label.length, url: content.link.url })] : [];
  return { message, entities, linkLabel: label, linkUrl: label ? content.link.url : '' };
}
