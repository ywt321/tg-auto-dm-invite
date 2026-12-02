const PersonalChats = (() => {
  const interval = 15_000;
  const retryIntervals = [2500, 5000, 10_000];
  const syncKey = 'tg-chat-autosync';
  function autoSyncEnabled() {
    try { return workspaceStore.getItem(syncKey) !== 'off'; } catch { return true; }
  }
  const typeName = { private: '私聊', group: '群组', channel: '频道' };
  const kindName = { photo: '图片', file: '媒体 / 文件', poll: '投票', media: '媒体消息', service: '系统消息' };
  const time = value => value ? new Date(value * 1000).toLocaleString('zh-CN', { hour12: false }) : '';
  const clock = value => value ? new Date(value * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  const day = value => {
    if (!value) return '';
    const date = new Date(value * 1000);
    return date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  };
  const listTime = value => value && new Date().toDateString() === new Date(value * 1000).toDateString() ? clock(value) : day(value);
  const icons = { search: 'search', refresh: 'refresh-cw', pause: 'pause', play: 'play', back: 'arrow-left', profile: 'info', send: 'send', reply: 'reply', close: 'x', pin: 'pin', verified: 'check', group: 'users', chat: 'messages-square', select: 'list-checks' };
  const icon = name => `<svg class="pc-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="/lucide-sprite.svg#${icons[name]}"></use></svg>`;
  const asset = (ctx, key) => `/api/user-accounts/${encodeURIComponent(ctx.id)}/image?${new URLSearchParams({ key })}`;
  const avatar = (ctx, peer, size = 'row') => {
    const hue = Array.from(String(peer.id || peer.title || '')).reduce((n, c) => (n * 31 + c.codePointAt(0)) % 360, 136);
    const letter = Array.from(peer.title || '?').slice(0, 1).join('').toUpperCase();
    return `<span class="pc-photo pc-photo-${size}" style="--pc-hue:${hue}" aria-hidden="true">${esc(letter)}${peer.avatar ? `<img src="${esc(asset(ctx, peer.avatar))}" alt="" loading="lazy" decoding="async">` : ''}</span>`;
  };
  const badge = peer => peer.verified ? `<span class="pc-verified" title="已验证">${icon('verified')}</span>` : '';
  const hint = dialog => dialog.members != null && dialog.type !== 'private' ? `${dialog.members.toLocaleString('zh-CN')} ${dialog.type === 'channel' ? '位订阅者' : '位成员'}` : dialog.username ? `@${dialog.username}` : dialog.bot ? '机器人' : typeName[dialog.type];
  let current;
  let preferred;

  function stop() {
    current?.controller.abort();
    clearTimeout(current?.timer);
    current = null;
  }

  function open(id, type = '', { dialog, folder = 0, broadcast = false } = {}) {
    stop();
    preferred = { id, type, dialog, folder };
    if (broadcast) {
      history.replaceState(null, '', '#broadcast-speakers');
      setView('messages', { preserveHash: true });
    } else setView('personal-chats');
  }

  async function request(ctx, path, body) {
    let response;
    try {
      response = await fetch(`/api/user-accounts${path}`, {
        signal: ctx.controller.signal, cache: 'no-store',
        ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new Error(`连不上本地工作台（${location.host}）`);
    }
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(value.error || '同步失败'), value, { status: response.status });
    return value;
  }

  function start(host = content, groupsOnly = false) {
    if (current?.root.parentElement === host && !preferred) return;
    stop();
    const { id = '', type = '', dialog, folder = 0 } = preferred || {};
    preferred = null;
    if (!groupsOnly) crumb.textContent = '工作台 / 消息中心 / 个人会话';
    host.innerHTML = `
      <section class="pc" id="personalChats" aria-label="${groupsOnly ? '群内发言人' : '个人会话'}">
        <div class="pc-toolbar">
          <div class="pc-workspace" ${groupsOnly ? 'hidden' : ''}>${icon('chat')}<h1>消息中心</h1></div>
          <label class="pc-account"><span data-pc="account-photo"></span><select data-pc="account" aria-label="个人账号"><option value="">正在读取…</option></select></label>
          <div class="pc-sync-controls">
            <button class="pc-icon-btn" data-pc="refresh" type="button" title="手动同步会话" aria-label="手动同步会话">${icon('refresh')}</button>
            <button class="pc-icon-btn" data-pc="auto" type="button"></button>
          </div>
          <button class="pc-link" data-pc="reconnect" type="button" hidden>重连</button>
          <span class="pc-status" data-pc="status" role="status">正在读取账号…</span>
          <button class="pc-link pc-bot" data-pc="bot-link" type="button" data-go="inbox" ${groupsOnly ? 'hidden' : ''}>Bot 消息</button>
        </div>
        <div class="pc-panes">
          <div class="pc-side">
            <div class="pc-side-search"><label>${icon('search')}<input data-pc="search" type="search" aria-label="${groupsOnly ? '筛选已加载群组' : '筛选已加载会话'}" placeholder="${groupsOnly ? '搜索群组' : '搜索会话'}" autocomplete="off"></label></div>
            <div class="pc-filters">
              <div class="pc-segments" aria-label="会话范围" ${groupsOnly ? 'hidden' : ''}><button data-pc="all" type="button">全部</button><button data-pc="groups" type="button">已加入群组</button></div>
              <select class="field" data-pc="type" aria-label="会话类型" ${groupsOnly ? 'hidden' : ''}><option value="">全部类型</option><option value="private">私聊</option><option value="joined">群组和频道</option><option value="group">群组</option><option value="channel">频道</option></select>
              <select class="field" data-pc="folder" aria-label="会话文件夹"><option value="0">主列表</option><option value="1">已归档</option></select>
            </div>
            <div class="pc-list" data-pc="list" aria-label="会话列表"></div>
            <button class="btn small pc-more" data-pc="more" type="button" hidden>更多会话</button>
          </div>
          <div class="pc-thread" data-pc="thread">
            <div class="pc-thread-header">
              <button class="pc-icon-btn pc-back" type="button" data-pc="back" title="返回会话" aria-label="返回会话">${icon('back')}</button>
              <button class="pc-peer-head" type="button" data-pc="peer-head" aria-label="打开会话资料" disabled><span data-pc="thread-avatar"></span><span class="pc-peer-title"><strong data-pc="title">聊天记录</strong><small data-pc="subtitle"></small></span></button>
              <button class="pc-icon-btn" data-pc="search-chat" type="button" title="搜索聊天记录" aria-label="搜索聊天记录" disabled>${icon('search')}</button>
              ${groupsOnly ? '' : `<button class="pc-icon-btn" data-pc="speakers" type="button" title="群内发言人（已加载消息）" aria-label="群内发言人" hidden>${icon('group')}</button>`}
              <button class="pc-icon-btn" data-pc="info" type="button" title="会话资料" aria-label="会话资料" disabled>${icon('profile')}</button>
            </div>
            ${groupsOnly ? `<div class="pc-speaker-bar" data-pc="speaker-bar" hidden><div><b>群内发言人</b><span data-pc="speaker-count" role="status"></span></div><button class="pc-link" data-pc="speakers" type="button">${icon('group')} 查看名单</button></div>` : ''}
            <form class="pc-lookup" data-pc="lookup" hidden><input data-pc="query" type="search" aria-label="搜索本会话" placeholder="搜索本会话" maxlength="120" required><button type="submit" class="pc-link">搜索</button><button type="button" class="pc-icon-btn" data-pc="close-search" aria-label="关闭搜索">${icon('close')}</button></form>
            <button class="pc-pinned" data-pc="pinned" type="button" hidden></button>
            <div class="pc-thread-alert" data-pc="message-status" role="status" hidden></div>
            <div class="pc-wall">
              <button class="pc-more pc-older" data-pc="older" type="button" hidden>更早的消息</button>
              <div class="pc-history" data-pc="history" tabindex="0" aria-label="聊天记录"></div>
            </div>
            <div data-pc="reply-box" class="pc-reply-box" hidden><span data-pc="reply-label"></span><button data-pc="cancel-reply" class="pc-icon-btn" type="button" aria-label="取消引用">${icon('close')}</button></div>
            <form data-pc="compose" class="pc-compose" hidden><textarea data-pc="text" rows="1" maxlength="4096" aria-label="消息正文" placeholder="输入消息…" required></textarea><button data-pc="send" type="submit" class="pc-icon-btn pc-send" aria-label="发送消息" title="发送消息">${icon('send')}</button></form>
          </div>
        </div>
        <dialog class="pc-popup" data-pc="popup" aria-labelledby="pc-profile-title"><div class="pc-popup-top"><b id="pc-profile-title">资料</b><button type="button" data-pc="close-profile" class="pc-icon-btn" aria-label="关闭资料">${icon('close')}</button></div><div data-pc="profile" class="pc-profile"></div></dialog>
      </section>`;
    const root = host.querySelector('#personalChats');
    const ctx = { root, groupsOnly, controller: new AbortController(), accounts: null, id, folder, dialogs: new Map(dialog ? [[dialog.id, dialog]] : []), first: [], next: null, paged: !!dialog, peer: dialog?.id || '', messages: [], before: null, fresh: 0, failures: 0, auto: autoSyncEnabled() };
    ctx.el = Object.fromEntries([...root.querySelectorAll('[data-pc]')].map(el => [el.dataset.pc, el]));
    current = ctx;
    ctx.el.type.value = groupsOnly ? 'group' : type;
    ctx.el.folder.value = String(folder);
    if (dialog) root.classList.add('pc-active');
    ctx.el.account.onchange = () => reset(ctx, ctx.el.account.value, 0);
    ctx.el.folder.onchange = () => reset(ctx, ctx.id, Number(ctx.el.folder.value));
    ctx.el.type.onchange = ctx.el.search.oninput = () => drawDialogs(ctx);
    ctx.el.all.onclick = () => { ctx.el.type.value = ''; drawDialogs(ctx); };
    ctx.el.groups.onclick = () => { ctx.el.type.value = 'joined'; drawDialogs(ctx); };
    ctx.el.refresh.onclick = () => resumeSync(ctx);
    ctx.el.auto.onclick = () => {
      ctx.auto = !ctx.auto;
      try { workspaceStore.setItem(syncKey, ctx.auto ? 'on' : 'off'); } catch { /* This page still keeps the setting. */ }
      drawAutoSync(ctx);
      if (ctx.auto) resumeSync(ctx);
      else {
        clearTimeout(ctx.timer);
        if (!ctx.running && !ctx.disconnected) setSyncStatus(ctx, '自动同步已暂停');
        drawDialogs(ctx);
      }
    };
    drawAutoSync(ctx);
    ctx.el.reconnect.onclick = () => {
      if (ctx.accounts?.find(a => a.id === ctx.id)?.connection === 'relogin') return setView('accounts');
      enqueue(ctx, 'reconnect');
    };
    ctx.el.more.onclick = () => enqueue(ctx, 'more');
    ctx.el.older.onclick = () => enqueue(ctx, 'older');
    ctx.el.back.onclick = () => ctx.root.classList.remove('pc-active');
    ctx.el['peer-head'].onclick = ctx.el.info.onclick = () => showProfile(ctx, ctx.dialogs.get(ctx.peer));
    ctx.el.speakers.onclick = () => showSpeakers(ctx);
    ctx.el.profile.onclick = event => {
      const button = event.target.closest('[data-speaker-profile], [data-speaker-reply], [data-speaker-dm]');
      if (!button) return;
      const message = ctx.messages.find(m => m.id === Number(button.dataset.speakerProfile || button.dataset.speakerReply || button.dataset.speakerDm));
      if (!message?.author || ctx.dialogs.get(ctx.peer)?.type !== 'group') return;
      if (button.dataset.speakerProfile) showProfile(ctx, message.author);
      else if (button.dataset.speakerDm) showSpeakerDm(ctx, message);
      else if (!ctx.disconnected && !ctx.el.compose.hidden) {
        ctx.el.popup.close();
        ctx.reply = message;
        drawReply(ctx);
        ctx.el.text.focus();
      }
    };
    ctx.el['close-profile'].onclick = () => ctx.el.popup.close();
    ctx.el.popup.addEventListener('cancel', event => { if (ctx.dmSending) event.preventDefault(); });
    ctx.el.popup.addEventListener('close', () => { if (!ctx.running) arm(ctx); });
    ctx.el['search-chat'].onclick = () => { ctx.el.lookup.hidden = false; ctx.el.query.focus(); };
    ctx.el.lookup.onsubmit = event => {
      event.preventDefault();
      const query = ctx.el.query.value.trim();
      if (!query || !ctx.peer) return;
      ctx.chatQuery = query;
      ctx.historyLoaded = false;
      ctx.messages = [];
      ctx.before = null;
      drawHistory(ctx);
      enqueue(ctx, 'history');
    };
    ctx.el['close-search'].onclick = () => {
      ctx.el.lookup.hidden = true;
      ctx.el.query.value = '';
      if (!ctx.chatQuery) return;
      ctx.chatQuery = '';
      ctx.historyLoaded = false;
      ctx.messages = [];
      ctx.before = null;
      drawHistory(ctx);
      enqueue(ctx, 'history');
    };
    ctx.el.pinned.onclick = () => {
      if (ctx.pinned && !jumpTo(ctx, ctx.pinned.id)) showMessagePreview(ctx, ctx.pinned);
    };
    ctx.el.history.onclick = event => {
      const photo = event.target.closest('[data-image]');
      const author = event.target.closest('[data-author]');
      const reply = event.target.closest('[data-reply]');
      const quote = event.target.closest('[data-quote]');
      if (photo) showMessagePreview(ctx, ctx.messages.find(m => m.id === Number(photo.dataset.image)));
      if (author) showProfile(ctx, ctx.messages.find(m => m.id === Number(author.dataset.author))?.author);
      if (quote && !jumpTo(ctx, Number(quote.dataset.quote))) toast('这条原消息不在已加载的记录中');
      if (reply) {
        ctx.reply = ctx.messages.find(m => m.id === Number(reply.dataset.reply));
        drawReply(ctx);
        ctx.el.text.focus();
      }
    };
    ctx.el['cancel-reply'].onclick = () => { ctx.reply = null; drawReply(ctx); };
    ctx.el.compose.onsubmit = event => {
      event.preventDefault();
      const text = ctx.el.text.value.trim();
      const reply = ctx.reply?.id;
      if (!text || !ctx.peer || ctx.sending || ctx.sendInput || ctx.disconnected) return;
      const prior = ctx.previousSend;
      ctx.sendInput = { text, reply, nonce: prior?.text === text && prior?.reply === reply ? prior.nonce : crypto.randomUUID() };
      enqueue(ctx, 'send');
    };
    ctx.el.text.onkeydown = event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        ctx.el.compose.requestSubmit();
      }
    };
    root.addEventListener('error', event => {
      if (event.target instanceof HTMLImageElement) event.target.hidden = true;
    }, true);
    ctx.el.list.onclick = e => {
      const row = e.target.closest('[data-peer]');
      if (!row || !ctx.dialogs.has(row.dataset.peer)) return;
      ctx.root.classList.add('pc-active');
      if (ctx.peer === row.dataset.peer && ctx.historyLoaded && !ctx.el['message-status'].textContent) return;
      clearThread(ctx);
      ctx.peer = row.dataset.peer;
      drawDialogs(ctx);
      drawHistory(ctx, 'bottom');
      enqueue(ctx, 'history');
    };
    drawDialogs(ctx);
    drawHistory(ctx);
    enqueue(ctx, 'refresh');
  }

  function reset(ctx, id, folder) {
    ctx.controller.abort();
    ctx.controller = new AbortController();
    ctx.id = id;
    ctx.folder = folder;
    ctx.el.folder.value = String(folder);
    ctx.el.search.value = '';
    ctx.dialogs.clear();
    ctx.first = [];
    ctx.next = null;
    ctx.paged = false;
    ctx.loaded = false;
    clearThread(ctx);
    ctx.root.classList.remove('pc-active');
    ctx.fresh = 0;
    ctx.failures = 0;
    ctx.dialogError = '';
    ctx.blockedUntil = 0;
    ctx.disconnected = false;
    ctx.pending = null;
    ctx.running = null;
    updateConnection(ctx);
    drawDialogs(ctx);
    drawHistory(ctx);
    enqueue(ctx, 'refresh');
  }

  function clearThread(ctx) {
    ctx.peer = '';
    ctx.messages = [];
    ctx.before = null;
    ctx.historyLoaded = false;
    ctx.pinned = null;
    ctx.pinnedChecked = false;
    ctx.chatQuery = '';
    ctx.reply = null;
    ctx.sendInput = null;
    ctx.previousSend = null;
    ctx.sending = false;
    ctx.el.lookup.hidden = true;
    ctx.el.query.value = '';
    ctx.el.text.value = '';
    ctx.el.text.disabled = false;
    ctx.el.send.disabled = false;
    ctx.el.popup.close();
    setHistoryStatus(ctx, '');
    drawReply(ctx);
  }

  function updateConnection(ctx) {
    const account = ctx.accounts?.find(a => a.id === ctx.id);
    const name = account ? accountLabel(account) : '';
    const photo = name ? avatar(ctx, {id: ctx.id, title: name}, 'account') : '';
    if (ctx.accountPhoto !== photo) { ctx.el['account-photo'].innerHTML = photo; ctx.accountPhoto = photo; }
    ctx.el.reconnect.hidden = !account || account.connected;
    ctx.el.reconnect.textContent = account?.connection === 'relogin' ? '重新登录' : '重连';
    ctx.el.reconnect.disabled = account?.connection === 'restoring';
  }

  function drawReply(ctx) {
    ctx.el['reply-box'].hidden = !ctx.reply;
    ctx.el['reply-label'].textContent = ctx.reply ? `回复 ${ctx.reply.outgoing ? '我' : ctx.reply.sender || '消息'} · ${ctx.reply.text || kindName[ctx.reply.kind] || '消息'}` : '';
  }

  function renderPopup(ctx, heading, markup, { speakers = false } = {}) {
    ctx.el.popup.classList.toggle('pc-popup-speakers', speakers);
    ctx.el.popup.querySelector('#pc-profile-title').textContent = heading;
    ctx.el.profile.innerHTML = markup;
    if (!ctx.el.popup.open) ctx.el.popup.showModal();
  }

  function showProfile(ctx, contact) {
    if (!contact) return;
    ctx.profileId = contact.id;
    drawProfile(ctx, contact, '正在读取资料…');
    enqueue(ctx, 'profile');
  }

  function groupSpeakers(ctx) {
    const recent = new Map();
    for (const message of ctx.messages) {
      const author = message.author;
      if (message.outgoing || message.kind === 'service' || author?.type !== 'private' || !author.id || author.self || author.bot) continue;
      const prior = recent.get(author.id);
      if (!prior || (!prior.author.canPrivateMessage && author.canPrivateMessage)) recent.set(author.id, message);
    }
    return [...recent.values()];
  }

  function speakerStats(rows) {
    return `已加载消息 · ${rows.length} 人发言 · ${rows.filter(({ author }) => author.canPrivateMessage).length} 人有私信入口`;
  }

  function showSpeakers(ctx) {
    const group = ctx.dialogs.get(ctx.peer);
    if (group?.type !== 'group') return;
    const { id: accountId, folder } = ctx;
    ctx.profileId = null;
    const rows = groupSpeakers(ctx);
    const canReply = !ctx.disconnected && !ctx.el.compose.hidden;
    const openBatch = typeof PersonalNotices !== 'undefined' ? PersonalNotices.openFromSpeakers : null;
    const canBatch = () => typeof openBatch === 'function' && !ctx.disconnected;
    const selected = new Set();
    renderPopup(ctx, '群内发言人', `<div class="pc-speaker-panel">
      <p>${speakerStats(rows)}</p>
      <div class="pc-speaker-tools" ${rows.length ? '' : 'hidden'}><input class="field" type="search" aria-label="搜索群内发言人" placeholder="搜索姓名或用户名"><label><input type="checkbox">仅看有私信入口</label></div>
      <div class="pc-speaker-batch"><button type="button" class="btn small" data-speaker-all title="选中当前筛选结果中有私信入口的人" disabled>${icon('select')} 一键全选</button><button type="button" class="btn small primary" data-speaker-create disabled>${icon('chat')} 写私信</button><output class="sub" data-speaker-count>已选 0 人</output></div>
      <div class="pc-speaker-results" data-pc-speaker-results></div></div>`, { speakers: true });
    const search = ctx.el.profile.querySelector('[type=search]');
    const onlyDm = ctx.el.profile.querySelector('[type=checkbox]');
    const results = ctx.el.profile.querySelector('[data-pc-speaker-results]');
    const selectAll = ctx.el.profile.querySelector('[data-speaker-all]');
    const create = ctx.el.profile.querySelector('[data-speaker-create]');
    const count = ctx.el.profile.querySelector('[data-speaker-count]');
    function filtered() {
      const q = search.value.trim().replace(/^@/, '').toLowerCase();
      return rows.filter(({ author }) => (!onlyDm.checked || author.canPrivateMessage) && (!q || `${author.title} ${author.username || ''}`.toLowerCase().includes(q)));
    }
    function updateBatch(matches = filtered()) {
      const available = canBatch();
      selectAll.disabled = !available || !matches.some(({ author }) => author.canPrivateMessage);
      create.disabled = !available || !selected.size;
      count.textContent = available ? `已选 ${selected.size} 人` : ctx.disconnected ? '账号未连接' : '私信组件未加载，请刷新页面';
    }
    function draw() {
      const matches = filtered();
      results.innerHTML = matches.length ? `<ul class="pc-speaker-list">${matches.map(({ id, author }) => `<li>
        <input class="pc-speaker-select" type="checkbox" value="${esc(author.id)}" aria-label="选择 ${esc(author.title)}" ${canBatch() && author.canPrivateMessage ? selected.has(author.id) ? 'checked' : '' : 'disabled'}>
        ${avatar(ctx, author, 'small')}<span class="pc-speaker-name"><strong>${esc(author.title)}</strong>${author.username ? `<small>@${esc(author.username)}</small>` : ''}</span>
        <button type="button" class="pc-icon-btn" title="查看资料" aria-label="查看 ${esc(author.title)} 的资料" data-speaker-profile="${id}">${icon('profile')}</button>
        ${canReply ? `<button type="button" class="pc-icon-btn" title="引用此人在群里的消息" aria-label="在群内回复 ${esc(author.title)}" data-speaker-reply="${id}">${icon('reply')}</button>` : ''}
        ${author.canPrivateMessage && !ctx.disconnected ? `<button type="button" class="pc-link pc-speaker-dm" title="发单人私信" aria-label="私信 ${esc(author.title)}" data-speaker-dm="${id}">${icon('chat')} 私信</button>` : ''}
      </li>`).join('')}</ul>` : `<p role="status">${rows.length ? '没有匹配的发言人' : '已加载的消息中没有可显示的发言人'}</p>`;
      updateBatch(matches);
    }
    results.onchange = ({ target }) => {
      if (!canBatch() || !target.matches('.pc-speaker-select:enabled')) return;
      if (target.checked) selected.add(target.value); else selected.delete(target.value);
      updateBatch();
    };
    selectAll.onclick = () => {
      if (!canBatch()) return;
      selected.clear();
      for (const { author } of filtered()) if (author.canPrivateMessage) selected.add(author.id);
      draw();
    };
    create.onclick = () => {
      if (current !== ctx || ctx.id !== accountId || ctx.peer !== group.id || !canBatch()) return;
      const authors = rows.filter(({ author }) => selected.has(author.id) && author.canPrivateMessage).map(({ author }) => author);
      if (!authors.length) return;
      ctx.el.popup.close();
      openBatch({ accountId, folder, groupId: group.id, title: group.title, authors });
    };
    search.oninput = onlyDm.onchange = () => { results.scrollTop = 0; draw(); };
    draw();
  }

  function showSpeakerDm(ctx, { author }) {
    const account = ctx.accounts?.find(a => a.id === ctx.id);
    if (!account?.connected || !author.canPrivateMessage) return;
    const sourceGroup = ctx.peer;
    ctx.profileId = null;
    renderPopup(ctx, '发送私信', `<form class="pc-dm-form"><p>发件人：${esc(accountLabel(account))}</p><p>收件人：${esc(author.title)}</p><label class="community-field"><span>私信正文</span><textarea class="field" name="text" rows="4" required maxlength="4096"></textarea></label><p role="status"></p><div class="pc-dm-actions"><button type="button" class="btn" data-dm-back>返回</button><button type="submit" class="btn primary">确认发送</button></div></form>`);
    const form = ctx.el.profile.querySelector('form');
    const text = form.elements.text;
    const submit = form.querySelector('[type=submit]');
    const back = form.querySelector('[data-dm-back]');
    const status = form.querySelector('[role=status]');
    back.onclick = () => showSpeakers(ctx);
    text.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      if (ctx.dmSending || submit.disabled || current !== ctx || ctx.id !== account.id || ctx.peer !== sourceGroup) return;
      const content = text.value.trim();
      if (!content) return;
      if (ctx.running) { status.textContent = '正在同步，请稍后再发送'; return; }
      ctx.dmSending = true;
      clearTimeout(ctx.timer);
      submit.disabled = back.disabled = text.disabled = ctx.el['close-profile'].disabled = true;
      status.textContent = '正在发送…';
      let retry = true;
      try {
        await request(ctx, `/${encodeURIComponent(account.id)}/send?${new URLSearchParams({ peer: author.id })}`, { sourceGroup, text: content, nonce: crypto.randomUUID() });
        retry = false;
        if (form.isConnected) { ctx.el.popup.close(); toast('私信已发送'); }
      } catch (error) {
        retry = error.status >= 400 && error.status < 500;
        if (form.isConnected) status.textContent = retry ? error.message : `${error.message}，请到 Telegram 核对发送结果再重试`;
      } finally {
        ctx.dmSending = false;
        ctx.el['close-profile'].disabled = false;
        back.disabled = text.disabled = false;
        submit.disabled = !retry;
        arm(ctx);
      }
    };
  }

  function drawProfile(ctx, contact, status = '') {
    const link = /^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(contact.username || '') ? `https://t.me/${contact.username}` : '';
    renderPopup(ctx, '资料', `${avatar(ctx, contact, 'large')}<h3>${esc(contact.title)} ${badge(contact)}</h3><p>${esc(hint(contact) || '')}</p>${contact.about ? `<div class="pc-about">${esc(contact.about)}</div>` : ''}${link ? `<a class="pc-profile-link" href="${link}" target="_blank" rel="noopener noreferrer">在 Telegram 打开主页</a>` : ''}${status ? `<small role="status">${esc(status)}</small>` : ''}`);
  }

  function jumpTo(ctx, id) {
    const item = ctx.el.history.querySelector(`[data-message="${Number(id)}"]`);
    if (!item) return false;
    item.scrollIntoView({ block: 'center', behavior: 'smooth' });
    item.classList.add('pc-highlight');
    setTimeout(() => item.classList.remove('pc-highlight'), 1500);
    return true;
  }

  function messageImage(ctx, message) {
    return `<img class="pc-media" src="${esc(asset(ctx, message.image))}" width="${esc(message.imageWidth)}" height="${esc(message.imageHeight)}" loading="lazy" decoding="async" alt="聊天图片">`;
  }

  function showMessagePreview(ctx, message) {
    if (!message) return;
    ctx.profileId = null;
    renderPopup(ctx, message.image ? '图片' : '置顶消息', `${message.image ? messageImage(ctx, message) : ''}<div class="pc-about">${esc(message.text || kindName[message.kind] || '')}</div>`);
  }

  function drawDialogs(ctx) {
    const { list, type, search, more } = ctx.el;
    const q = search.value.trim().toLowerCase();
    const rows = [...ctx.dialogs.values()].filter(d => (!type.value || type.value === d.type || (type.value === 'joined' && d.type !== 'private')) && (!q || `${d.title} ${d.username}`.toLowerCase().includes(q)));
    ctx.el.all.setAttribute('aria-pressed', String(!type.value || type.value === 'private'));
    const groups = ['joined', 'group', 'channel'].includes(type.value);
    ctx.el.groups.setAttribute('aria-pressed', String(groups));
    if (!ctx.groupsOnly) for (const button of document.querySelectorAll('#nav button')) button.classList.toggle('active', button.dataset.view === (groups ? 'personal-groups' : 'personal-chats'));
    ctx.el['bot-link'].textContent = groups ? 'Bot 群组' : 'Bot 消息';
    ctx.el['bot-link'].dataset.go = groups ? 'joined' : 'inbox';
    const waiting = ctx.dialogError || (ctx.accounts && !ctx.id ? '没有已登录账号' : ctx.disconnected ? 'Telegram 未连接' : ctx.running || !ctx.accounts ? '正在读取会话…' : ctx.auto ? '等待同步会话' : '自动同步已暂停');
    const html = rows.length ? rows.map(d => `<button class="pc-row" type="button" aria-pressed="${ctx.peer === d.id}" data-peer="${esc(d.id)}">${avatar(ctx, d)}<span class="pc-row-main"><span class="pc-row-name">${d.type === 'group' ? icon('group') : ''}<strong>${esc(d.title)}</strong>${badge(d)}</span><small>${esc(d.preview || kindName[d.kind] || hint(d) || '')}</small></span><span class="pc-row-meta"><small title="${esc(time(d.date))}">${esc(listTime(d.date))}</small><span>${d.pinned ? icon('pin') : ''}${d.unread ? `<i class="pc-unread" aria-label="${esc(d.unread)} 条未读">${esc(d.unread > 99 ? '99+' : d.unread)}</i>` : ''}</span></span></button>`).join('') : `<div class="pc-empty-list">${esc(ctx.loaded ? '没有符合条件的会话' : waiting)}</div>`;
    if (ctx.listHtml !== html) {
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.peer : null;
      const offset = list.scrollTop;
      list.innerHTML = html;
      if (focused) [...list.querySelectorAll('[data-peer]')].find(row => row.dataset.peer === focused)?.focus({ preventScroll: true });
      list.scrollTop = offset;
      ctx.listHtml = html;
    }
    more.hidden = !ctx.next;
  }

  function setHistoryStatus(ctx, text) {
    ctx.el['message-status'].textContent = text;
    ctx.el['message-status'].hidden = !text;
  }

  function drawHistory(ctx, scroll = 'keep') {
    const { title, history, older } = ctx.el;
    const dialog = ctx.dialogs.get(ctx.peer);
    title.innerHTML = dialog ? `${esc(dialog.title)} ${badge(dialog)}` : '聊天记录';
    const thumb = dialog ? avatar(ctx, dialog, 'header') : '';
    if (ctx.threadIcon !== thumb) { ctx.el['thread-avatar'].innerHTML = thumb; ctx.threadIcon = thumb; }
    ctx.el.subtitle.textContent = dialog ? hint(dialog) : '';
    ctx.el.info.disabled = ctx.el['peer-head'].disabled = ctx.el['search-chat'].disabled = !dialog;
    if (ctx.groupsOnly) {
      ctx.el['speaker-bar'].hidden = dialog?.type !== 'group';
      const stats = dialog?.type === 'group' ? (ctx.historyLoaded ? speakerStats(groupSpeakers(ctx)) : '正在读取群聊消息…') : '';
      if (ctx.el['speaker-count'].textContent !== stats) ctx.el['speaker-count'].textContent = stats;
      ctx.el.speakers.disabled = !ctx.historyLoaded;
    } else ctx.el.speakers.hidden = dialog?.type !== 'group';
    ctx.el.compose.hidden = !dialog || dialog.writable === false || !!ctx.chatQuery;
    ctx.el.pinned.hidden = !ctx.pinned || !!ctx.chatQuery;
    ctx.el.pinned.innerHTML = ctx.pinned ? `${icon('pin')}<span><strong>置顶消息</strong><small>${esc(ctx.pinned.text || kindName[ctx.pinned.kind] || '')}</small></span>` : '';
    older.hidden = !ctx.before;
    const lookup = new Map(ctx.messages.map(m => [m.id, m]));
    let previousDate;
    const html = ctx.messages.length ? [...ctx.messages].reverse().map(m => {
      const date = day(m.date);
      const divider = !ctx.chatQuery && date && date !== previousDate ? `<div class="pc-date"><span>${esc(date)}</span></div>` : '';
      previousDate = date;
      if (m.kind === 'service') return `${divider}<div class="pc-date"><span>${esc(m.text || '系统消息')}</span></div>`;
      const title = m.sender || dialog?.title || '未知发送者';
      const group = !m.outgoing && dialog?.type === 'group';
      const person = group ? m.author ? `<button class="pc-author-avatar" type="button" data-author="${m.id}" aria-label="查看 ${esc(title)} 的资料">${avatar(ctx, m.author, 'small')}</button>` : `<span class="pc-author-avatar">${avatar(ctx, {title}, 'small')}</span>` : '';
      const name = group ? m.author ? `<button class="pc-author-name" type="button" data-author="${m.id}">${esc(title)}</button>` : `<strong class="pc-author-name">${esc(title)}</strong>` : '';
      const quoted = m.reply && lookup.get(m.reply.id);
      const quote = m.reply ? `<button class="pc-quote" type="button" data-quote="${m.reply.id}"><b>${esc(quoted?.sender || '引用消息')}</b><small>${esc(m.reply.quote || quoted?.text || kindName[quoted?.kind] || '')}</small></button>` : '';
      return `${divider}<div class="pc-msgline${m.outgoing ? ' sent' : ''}">${person}<article class="pc-message" data-message="${m.id}">${name}${quote}${m.image ? `<button class="pc-image-button" type="button" data-image="${m.id}" aria-label="查看聊天图片">${messageImage(ctx, m)}</button>` : kindName[m.kind] ? `<div class="pc-kind">${kindName[m.kind]}</div>` : ''}${m.text ? `<div class="pc-body">${esc(m.text)}</div>` : ''}<div class="pc-message-meta" title="${esc(time(m.date))}">${m.editedAt ? '已编辑 · ' : ''}${esc(clock(m.date))}${m.outgoing ? ' ✓' : ''}</div></article>${dialog?.writable !== false && !ctx.chatQuery ? `<button class="pc-bubble-action" type="button" data-reply="${m.id}" aria-label="引用回复" title="引用回复">${icon('reply')}</button>` : ''}</div>`;
    }).join('') : `<div class="pc-wall-empty"><span>${ctx.peer ? (ctx.historyLoaded ? ctx.chatQuery ? '没有找到匹配的消息' : '没有可读取的消息' : '正在读取聊天记录…') : '请选择一个会话'}</span></div>`;
    if (ctx.historyHtml === html) return;
    const delta = history.scrollHeight - history.scrollTop;
    const atBottom = delta - history.clientHeight < 36;
    const top = history.scrollTop;
    history.innerHTML = html;
    ctx.historyHtml = html;
    history.scrollTop = scroll === 'prepend' ? history.scrollHeight - delta : scroll === 'bottom' || atBottom ? history.scrollHeight : top;
  }

  function setSyncStatus(ctx, text, error = false) {
    const { status } = ctx.el;
    if (status.textContent !== text) status.textContent = text;
    status.classList.toggle('pc-status-error', error);
    status.title = ctx.fresh ? `上次同步 ${new Date(ctx.fresh).toLocaleTimeString('zh-CN', { hour12: false })}` : '';
  }

  function drawAutoSync(ctx) {
    const button = ctx.el.auto;
    const label = ctx.auto ? '暂停自动同步' : '开启自动同步';
    button.innerHTML = icon(ctx.auto ? 'pause' : 'play');
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  function resumeSync(ctx) {
    ctx.failures = 0;
    if (ctx.blockedUntil > Date.now()) {
      setSyncStatus(ctx, 'Telegram 暂时限流，请稍后再同步', true);
      arm(ctx);
      return;
    }
    enqueue(ctx, 'refresh', true);
  }

  function arm(ctx) {
    clearTimeout(ctx.timer);
    if (ctx !== current || !ctx.auto || ctx.el.popup.open || document.hidden || ctx.failures > retryIntervals.length || (ctx.accounts && !ctx.id) || (ctx.disconnected && !ctx.accounts?.some(a => a.id === ctx.id && a.connection === 'restoring'))) return;
    const delay = Math.max(retryIntervals[ctx.failures - 1] ?? interval, (ctx.blockedUntil || 0) - Date.now());
    ctx.timer = setTimeout(() => enqueue(ctx, 'refresh'), delay);
  }

  function enqueue(ctx, action, manual = false) {
    if (ctx !== current || ctx.dmSending || (action === 'refresh' && (document.hidden || (!manual && ctx.el.popup.open)))) return;
    if (ctx.running) {
      if (action !== 'refresh' && (ctx.pending !== 'send' || action === 'history')) ctx.pending = action;
      return;
    }
    void sync(ctx, action, manual);
  }

  async function sync(ctx, action, manual) {
    const signal = ctx.controller.signal;
    const valid = () => current === ctx && !signal.aborted;
    const { refresh, more, older } = ctx.el;
    clearTimeout(ctx.timer);
    if (ctx.blockedUntil > Date.now() && action !== 'reconnect') {
      if (action === 'send') ctx.sendInput = null;
      if (action === 'profile' && ctx.el.popup.open) ctx.el.profile.insertAdjacentHTML('beforeend', '<small>Telegram 暂时限流，请稍后重试</small>');
      arm(ctx);
      return;
    }
    ctx.running = signal;
    refresh.disabled = more.disabled = older.disabled = true;
    if (action === 'send') setSyncStatus(ctx, '正在发送…');
    else if (action === 'reconnect') setSyncStatus(ctx, '正在重连…');
    else if (manual || (!ctx.fresh && !ctx.failures)) setSyncStatus(ctx, '正在同步…');
    if ((action === 'refresh' || action === 'more') && manual) ctx.dialogError = '';
    drawDialogs(ctx);
    let readingHistory = false;
    try {
      if (action === 'reconnect' && ctx.id) {
        await request(ctx, `/${encodeURIComponent(ctx.id)}/reconnect`, {});
        if (!valid()) return;
        ctx.accounts = null;
        ctx.pending = 'refresh';
        ctx.disconnected = false;
        ctx.blockedUntil = 0;
        return;
      }
      if (!ctx.accounts || ctx.disconnected || ctx.accounts.some(a => a.connection === 'restoring')) {
        const data = await request(ctx, '');
        if (!valid()) return;
        ctx.accounts = data.accounts;
        const placeholder = new Option(data.accounts.length ? '选择个人账号' : '没有已登录账号', '');
        placeholder.disabled = true;
        ctx.el.account.replaceChildren(placeholder);
        for (const a of data.accounts) {
          const option = new Option(accountLabel(a), a.id);
          ctx.el.account.add(option);
        }
        if (!data.accounts.some(a => a.id === ctx.id)) {
          ctx.id = (data.accounts.find(a => a.connected) || data.accounts[0])?.id || '';
          ctx.dialogs.clear();
          clearThread(ctx);
          ctx.paged = false;
          ctx.root.classList.remove('pc-active');
          drawHistory(ctx);
        }
        ctx.el.account.value = ctx.id;
      }
      updateConnection(ctx);
      if (!ctx.id) {
        setSyncStatus(ctx, '没有已登录账号');
        return;
      }
      const account = ctx.accounts.find(a => a.id === ctx.id);
      ctx.disconnected = !account?.connected;
      if (ctx.disconnected) {
        setSyncStatus(ctx, account?.connection === 'restoring' ? '正在恢复 Telegram 连接…' : account?.connection === 'relogin' ? 'Telegram 授权已失效' : 'Telegram 未连接');
        return;
      }
      const base = `/${encodeURIComponent(ctx.id)}`;
      if (action === 'profile') {
        const id = ctx.profileId;
        const profile = await request(ctx, `${base}/peer-profile?${new URLSearchParams({ peer: id })}`);
        if (valid() && ctx.el.popup.open && id === ctx.profileId) drawProfile(ctx, profile);
      }
      if (action === 'send' && ctx.peer && ctx.sendInput) {
        const peer = ctx.peer;
        const input = ctx.sendInput;
        ctx.sendInput = null;
        ctx.previousSend = input;
        ctx.sending = true;
        ctx.el.text.disabled = ctx.el.send.disabled = true;
        try {
          const sent = await request(ctx, `${base}/send?${new URLSearchParams({ peer })}`, input);
          if (!valid() || peer !== ctx.peer) return;
          ctx.previousSend = null;
          ctx.el.text.value = '';
          ctx.reply = null;
          drawReply(ctx);
          if (!ctx.chatQuery) {
            ctx.messages = [sent, ...ctx.messages.filter(m => m.id !== sent.id)].sort((a, b) => b.id - a.id);
            ctx.historyLoaded = true;
            drawHistory(ctx, 'bottom');
          }
          setHistoryStatus(ctx, '');
        } finally {
          if (valid() && peer === ctx.peer) {
            ctx.sending = false;
            ctx.el.text.disabled = ctx.el.send.disabled = false;
            if (!ctx.el.compose.hidden) ctx.el.text.focus({ preventScroll: true });
          }
        }
      }
      if (action === 'refresh' || action === 'more') {
        const params = new URLSearchParams({ folder: ctx.folder });
        if (action === 'more' && ctx.next) params.set('cursor', ctx.next);
        const data = await request(ctx, `${base}/dialogs?${params}`);
        if (!valid()) return;
        const page = data.dialogs.map(d => [d.id, d]);
        if (action === 'more') {
          ctx.dialogs = new Map([...ctx.dialogs, ...page]);
          ctx.next = data.nextCursor;
          ctx.paged = true;
        } else {
          const tailDate = data.dialogs.filter(d => !d.pinned).at(-1)?.date;
          const olderRows = ctx.paged && data.nextCursor ? [...ctx.dialogs].filter(([id, d]) => !d.pinned && (!ctx.first.includes(id) || (tailDate && d.date <= tailDate))) : [];
          const latest = new Map(page);
          ctx.dialogs = new Map([...page, ...olderRows.filter(([id]) => !latest.has(id))]);
          ctx.first = page.map(([id]) => id);
          if (!ctx.paged || !ctx.loaded || !data.nextCursor) { ctx.next = data.nextCursor; if (!ctx.next) ctx.paged = false; }
          if (ctx.peer && !ctx.dialogs.has(ctx.peer)) {
            clearThread(ctx);
            ctx.root.classList.remove('pc-active');
            drawHistory(ctx);
          }
        }
        ctx.loaded = true;
        ctx.dialogError = '';
        drawDialogs(ctx);
      }
      if (ctx.peer && (action === 'older' || action === 'history' || (action === 'refresh' && !ctx.chatQuery))) {
        readingHistory = true;
        const peer = ctx.peer;
        const query = ctx.chatQuery || '';
        const before = action === 'older' ? ctx.before : 0;
        const params = new URLSearchParams({ peer, before: before || 0 });
        if (query) params.set('q', query);
        const data = await request(ctx, `${base}/history?${params}`);
        if (!valid() || peer !== ctx.peer || query !== (ctx.chatQuery || '')) return;
        const batch = data.messages;
        const floor = batch.at(-1)?.id;
        const retain = before ? ctx.messages : data.nextBefore && floor && ctx.messages.some(m => m.id === floor) ? ctx.messages.filter(m => m.id < floor) : [];
        ctx.messages = [...new Map([...retain, ...batch].map(m => [m.id, m])).values()].sort((a, b) => b.id - a.id);
        if (before || !retain.length) ctx.before = data.nextBefore;
        ctx.historyLoaded = true;
        setHistoryStatus(ctx, '');
        drawHistory(ctx, before ? 'prepend' : action === 'history' ? 'bottom' : 'keep');
        if (!query && action !== 'older' && !ctx.pinnedChecked && ctx.dialogs.get(peer)?.type !== 'private') {
          try {
            const data = await request(ctx, `${base}/history?${new URLSearchParams({ peer, mode: 'pinned' })}`);
            if (!valid() || peer !== ctx.peer) return;
            ctx.pinned = data.messages[0] || null;
            ctx.pinnedChecked = true;
            drawHistory(ctx);
          } catch { /* The chat stays usable if Telegram does not return a pin. */ }
        }
      }
      if (action === 'refresh' || action === 'more') {
        ctx.fresh = Date.now();
        ctx.failures = 0;
      }
      setSyncStatus(ctx, ctx.auto ? (ctx.fresh ? '已同步' : '等待同步会话') : '自动同步已暂停');
    } catch (error) {
      if (!valid()) return;
      ctx.disconnected ||= !!error.disconnected;
      if (error.disconnected && ctx.accounts) {
        const a = ctx.accounts.find(a => a.id === ctx.id);
        if (a) Object.assign(a, { connected: false, connection: error.connection || 'offline' });
        updateConnection(ctx);
        ctx.el.compose.hidden = true;
      }
      if (action === 'reconnect') ctx.accounts = null;
      const retryAfter = Number(error.retryAfter);
      if (retryAfter > 0) ctx.blockedUntil = Date.now() + retryAfter * 1000;
      const busy = error.status === 409 && !error.disconnected && error.message.includes('正在处理');
      const issue = busy ? '账号正在处理其他请求' : error.message;
      if (action === 'refresh') ctx.failures++;
      const stopped = ctx.failures > retryIntervals.length;
      const statusText = `${issue}${stopped && ctx.auto ? ' · 自动同步已停止' : ''}`;
      setSyncStatus(ctx, statusText, true);
      if (!ctx.loaded && !readingHistory && action === 'refresh') ctx.dialogError = statusText;
      if (action === 'profile' && ctx.el.popup.open) {
        ctx.el.profile.querySelector('[role=status]')?.remove();
        ctx.el.profile.insertAdjacentHTML('beforeend', `<small role="status">${esc(error.message)}</small>`);
      } else if (action === 'send') {
        setHistoryStatus(ctx, error.message);
      } else if (readingHistory) {
        if (!ctx.messages.length) { ctx.historyLoaded = true; drawHistory(ctx); }
        setHistoryStatus(ctx, error.message);
      } else if (action === 'more' && error.status === 400) {
        ctx.paged = false;
        ctx.next = null;
        ctx.pending = 'refresh';
        drawDialogs(ctx);
      }
    } finally {
      if (valid()) {
        ctx.running = null;
        refresh.disabled = more.disabled = older.disabled = false;
        drawDialogs(ctx);
        const pending = ctx.pending;
        ctx.pending = null;
        if (pending && (pending === 'reconnect' || (!ctx.disconnected && !(ctx.blockedUntil > Date.now())))) enqueue(ctx, pending);
        else { if (pending === 'send') ctx.sendInput = null; arm(ctx); }
      }
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!current) return;
    if (document.hidden) clearTimeout(current.timer);
    else if (!current.running) arm(current);
  });

  window.addEventListener('online', () => { if (current?.auto && !current.running) resumeSync(current); });

  return { start, stop, open };
})();
