const PersonalPublications = (() => {
  const outcomes = { sent: '已发送', failed: '未发送', unknown: '待核对', skipped: '未尝试' };
  const runStates = { running: '发送中', completed: '已完成', partial: '部分发送', failed: '未发送', unknown: '待核对' };
  const eventLabels = { submitted: '确认发送', 'target-started': '开始发送', 'target-result': '返回发送结果', finished: '执行结束', interrupted: '服务重启' };
  const icon = name => `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="/lucide-sprite.svg#${name}"></use></svg>`;
  const url = (id, suffix) => `/api/user-accounts/${encodeURIComponent(id)}/${suffix}`;

  const draftKey = 'tg-personal-group-drafts-v1';
  const saved = () => { try { const rows = JSON.parse(workspaceStore.getItem(draftKey) || '[]'); return Array.isArray(rows) ? rows : []; } catch { return []; } };
  const time = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
  const tag = (status, labels) => `<span class="tag ${['completed','sent'].includes(status) ? '' : status === 'running' || status === 'sending' ? 'blue' : status === 'skipped' ? 'gray' : 'orange'}">${esc(labels[status] || '待核对')}</span>`;
  const targets = { ...outcomes, sending: '发送中' };

  function mountHistory(root) {
    root.innerHTML = `<div class="publication-history-head"><h2>个人执行历史</h2><span class="publication-run-count" data-run-count></span><button class="btn" type="button" data-run-refresh>${icon('refresh-cw')}刷新记录</button></div>
      <div class="publication-history-tools" data-run-tools hidden><label class="publication-history-search">${icon('search')}<input class="field" type="search" aria-label="搜索执行历史" placeholder="搜索任务、账号或目标"></label><select class="field" aria-label="执行状态"><option value="">全部状态</option>${Object.entries(runStates).map(([key,label]) => `<option value="${key}">${label}</option>`).join('')}</select></div>
      <div data-run-list><div class="publication-history-state" role="status">正在读取执行记录…</div></div>`;
    const list = root.querySelector('[data-run-list]'), tools = root.querySelector('[data-run-tools]'), count = root.querySelector('[data-run-count]');
    const query = root.querySelector('input'), filter = root.querySelector('select'), refresh = root.querySelector('[data-run-refresh]');
    let runs = [], ready = false, timer;
    function draw() {
      if (!ready) return;
      const q = query.value.trim().toLowerCase();
      const rows = runs.map((run,index) => ({run,index})).filter(({run}) => (!filter.value || run.state === filter.value) && (!q || [run.title,run.account,...run.results.map(row=>row.title)].join(' ').toLowerCase().includes(q)));
      tools.hidden = !runs.length;
      count.textContent = rows.length === runs.length ? `${runs.length} 条` : `${rows.length} / ${runs.length} 条`;
      if (!rows.length) {
        list.innerHTML = `<div class="publication-history-state">${icon(runs.length ? 'search' : 'history')}<strong role="status">${runs.length ? '没有匹配的执行记录' : '暂无个人账号执行记录'}</strong>${runs.length ? '<button class="btn" type="button" data-run-clear>清除筛选</button>' : '<a class="btn" href="#broadcast">返回群发消息</a>'}</div>`;
        return;
      }
      list.innerHTML = `<div class="tablewrap"><table class="table publication-run-table"><thead><tr><th scope="col">任务 / 执行账号</th><th scope="col">执行时间</th><th scope="col">状态</th><th scope="col">已发送 / 目标</th><th scope="col">操作</th></tr></thead><tbody>${rows.map(({run,index})=>`<tr><td><strong>${esc(run.title)}</strong><small class="community-muted">${esc(run.account)} · ${run.source === 'notice' ? '群发私信' : run.source === 'assistant' ? '群内互动' : '群发消息'}</small></td><td class="publication-run-meta"><time datetime="${esc(run.startedAt)}">${esc(time(run.startedAt))}</time></td><td>${tag(run.state,runStates)}</td><td class="publication-run-meta">${run.results.filter(row=>row.status==='sent').length} / ${run.count ?? run.results.length}</td><td><button class="btn small" type="button" data-run-detail="${index}">${icon('list')}查看详情</button></td></tr>`).join('')}</tbody></table></div>`;
    }
    async function load() {
      clearTimeout(timer);
      if (!root.isConnected || refresh.disabled) return;
      refresh.disabled = true;
      try {
        const data = await api('/api/user-accounts/publication-history?includeNotices=1');
        if (!root.isConnected) return;
        runs = data.runs;
        ready = true;
        draw();
        if (runs.some(run=>run.state==='running')) timer = setTimeout(load, 2500);
      } catch (error) {
        if (root.isConnected) { ready = false; tools.hidden = true; count.textContent = ''; list.innerHTML = `<div class="notice" role="alert">${esc(error.message)}</div>`; }
      } finally { refresh.disabled = false; }
    }
    query.oninput = filter.onchange = draw;
    refresh.onclick = load;
    list.onclick = event => {
      if (event.target.closest('[data-run-clear]')) {
        query.value = filter.value = '';
        draw();
        query.focus();
        return;
      }
      const button = event.target.closest('[data-run-detail]');
      const run = button && runs[Number(button.dataset.runDetail)];
      if (!run) return;
      const counts = Object.entries(outcomes).map(([status,label]) => {
        const n = run.results.filter(row => row.status === status).length;
        return n ? `${n} ${label}` : '';
      }).filter(Boolean).join(' · ');
      showModal(`<div class="publication-run-detail"><h3>${esc(run.title)}</h3><dl class="personal-profile"><dt>执行账号</dt><dd>${esc(run.account)}</dd><dt>状态</dt><dd>${tag(run.state,runStates)}</dd><dt>开始</dt><dd>${esc(time(run.startedAt))}</dd><dt>结束</dt><dd>${esc(time(run.finishedAt))}</dd></dl>${run.error ? `<div class="notice">${esc(run.error)}</div>` : ''}${run.text ? `<h4>消息内容</h4><div class="publication-preview" id="publication-saved-text">${esc(run.text)}</div>` : ''}<h4>目标结果</h4><p class="sub">${esc(counts)}</p><ul class="notice-result-list">${run.results.map(row=>`<li><strong>${esc(row.title || row.id)}</strong>${tag(row.status,targets)}${row.messageId ? `<small>消息 ID：${esc(row.messageId)}</small>` : ''}${row.error ? `<small>${esc(row.error)}</small>` : ''}</li>`).join('')}</ul>${run.events.length ? `<h4>操作日志</h4><ol class="publication-timeline">${run.events.map(entry=>`<li><time>${esc(time(entry.at))}</time><span>${esc(eventLabels[entry.action] || entry.action)}${entry.title ? ` · ${esc(entry.title)}` : ''}${entry.status && entry.action === 'target-result' ? ` · ${esc(targets[entry.status])}` : ''}</span></li>`).join('')}</ol>` : ''}<div class="modal-actions">${run.text ? `<button class="btn" type="button" id="copy-publication-text">${icon('copy')}复制原文</button>` : ''}<button class="btn primary" type="button" data-close>关闭</button></div></div>`);
      const copy = document.querySelector('#copy-publication-text');
      if (copy) copy.onclick = async () => {
        try { await navigator.clipboard.writeText(run.text); toast('已复制消息原文'); }
        catch {
          const text = document.querySelector('#publication-saved-text');
          if (!text) return;
          const range = document.createRange(); range.selectNodeContents(text);
          const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
          toast('已选中原文，请手动复制');
        }
      };
    };
    void load();
  }

  function mount(root, { assistant = false, ai = () => false } = {}) {
    root.innerHTML = `
      <div class="notice-list-head"><h2>${assistant ? '个人账号 · AI 草稿' : '个人账号群发任务'}</h2><div class="actions">${assistant ? '' : '<button class="btn" type="button" data-pub="multi">多账号发送</button>'}<button class="btn primary" type="button" data-pub="new">${icon('plus')}${assistant ? '添加群内草稿' : '添加群发任务'}</button></div></div>
      <div data-pub="drafts" class="publication-drafts"></div>
      <div class="filters community-filters publication-toolbar">
        <label class="community-field"><span>执行账号</span><select class="field" data-pub="account" aria-label="执行账号" disabled></select></label>
        <label class="community-field"><span>会话范围</span><select class="field" data-pub="folder" aria-label="会话范围" disabled><option value="0">主列表</option><option value="1">已归档</option></select></label>
        <label class="community-field" ${assistant ? 'hidden' : ''}><span>群组范围</span><select class="field" data-pub="scope" aria-label="群组范围" disabled><option value="joined">已加入</option><option value="managed" ${assistant ? 'selected' : ''}>可发送</option></select></label>
        <button class="btn" type="button" data-pub="refresh" title="刷新账号和目标">${icon('refresh-cw')}刷新</button>
        <button class="btn" type="button" data-pub="reconnect" hidden>重连</button>
        <button class="btn" type="button" data-pub="login" data-go="accounts" hidden>管理账号</button>
      </div>
      <p class="sub publication-status" data-pub="status" role="status">正在读取账号…</p>
      <form data-pub="form">
        <fieldset class="publication-editor" data-pub="editor">
          <div class="publication-targets">
            <div class="publication-label"><strong data-pub="target-label"></strong><span data-pub="count">${assistant ? '0 / 1' : '已选 0 个'}</span></div>
            <input class="field" type="search" data-pub="search" aria-label="搜索发布目标" placeholder="搜索名称或用户名">
            <div class="publication-list" data-pub="groups" role="group" aria-label="发送目标"></div>
            <button class="btn small" type="button" data-pub="more" hidden>加载更多</button>
            <button class="btn small" type="button" data-pub="clear-missing" hidden>移除未加载的目标</button>
          </div>
          <div class="publication-compose" data-pub="body">
            <label class="community-field"><span>任务名称</span><input name="title" class="field" maxlength="80" placeholder="例如：活动通知"></label>
            <details data-pub="ai" ${assistant ? 'open' : ''}><summary>按账号人格生成 AI 草稿</summary><label class="community-field"><span>生成要求</span><textarea class="field" data-pub="prompt" rows="3" maxlength="4000"></textarea></label><div class="actions"><button type="button" class="btn small" data-pub="generate">${icon('sparkles')}生成草稿</button><button type="button" class="btn small" data-pub="model" data-go="models">配置 AI 模型</button></div><span class="sub" data-pub="ai-status" role="status"></span></details>
            <label class="community-field"><span>${assistant ? '待审核的群消息' : '消息内容'}</span><textarea name="text" class="field" rows="6" maxlength="3500" required></textarea></label>
          </div>
        </fieldset>
        <div class="publication-actions"><button class="btn" type="button" data-pub="save">${icon('save')}保存草稿</button><button class="btn primary" type="submit" data-pub="preview" disabled>${icon('eye')}预览发送</button></div>
      </form>
      <div class="publication-results" data-pub="results" aria-live="polite" hidden></div>`;
    const el = Object.fromEntries([...root.querySelectorAll('[data-pub]')].map(node => [node.dataset.pub, node]));
    if (el.multi) el.multi.onclick = () => MultiAccountSend.open();
    const state = { accounts: [], id: '', rows: new Map(), selected: new Set(), cursor: null, request: 0, loaded: false, busy: false, sending: false, editId: '', loadingIds: [] };
    const account = () => state.accounts.find(a => a.id === state.id);
    const browsing = () => el.scope.value === 'joined';
    const fields = el.form.elements;
    const hasMissing = () => state.loadingIds.some(id => !state.rows.has(id));

    function drawDrafts() {
      const rows = saved().filter(row => row.assistant === assistant);
      el.drafts.innerHTML = rows.length ? `<div class="tablewrap"><table class="table"><thead><tr><th>草稿</th><th>执行账号</th><th>目标数</th><th>操作</th></tr></thead><tbody>${rows.map(row => `<tr><td>${esc(row.title)}</td><td>${esc(row.account)}</td><td>${row.ids.length}</td><td><div class="actions"><button class="btn small" type="button" data-edit="${esc(row.id)}">编辑</button><button class="btn small danger" type="button" data-delete="${esc(row.id)}">删除</button></div></td></tr>`).join('')}</tbody></table></div>` : '';
    }

    function update() {
      const a = account(), locked = state.sending;
      el.account.disabled = locked || state.busy || !state.accounts.length;
      el.folder.disabled = locked || state.busy || !a?.connected;
      el.scope.disabled = locked || state.busy || !a?.connected;
      el.refresh.disabled = locked || state.busy;
      el.reconnect.hidden = !a || a.connected || ['restoring', 'relogin'].includes(a.connection);
      el.reconnect.disabled = locked || state.busy;
      el.login.hidden = !!a?.connected;
      el.editor.disabled = locked;
      el.more.hidden = !state.cursor;
      el.more.disabled = locked || state.busy;
      el.preview.disabled = !a?.connected || !state.selected.size || locked || state.busy || hasMissing() || !fields.text.value.trim();
      el['clear-missing'].hidden = browsing() || state.busy || !hasMissing();
      el.new.disabled = locked || state.busy;
      if (el.multi) el.multi.disabled = locked;
      el.save.disabled = locked || state.busy;
      el.generate.disabled = !a?.connected || !state.aiReady || !!state.generating || locked;
      el.model.hidden = state.aiReady;
      el.count.textContent = assistant ? `${state.selected.size} / 1` : `已选 ${state.selected.size} 个`;
      el.count.hidden = el.body.hidden = el.preview.parentElement.hidden = browsing();
      el.editor.classList.toggle('publication-browse', browsing());
      el['target-label'].textContent = assistant ? '群组' : browsing() ? '已加入的群组和频道' : '发送目标';
    }

    function renderTargets() {
      const q = el.search.value.trim().toLowerCase();
      const rows = [...state.rows.values()].filter(row => `${row.title} ${row.username}`.toLowerCase().includes(q));
      el.groups.innerHTML = rows.length ? rows.map(row => {
        const label = `<span><strong>${esc(row.title)}</strong>${row.username ? `<small>@${esc(row.username)}</small>` : ''}</span>`;
        const tag = `<span class="tag gray">${row.type === 'channel' ? '频道' : '群组'}</span>`;
        return browsing()
          ? `<button type="button" class="publication-row publication-open" data-open-dialog="${esc(row.id)}">${label}${tag}${icon('arrow-right')}</button>`
          : `<label class="publication-row"><input type="checkbox" name="target" value="${esc(row.id)}" ${state.selected.has(row.id) ? 'checked' : ''}>${label}${tag}</label>`;
      }).join('') : `<p class="publication-empty">${state.busy ? '正在读取…' : q ? '未找到匹配的目标' : state.cursor ? '本页没有符合条件的会话' : state.loaded ? '当前范围没有可选目标' : '暂无可选目标'}</p>`;
      update();
    }

    async function load({ accounts = false, more = false, reconnect = false } = {}) {
      const token = ++state.request;
      const active = () => root.isConnected && token === state.request;
      if (!more) {
        state.rows.clear();
        state.selected.clear();
        state.cursor = null;
        state.loaded = false;
      }
      state.busy = true;
      el.status.textContent = reconnect ? '正在重连…' : '正在同步…';
      renderTargets();
      try {
        if (reconnect) await api(url(state.id, 'reconnect'), { method: 'POST', body: '{}' });
        if (!active()) return;
        if (accounts || reconnect) {
          const data = await api('/api/user-accounts');
          if (!active()) return;
          state.accounts = data.accounts;
          state.aiReady = !!(data.aiReady ?? ai());
          if (!account()) state.id = (data.accounts.find(a => a.connected) || data.accounts[0])?.id || '';
          el.account.replaceChildren(...data.accounts.map(a => new Option(`${accountLabel(a)}${a.connected ? '' : '（未连接）'}`, a.id)));
          if (!data.accounts.length) el.account.add(new Option('尚未登录个人账号', ''));
          else el.account.value = state.id;
        }
        const a = account();
        if (!a?.connected) {
          el.status.textContent = !a ? '没有已登录的个人账号' : a.connection === 'relogin' ? '授权已失效，请重新扫码登录' : a.connection === 'restoring' ? '正在恢复账号连接，请稍后刷新' : '此账号未连接';
          return;
        }
        const params = new URLSearchParams({ folder: el.folder.value });
        if (more && state.cursor) params.set('cursor', state.cursor);
        const joined = browsing();
        const data = await api(url(a.id, `${joined ? 'dialogs' : 'publication-groups'}?${params}`));
        if (!active()) return;
        for (const row of data.dialogs) if (row.type === 'group' || (!assistant && row.type === 'channel')) {
          state.rows.set(row.id, row);
          if (state.loadingIds.includes(row.id)) state.selected.add(row.id);
        }
        state.cursor = data.nextCursor;
        state.loaded = true;
        const missing = state.loadingIds.filter(id => !state.rows.has(id)).length;
        el.status.textContent = `已连接 · 已加载 ${state.rows.size} 个目标${missing ? ` · ${missing} 个草稿目标未加载，请加载更多或重新选择` : ''}`;
      } catch (error) {
        if (active()) el.status.textContent = error.message;
      } finally {
        if (active()) { state.busy = false; renderTargets(); }
      }
    }

    el.groups.onchange = event => {
      const check = event.target;
      if (check.name !== 'target' || !state.rows.has(check.value)) return;
      if (check.checked) {
        if (assistant && (state.selected.size || state.loadingIds.length)) { check.checked = false; toast('每次选择 1 个目标'); }
        else state.selected.add(check.value);
      } else state.selected.delete(check.value);
      state.loadingIds = state.loadingIds.filter(id => id !== check.value);
      update();
    };
    el.search.oninput = renderTargets;
    el.groups.onclick = event => {
      const row = event.target.closest('[data-open-dialog]');
      const dialog = row && state.rows.get(row.dataset.openDialog);
      if (browsing() && dialog) PersonalChats.open(state.id, 'joined', { dialog, folder: Number(el.folder.value), broadcast: dialog.type === 'group' });
    };
    el.account.onchange = () => {
      state.id = el.account.value;
      state.loadingIds = [];
      el['ai-status'].textContent = '';
      el.folder.value = '0';
      el.search.value = '';
      el.results.hidden = true;
      el.results.replaceChildren();
      void load();
    };
    el.folder.onchange = () => { state.loadingIds = []; void load(); };
    el.scope.onchange = () => { state.loadingIds = []; el.search.value = ''; void load(); };
    el.refresh.onclick = () => { state.loadingIds = [...new Set([...state.loadingIds, ...state.selected])]; void load({ accounts: true }); };
    el.reconnect.onclick = () => void load({ reconnect: true });
    el.more.onclick = () => void load({ more: true });
    el['clear-missing'].onclick = () => {
      state.loadingIds = state.loadingIds.filter(id => state.rows.has(id));
      el.status.textContent = `已加载 ${state.rows.size} 个目标`;
      update();
    };
    fields.text.oninput = update;
    function edit(row) {
      state.editId = row?.id || '';
      state.loadingIds = row?.ids || [];
      if (row && state.accounts.some(a => a.id === row.accountId)) state.id = el.account.value = row.accountId;
      else if (row) { toast('草稿中的执行账号已移除，请重新选择目标'); state.loadingIds = []; }
      if (row) el.folder.value = row.folder === '1' ? '1' : '0';
      fields.title.value = row?.title || '';
      fields.text.value = row?.text || '';
      el.prompt.value = row?.prompt || '';
      el.search.value = '';
      el['ai-status'].textContent = '';
      el.results.hidden = true;
      el.scope.value = 'managed';
      void load({ accounts: !state.accounts.length });
    }
    el.new.onclick = () => edit();
    el.drafts.onclick = event => {
      if (state.sending || state.busy) return;
      const button = event.target.closest('button[data-edit],button[data-delete]');
      if (!button) return;
      const rows = saved(), row = rows.find(r => r.id === (button.dataset.edit || button.dataset.delete));
      if (!row) return;
      if (button.dataset.edit) edit(row);
      else if (window.confirm(`删除草稿「${row.title}」？`)) {
        try { workspaceStore.setItem(draftKey, JSON.stringify(rows.filter(r => r.id !== row.id))); drawDrafts(); }
        catch { toast('无法删除草稿'); }
      }
    };
    el.save.onclick = () => {
      const title = fields.title.value.trim(), text = fields.text.value.trim();
      if (!title) { fields.title.focus(); toast('请填写任务名称'); return; }
      const a = account();
      const ids = [...new Set([...state.selected, ...state.loadingIds])];
      const row = { id: state.editId || crypto.randomUUID(), assistant, title, text, prompt: el.prompt.value, account: a ? accountLabel(a) : '未选择', accountId: a?.id, folder: el.folder.value, ids: assistant ? ids.slice(0, 1) : ids };
      try {
        workspaceStore.setItem(draftKey, JSON.stringify([row, ...saved().filter(r => r.id !== row.id)]));
        state.editId = row.id;
        drawDrafts();
        toast('已保存草稿，未发送');
      } catch { toast('无法保存草稿'); }
    };
    el.generate.onclick = async () => {
      const a = account(), prompt = el.prompt.value.trim();
      if (!a?.connected || state.generating) return;
      if (!prompt) { el.prompt.focus(); return; }
      const request = state.request, before = fields.text.value;
      state.generating = true;
      el['ai-status'].textContent = '正在生成…';
      update();
      try {
        const data = await api(url(a.id, 'draft'), { method: 'POST', body: JSON.stringify({ prompt }) });
        if (root.isConnected && request === state.request && fields.text.value === before) {
          fields.text.value = String(data.text).slice(0, 3500);
          el['ai-status'].textContent = '草稿已生成，未发送';
        } else if (root.isConnected) el['ai-status'].textContent = '编辑内容已变更，未覆盖正文';
      } catch (error) { if (root.isConnected) el['ai-status'].textContent = error.message; }
      finally { state.generating = false; if (root.isConnected) update(); }
    };
    el.form.onsubmit = async event => {
      event.preventDefault();
      const a = account();
      const ids = [...state.selected];
      const text = el.form.elements.text.value.trim();
      if (browsing() || !a?.connected || !ids.length || state.busy || state.sending || hasMissing() || !text) return;
      const draft = JSON.stringify([a.id, ids, text]);
      const nonce = state.attempt?.draft === draft ? state.attempt.nonce : crypto.randomUUID();
      const params = { ids, text, nonce, title: fields.title.value.trim(), source: assistant ? 'assistant' : 'broadcast' };
      const isCurrent = () => root.isConnected && !state.busy && state.id === a.id && draft === JSON.stringify([a.id, [...state.selected], el.form.elements.text.value.trim()]);
      const names = ids.map(id => state.rows.get(id)?.title || id);
      showModal(`<h3>确认发送群消息</h3><dl class="personal-profile"><dt>执行账号</dt><dd>${esc(accountLabel(a))}</dd><dt>发送目标</dt><dd>${names.map(esc).join('、')}</dd></dl><p class="publication-preview">${esc(text)}</p><div class="modal-actions"><button class="btn" type="button" data-close>返回编辑</button><button class="btn primary" type="button" id="confirmPersonalPublication">${icon('send')}确认发送</button></div>`);
      document.querySelector('#confirmPersonalPublication').onclick = async () => {
        if (state.sending || !isCurrent()) return;
        closeModal();
        state.sending = true;
        state.attempt = { draft, nonce };
        update();
        el.results.hidden = false;
        el.results.textContent = '正在发送群消息…';
        try {
          const data = await api(url(a.id, 'publications'), { method: 'POST', body: JSON.stringify(params) });
          if (!root.isConnected) return;
          if (data.results.every(row => row.status === 'sent')) {
            el.form.elements.text.value = '';
            state.selected.clear();
            state.loadingIds = [];
            renderTargets();
          }
          el.results.innerHTML = `<div class="notice-list-head"><strong>发送结果</strong><a href="#broadcast-history">${icon('history')}个人执行历史</a></div>${data.error || data.historySaved === false ? `<div class="notice">${esc(data.error || '')}${data.historySaved === false ? ' 执行日志未能完整保存，请先核对 Telegram。' : ''}</div>` : ''}<ul>${data.results.map(row => `<li><span>${esc(row.title || row.id)}</span>${tag(row.status,targets)}${row.error ? `<small>${esc(row.error)}</small>` : ''}</li>`).join('')}</ul>`;
        } catch (error) {
          if (root.isConnected) el.results.innerHTML = `<div class="notice">${esc(error.message)}。若发送结果不明，请先到 Telegram 核对。</div><a href="#broadcast-history">个人执行历史</a>`;
        } finally { state.sending = false; if (root.isConnected) update(); }
      };
    };
    drawDrafts();
    void load({ accounts: true });
  }
  return { mount, mountHistory };
})();
