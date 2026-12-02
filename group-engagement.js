const GroupEngagement = (() => {
  const key = 'tg-group-engagement-targets-v1';
  const maxTargets = 30;
  const drafts = new Map();
  const lastGroup = new Map();
  let lastAccount = '';
  const icon = name => `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="/lucide-sprite.svg#${name}"></use></svg>`;

  function readTargets() {
    try {
      const data = JSON.parse(workspaceStore.getItem(key) || '{}');
      return new Map(Object.entries(data).filter(([, rows]) => Array.isArray(rows)).map(([id, rows]) => [id, rows.filter(row => /^-[1-9]\d{0,19}$/.test(row?.id) && typeof row.title === 'string' && ['0', '1'].includes(row.folder)).slice(0, maxTargets)]));
    } catch { return new Map(); }
  }

  function mount(root) {
    root.innerHTML = `
      <div class="notice-list-head"><h2>AI 活跃群</h2><button class="btn" type="button" data-eng="model" data-go="models">${icon('brain')}AI 模型</button></div>
      <div class="filters community-filters publication-toolbar">
        <label class="community-field"><span>执行账号</span><select class="field" data-eng="account" disabled></select></label>
        <label class="community-field"><span>会话范围</span><select class="field" data-eng="folder" disabled><option value="0">主列表</option><option value="1">已归档</option></select></label>
        <button class="btn" type="button" data-eng="persona" disabled>${icon('user-round')}人格配置</button>
        <button class="btn" type="button" data-eng="refresh">${icon('refresh-cw')}刷新</button>
        <button class="btn" type="button" data-eng="reconnect" hidden>重连</button>
        <button class="btn" type="button" data-eng="login" data-go="accounts" hidden>管理账号</button>
      </div>
      <p class="sub publication-status" data-eng="status" role="status">正在读取账号…</p>
      <div class="publication-editor">
        <div class="publication-targets">
          <div class="publication-label"><strong>目标群组</strong><span data-eng="count"></span></div>
          <input class="field" type="search" data-eng="search" aria-label="搜索群组" placeholder="搜索名称或用户名">
          <div class="publication-list engagement-list" data-eng="groups" role="group" aria-label="目标群组"></div>
          <button class="btn small" type="button" data-eng="more" hidden>加载更多</button>
        </div>
        <div class="publication-compose engagement-compose">
          <div class="engagement-current">
            <label class="community-field"><span>当前群组</span><select class="field" data-eng="target" disabled></select></label>
            <button class="btn" type="button" data-eng="chat" disabled>${icon('messages-square')}查看群聊</button>
            <button class="btn engagement-remove" type="button" data-eng="remove" aria-label="移除当前群组" title="移除当前群组" disabled>${icon('x')}</button>
          </div>
          <p class="publication-empty engagement-empty" data-eng="empty">勾选目标群组后开始</p>
          <form class="engagement-form" data-eng="form" hidden>
            <label class="community-field"><span>运营要点</span><textarea class="field" data-eng="brief" rows="3" maxlength="1400" placeholder="例如：最近常讨论新手如何挑选第一套设备" aria-describedby="engagement-privacy"></textarea></label>
            <small id="engagement-privacy" class="sub">只提交你编写的要点；请勿粘贴聊天原文或成员资料。</small>
            <label class="community-field"><span>本次目标（选填）</span><input class="field" data-eng="goal" maxlength="240" placeholder="例如：邀请大家分享自己的入门经验"></label>
            <div class="engagement-actions"><button class="btn primary" type="button" data-eng="generate" disabled>${icon('sparkles')}生成互动建议</button><span class="sub" data-eng="status-ai" role="status"></span></div>
            <div class="engagement-analysis" data-eng="analysis-box" hidden><strong>话题分析</strong><p data-eng="analysis"></p></div>
            <label class="community-field"><span>待审核的互动草稿</span><textarea class="field" data-eng="draft" rows="4" maxlength="3500"></textarea></label>
            <div class="engagement-actions engagement-send"><a class="btn" href="#broadcast-history">${icon('history')}执行历史</a><button class="btn primary" type="submit" data-eng="preview" disabled>${icon('eye')}预览发送</button></div>
            <p class="sub" data-eng="status-send" role="status" hidden></p>
          </form>
        </div>
      </div>`;
    const el = Object.fromEntries([...root.querySelectorAll('[data-eng]')].map(node => [node.dataset.eng, node]));
    const targets = readTargets();
    let accounts = [], accountId = lastAccount, aiReady = false;
    let groups = new Map(), synced = new Map(), cursor = null, loadId = 0, loading = true, refreshing = false;
    const account = () => accounts.find(a => a.id === accountId);
    const selected = () => targets.get(accountId) || [];
    const current = () => selected().find(row => row.id === el.target.value);
    const draftKey = id => `${accountId}:${id}`;
    const draftFor = (id = current()?.id) => drafts.get(draftKey(id));

    function saveTargets(rows) {
      const next = new Map(targets);
      next.set(accountId, rows);
      try { workspaceStore.setItem(key, JSON.stringify(Object.fromEntries(next))); }
      catch { toast('无法保存目标群组'); return false; }
      targets.set(accountId, rows);
      return true;
    }

    function drawAccounts() {
      el.account.replaceChildren(...accounts.map(a => new Option(`${accountLabel(a)}${a.connected ? '' : `（${connectionLabel(a)}）`}`, a.id)));
      if (!accounts.length) el.account.add(new Option('尚未登录个人账号', ''));
      el.account.value = accountId;
    }

    function update() {
      const a = account(), row = current(), work = draftFor();
      const ready = a?.connected && row && synced.has(row.id) && !loading;
      el.count.textContent = `已选 ${selected().length} / ${maxTargets}`;
      el.account.disabled = refreshing || !accounts.length;
      el.folder.disabled = refreshing || !a?.connected;
      el.persona.disabled = refreshing || !a;
      el.refresh.disabled = refreshing || loading;
      el.reconnect.hidden = !a || a.connected || ['restoring', 'relogin'].includes(a.connection);
      el.reconnect.disabled = refreshing || loading;
      el.login.hidden = !!a && a.connection !== 'relogin';
      el.search.disabled = !a?.connected;
      el.more.hidden = !cursor;
      el.more.disabled = loading;
      el.chat.disabled = !ready;
      el.remove.disabled = !row || !!(work?.generating || work?.sending);
      el.generate.disabled = !ready || !aiReady || !work?.brief.trim() || work.generating || work.sending;
      el.preview.disabled = !ready || !work?.draft.trim() || work.generating || work.sending;
      for (const field of [el.brief, el.goal, el.draft]) field.readOnly = !!(work?.generating || work?.sending);
      el.generate.innerHTML = `${icon('sparkles')}${work?.generating ? '正在生成…' : '生成互动建议'}`;
      el.preview.innerHTML = `${icon('eye')}${work?.sending ? '正在发送…' : '预览发送'}`;
      el['status-ai'].textContent = work?.status || (!aiReady ? 'AI 模型未启用' : row && !ready && !loading && a?.connected ? '请在左侧同步此群组' : '');
      el['status-send'].textContent = work?.sendStatus || '';
      el['status-send'].hidden = !work?.sendStatus;
    }

    function drawGroups() {
      const q = el.search.value.trim().toLowerCase();
      const marked = new Set(selected().map(row => row.id));
      const rows = [...groups.values()].filter(row => !q || `${row.title} @${row.username}`.toLowerCase().includes(q));
      el.groups.innerHTML = rows.length ? rows.map(row => `<label class="publication-row"><input type="checkbox" value="${esc(row.id)}" ${marked.has(row.id) ? 'checked' : ''}><span><strong>${esc(row.title)}</strong>${row.username ? `<small>@${esc(row.username)}</small>` : ''}</span></label>`).join('')
        : `<p class="publication-empty">${loading ? '正在同步…' : q ? '没有匹配的群组' : cursor ? '本页没有可选群组' : '当前范围暂无可选群组'}</p>`;
      update();
    }

    function drawEditor() {
      const row = current();
      el.form.hidden = !row;
      el.empty.hidden = !!row;
      if (row && !draftFor()) drafts.set(draftKey(row.id), { brief: '', goal: '', draft: '' });
      const work = draftFor();
      for (const field of ['brief', 'goal', 'draft']) el[field].value = work?.[field] || '';
      el['analysis-box'].hidden = !work?.analysis;
      el.analysis.textContent = work?.analysis || '';
      update();
    }

    function drawTargets(preferred = lastGroup.get(accountId)) {
      const rows = selected();
      el.target.replaceChildren(...rows.map(row => new Option(synced.get(row.id)?.title || row.title, row.id)));
      if (!rows.length) el.target.add(new Option('尚未选择群组', ''));
      el.target.disabled = !rows.length;
      if (rows.some(row => row.id === preferred)) el.target.value = preferred;
      lastGroup.set(accountId, el.target.value);
      drawEditor();
    }

    async function load({ accountList = false, more = false, reconnect = false } = {}) {
      const request = ++loadId;
      const active = () => root.isConnected && request === loadId;
      const previousCursor = more ? cursor : null;
      refreshing = accountList || reconnect;
      loading = true;
      if (!more) { groups.clear(); cursor = null; }
      el.status.textContent = reconnect ? '正在重连…' : '正在同步…';
      drawGroups();
      try {
        if (reconnect) await sendJson(personalUrl(accountId, '/reconnect'));
        if (!active()) return;
        if (refreshing) {
          const data = await api('/api/user-accounts');
          if (!active()) return;
          accounts = data.accounts;
          aiReady = !!data.aiReady;
          if (!account()) accountId = (accounts.find(a => a.connected) || accounts[0])?.id || '';
          lastAccount = accountId;
          synced.clear();
          drawAccounts();
          drawTargets();
          el.folder.value = current()?.folder || '0';
        }
        if (!account()?.connected) {
          el.status.textContent = account() ? connectionLabel(account()) : '没有已登录的个人账号';
          return;
        }
        const folder = el.folder.value;
        const params = new URLSearchParams({ folder });
        if (previousCursor) params.set('cursor', previousCursor);
        const data = await api(`${personalUrl(accountId, '/publication-groups')}?${params}`);
        if (!active()) return;
        for (const row of data.dialogs) if (row.type === 'group') {
          const item = { ...row, folder };
          groups.set(row.id, item);
          synced.set(row.id, item);
        }
        cursor = data.nextCursor;
        el.status.textContent = `已连接 · 当前列表已加载 ${groups.size} 个群组`;
        drawTargets();
      } catch (error) {
        if (active()) el.status.textContent = error.message;
      } finally {
        if (active()) { loading = false; refreshing = false; drawGroups(); }
      }
    }

    el.account.onchange = () => {
      accountId = lastAccount = el.account.value;
      synced = new Map();
      el.search.value = '';
      drawTargets();
      el.folder.value = current()?.folder || '0';
      void load();
    };
    el.folder.onchange = () => { el.search.value = ''; void load(); };
    el.refresh.onclick = () => void load({ accountList: true });
    el.reconnect.onclick = () => void load({ reconnect: true });
    el.more.onclick = () => void load({ more: true });
    el.search.oninput = drawGroups;
    el.persona.onclick = () => showPersonalPersona(account(), { aiReady, onSave(saved) {
      accounts = accounts.map(a => a.id === saved.id ? saved : a);
      if (root.isConnected) drawAccounts();
    } });
    el.target.onchange = () => {
      const row = current();
      if (!row) return;
      lastGroup.set(accountId, row.id);
      drawEditor();
      if (!synced.has(row.id) && el.folder.value !== row.folder && account()?.connected) {
        el.folder.value = row.folder;
        el.search.value = '';
        void load();
      }
    };
    el.chat.onclick = () => {
      const item = synced.get(current()?.id);
      if (item) PersonalChats.open(accountId, 'joined', { dialog: item, folder: Number(item.folder) });
    };
    function remove(id) {
      const work = draftFor(id);
      if (work?.sending || work?.generating) return false;
      if (!saveTargets(selected().filter(row => row.id !== id))) return false;
      drafts.delete(draftKey(id));
      return true;
    }
    el.groups.onchange = event => {
      const check = event.target;
      const row = groups.get(check.value);
      if (!row) return;
      if (check.checked) {
        if (selected().length >= maxTargets) toast(`最多选择 ${maxTargets} 个群组`);
        else if (saveTargets([...selected(), { id: row.id, title: row.title, folder: row.folder }])) drawTargets(row.id);
      } else if (remove(row.id)) drawTargets();
      check.checked = selected().some(target => target.id === row.id);
      update();
    };
    el.remove.onclick = () => { if (current() && remove(current().id)) { drawTargets(); drawGroups(); } };
    for (const field of ['brief', 'goal', 'draft']) el[field].oninput = () => {
      const work = draftFor();
      if (!work) return;
      work[field] = el[field].value;
      if (field === 'draft') work.sendStatus = '';
      else if (work.analysis) work.status = '运营要点或目标已修改，可重新生成';
      update();
    };
    el.generate.onclick = async () => {
      const row = current(), work = draftFor();
      if (el.generate.disabled || !row || !work) return;
      if (work.draft.trim() && !window.confirm('重新生成会替换当前草稿，继续吗？')) return;
      work.generating = true;
      work.status = '正在生成…';
      const isCurrent = () => root.isConnected && draftFor() === work;
      update();
      try {
        const result = await sendJson(personalUrl(accountId, '/group-engagement'), { id: row.id, brief: work.brief.trim(), goal: work.goal.trim() });
        Object.assign(work, { analysis: result.analysis, draft: result.draft, status: result.draft ? '草稿已生成，未发送' : '建议本轮不发言', sendStatus: '' });
      } catch (error) { work.status = error.message; }
      finally { work.generating = false; if (isCurrent()) drawEditor(); }
    };
    el.form.onsubmit = event => {
      event.preventDefault();
      const a = account(), row = current(), work = draftFor();
      if (el.preview.disabled || !a || !row || !work) return;
      const text = work.draft.trim();
      const title = synced.get(row.id).title;
      showModal(`<h3>确认发送互动草稿</h3><dl class="personal-profile"><dt>执行账号</dt><dd>${esc(accountLabel(a))}</dd><dt>目标群组</dt><dd>${esc(title)}</dd></dl><p class="publication-preview">${esc(text)}</p><div class="modal-actions"><button class="btn" type="button" data-close>返回编辑</button><button class="btn primary" type="button" id="confirmGroupEngagement">${icon('send')}确认发送</button></div>`);
      document.querySelector('#confirmGroupEngagement').onclick = async () => {
        const isCurrent = () => root.isConnected && draftFor() === work && a.id === accountId;
        if (!isCurrent() || el.preview.disabled || text !== work.draft.trim()) return;
        closeModal();
        const nonce = work.attempt?.text === text ? work.attempt.nonce : crypto.randomUUID();
        work.attempt = { text, nonce };
        work.sending = true;
        work.sendStatus = '正在发送…';
        update();
        try {
          const result = await sendJson(personalUrl(a.id, '/publications'), { ids: [row.id], text, title: `AI 活跃群 · ${title}`.slice(0, 80), source: 'assistant', nonce });
          const outcome = result.results?.[0];
          if (outcome?.status === 'sent') work.draft = '';
          work.sendStatus = outcome?.status === 'sent' ? '已发送' : outcome?.status === 'unknown' ? '发送结果待核对，请先查看 Telegram' : outcome?.error || result.error || '未发送，请查看执行历史';
          if (result.historySaved === false) work.sendStatus += '。执行历史未完整保存，请核对 Telegram。';
        } catch (error) { work.sendStatus = `${error.message}。若结果不明，请先核对 Telegram。`; }
        finally { work.sending = false; if (isCurrent()) drawEditor(); }
      };
    };
    void load({ accountList: true });
  }

  return { mount };
})();
