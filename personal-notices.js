const PersonalNotices = (() => {
  const keys = { drafts: 'tg-notice-drafts-v1', runs: 'tg-notice-runs-v1' };
  const modes = { text: '文本', ai: 'AI 草稿', image: '图片', forward: '转发', checklist: '清单' };
  const labels = { sent: '已发送', failed: '未发送', unknown: '待核对', skipped: '未尝试' };
  const vars = ['name', 'username', 'target', 'link', 'time'];
  const varHints = { name: '收件人昵称', username: '收件人的 @用户名', target: '优先使用 @用户名，没有则使用昵称', link: '收件人的 Telegram 主页链接', time: '任务生成时间（UTC+8）' };
  let activeRun = '';
  let refreshList;
  window.addEventListener('tg-notice-update', () => refreshList?.());
  const url = (id, action, params) => `/api/user-accounts/${encodeURIComponent(id)}/${action}${params ? `?${new URLSearchParams(params)}` : ''}`;
  const icon = name => `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="/lucide-sprite.svg#${name}"></use></svg>`;
  const read = key => { try { const data = JSON.parse(workspaceStore.getItem(keys[key]) || '[]'); return Array.isArray(data) ? data : []; } catch { return []; } };
  const write = (key, rows) => workspaceStore.setItem(keys[key], JSON.stringify(rows));
  const store = (key, row) => write(key, [row, ...read(key).filter(r => r.id !== row.id)]);
  function recordRuns(rows) {
    const ids = new Set(rows.map(row => row.id));
    write('runs', [...rows, ...read('runs').filter(row => !ids.has(row.id))]);
    window.dispatchEvent(new Event('tg-notice-update'));
  }
  const stamp = value => new Date(value).toLocaleString('zh-CN', { hour12: false });
  const picture = data => /^[A-Za-z0-9+/]+={0,2}$/.test(data || '') ? `data:image/${data.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${data}` : '';
  const dmUnknown = '发送结果未确认，请先到 Telegram 核对，不要重复发送。';
  const recipientRejections = new Set(['此会话目前无法发送消息', '对方的隐私设置不允许此账号发送私信', '你已屏蔽该用户，请在 Telegram 中核对']);
  const missingReceipt = /^发送结果未确认(?:[，。]|$)/;
  const missingPeer = /^未找到此账号(?:加载的群(?:成员或发言人|内发言人)|的会话)/;
  function runLabel(row) {
    if (row.state === 'running') return activeRun === row.id ? '发送中' : '待核对';
    const outcomes = row.results || [];
    const sent = outcomes.filter(r=>r.status === 'sent').length;
    const total = Number(row.count) || outcomes.length;
    return `已发送 ${sent} / ${total}`;
  }
  async function sendPrivateText(accountId, recipient, text) {
    try {
      const response = await fetch(url(accountId, 'send', { peer:recipient.id }), {
        method:'POST', headers:{ 'Content-Type':'application/json' },
        body:JSON.stringify({ text, sourceGroup:recipient.sourceGroup, nonce:crypto.randomUUID() }),
      });
      const result = await response.json().catch(()=>null);
      const detail = typeof result?.error === 'string' ? result.error : '';
      const rpcCode = typeof result?.rpcCode === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(result.rpcCode) ? `（${result.rpcCode}）` : '';
      const explanation = `${detail || `工作台请求未确认（HTTP ${response.status}）`}${rpcCode}`;
      const accountBlocked = result?.scope === 'account' || response.status === 429 || result?.disconnected || Number(result?.retryAfter) > 0;
      if (accountBlocked) return { status:response.status >= 500 ? 'unknown' : 'failed', error:explanation, stop:true };
      if (response.ok && Number.isInteger(result?.id) && result.id > 0) return { status:'sent' };
      // An acknowledged request without a message ID is only uncertain for this recipient.
      if ((response.ok && result && typeof result === 'object' && !detail) || (response.status === 502 && missingReceipt.test(detail))) {
        return { status:'unknown', error:dmUnknown, stop:false };
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 408 && detail) {
        const recipientOnly = result.scope === 'recipient' || recipientRejections.has(detail) || (response.status === 404 && missingPeer.test(detail));
        return { status:'failed', error:explanation, stop:!recipientOnly };
      }
      return { status:'unknown', error:`${explanation}。请在 Telegram 核对，不要重复发送。`, stop:true };
    } catch { /* No confirmed receipt. Do not retry. */ }
    return { status:'unknown', error:'未能连接工作台，发送结果待核对。请在 Telegram 核对，不要重复发送。', stop:true };
  }

  function mount(root, { history, ai }) {
    let accounts = [], accountFilter = '', serverRuns = [];
    function savedRows() {
      if (!history) return read('drafts');
      const rows = new Map(read('runs').map(row => [row.id,row]));
      for (const row of serverRuns) rows.set(row.id,row);
      return [...rows.values()].sort((a,b) => b.at-a.at);
    }
    async function refresh() {
      if (history) {
        try { serverRuns = (await api('/api/user-accounts/notice-history')).runs; }
        catch (error) { if (root.isConnected) toast(error.message); }
      }
      draw();
    }
    function draw() {
      if (!root.isConnected) return;
      const rows = savedRows().filter(row => !accountFilter || row.accountId === accountFilter);
      root.innerHTML = `<div class="notice-list-head"><h2>${history ? '执行记录' : '个人账号任务'}</h2>${history ? '' : `<button class="btn" type="button" data-notice="multi">多账号发送</button><button class="btn primary" type="button" data-notice="new">${icon('plus')} 添加群发私信任务</button>`}</div>` + (rows.length ? `<div class="tablewrap"><table class="table notice-task-table"><thead><tr><th>任务名称</th><th>执行账号</th><th>内容</th><th>收件人数</th><th>${history ? '执行时间' : '更新时间'}</th><th>${history ? '结果' : '操作'}</th></tr></thead><tbody>${rows.map(row => `<tr><td>${esc(row.name)}</td><td>${esc(row.account || '未选择')}</td><td>${esc(modes[row.mode] || '文本')}</td><td>${Number(row.count ?? row.ids?.length ?? 0)}</td><td>${esc(stamp(row.at))}</td><td>${history ? `<button class="btn small" type="button" data-notice="detail" data-id="${esc(row.id)}">${runLabel(row)}</button>` : `<div class="actions"><button class="btn small" type="button" data-notice="edit" data-id="${esc(row.id)}">编辑</button><button class="btn small danger" type="button" data-notice="delete" data-id="${esc(row.id)}">删除</button></div>`}</td></tr>`).join('')}</tbody></table></div>` : `<div class="empty">${history ? '暂无个人账号执行记录' : '暂无已保存的私信任务'}</div>`);
      const filter = document.createElement('select');
      filter.className = 'field notice-account-filter';
      filter.setAttribute('aria-label', '按执行账号筛选');
      filter.replaceChildren(new Option('全部个人账号', ''), ...accounts.map(a => new Option(`${accountLabel(a)}${a.connected?'':'（未连接）'}`, a.id)));
      filter.value = accountFilter;
      filter.onchange = () => { accountFilter = filter.value; draw(); root.querySelector('.notice-account-filter')?.focus(); };
      root.querySelector('.notice-list-head').insertBefore(filter, root.querySelector('button[data-notice=new]'));
    }
    root.onclick = event => {
      const button = event.target.closest('button[data-notice]');
      if (!button) return;
      const { notice, id } = button.dataset;
      if (notice === 'multi') return MultiAccountSend.open(true);
      const row = savedRows().find(r => r.id === id);
      if (notice === 'new' || (notice === 'edit' && row)) open(row, ai, draw, accountFilter);
      if (notice === 'delete' && row && window.confirm(`删除草稿「${row.name}」？`)) {
        try { write('drafts', read('drafts').filter(r => r.id !== id)); draw(); } catch { toast('无法写入本地任务'); }
      }
      if (notice === 'detail' && row) {
        showModal(`<h3>${esc(row.name)}</h3><p>${esc(row.account)} · ${esc(stamp(row.at))}</p>${row.error ? `<p role="status">${esc(row.error)}</p>` : row.state === 'running' ? '<p>记录尚无最终结果，请先到 Telegram 核对。</p>' : ''}<ul class="notice-result-list">${(row.results || []).map(r => `<li><strong>${esc(r.title)}</strong><span class="tag ${r.status === 'sent' ? 'green' : 'gray'}">${esc(labels[r.status] || '待核对')}</span>${r.error ? `<small>${esc(r.error)}</small>` : ''}</li>`).join('')}</ul><div class="modal-actions"><button type="button" class="btn" data-close>关闭</button></div>`);
      }
    };
    refreshList = refresh;
    void refresh();
    void api('/api/user-accounts').then(data => { accounts = data.accounts; draw(); }).catch(() => {});
  }

  function open(draft, ai, draw, initialAccountId, initialSpeakers) {
    const speakerSource = initialSpeakers || draft?.speakerSource;
    const initialName = initialSpeakers ? `群发私信：${initialSpeakers.title}`.slice(0,80) : '';
    showModal(`<form id="notice-editor">
      <div class="notice-dialog-head"><h3>${draft ? '编辑群发私信任务' : '添加群发私信任务'}</h3><button class="btn notice-close" type="button" data-close aria-label="关闭任务">${icon('x')}</button></div>
      <div class="notice-dialog-body" data-n="scroll">
        <fieldset class="notice-edit" data-n="edit">
          <section class="notice-section" aria-labelledby="notice-basic"><h4 id="notice-basic">基本信息</h4><label class="community-field"><span>任务名称</span><input class="field" name="title" value="${esc(draft?.name || initialName)}" required maxlength="80" placeholder="例如：周末维护通知"></label></section>
          <section class="notice-section" aria-labelledby="notice-recipients"><h4 id="notice-recipients">目标来源</h4>
            <div class="notice-grid"><label class="community-field"><span>执行账号</span><select class="field" data-n="account" aria-label="执行账号" disabled><option>正在读取…</option></select></label><label class="community-field"><span>会话范围</span><select class="field" data-n="folder" aria-label="会话范围"><option value="0">私聊主列表</option><option value="1">已归档私聊</option></select></label></div>
            ${speakerSource ? `<p class="sub">来源群组：${esc(speakerSource.title)}</p>` : ''}
            <div class="notice-recipient-modes" role="group" aria-label="收件人来源" ${speakerSource ? 'hidden' : ''}>
              <button type="button" data-n="filter-private" aria-pressed="true">${icon('message-circle')}已有私聊</button>
              <button type="button" data-n="filter-group" aria-pressed="false" aria-controls="notice-group-filter">${icon('users')}按群筛选</button>
            </div>
            <div class="notice-stack" id="notice-group-filter" data-n="group-filter" hidden>
              <label class="community-field"><span>来源群组</span><select class="field" data-n="recipient-group" aria-label="来源群组"></select></label>
              <div class="actions"><button type="button" class="btn small" data-n="more-groups">加载更多群组</button><button type="button" class="btn small" data-n="refresh-members">刷新名单</button></div>
              <p class="sub" data-n="group-status" role="status"></p>
            </div>
            <div class="notice-recipient-tools"><input class="field" type="search" data-n="search" aria-label="搜索名单" placeholder="搜索姓名或用户名"><span class="sub" data-n="count">已选 0 人</span><button class="btn small" type="button" data-n="reload" aria-label="刷新账号和会话" title="刷新账号和会话">${icon('refresh-cw')}</button></div>
            <div class="notice-quick-select" data-n="quick-select" role="group" aria-label="快速勾选收件人" hidden>
              <button class="btn small" type="button" data-n="select-all" title="用当前搜索结果替换已选项">${icon('list-checks')} 一键全选</button>
              <div class="notice-quick-count" data-n="quick-count"><input class="field" data-n="select-count" type="text" inputmode="numeric" value="1" aria-label="快速勾选人数"><button class="btn small" type="button" data-n="select-first" title="按列表顺序替换已选收件人">${icon('list-ordered')} 按人数勾选</button></div>
            </div>
            <div class="notice-recipient-list" data-n="recipients" role="group" aria-label="私聊收件人"></div><button class="btn small" data-n="more" type="button" hidden>加载更多私聊</button>
            <p class="sub" data-n="recipient-status" role="status">读取账号…</p><button class="btn small" data-n="manage" type="button" hidden>管理个人账号</button>
          </section>
          <section class="notice-section" aria-labelledby="notice-content"><h4 id="notice-content">发送内容</h4>
            <div class="community-tabs notice-modes" aria-label="内容类型">${Object.entries(modes).map(([mode, name]) => `<button type="button" data-mode="${mode}" aria-pressed="false">${name}</button>`).join('')}</div>
            <div data-n="ai" class="notice-stack" hidden><label class="community-field"><span>生成要求</span><textarea class="field" data-n="prompt" rows="2" maxlength="4000"></textarea></label><div class="actions"><button class="btn small" type="button" data-n="generate">生成草稿</button><span class="sub" data-n="ai-status" role="status"></span></div></div>
            <div data-n="image" class="notice-stack" hidden><label class="community-field"><span>PNG / JPEG（最大 512 KB）</span><input class="field" data-n="file" type="file" accept="image/png,image/jpeg"></label><img data-n="photo" class="notice-photo" alt="图片预览" hidden></div>
            <div class="notice-stack" data-n="body"><label class="community-field"><span data-n="copy-label">私信正文</span><textarea name="text" class="field" data-n="text" rows="5" maxlength="3500" placeholder="输入要发送的内容"></textarea></label>
              <details class="notice-options" ${draft?.rawVars || draft?.link || draft?.linkPreview ? 'open' : ''}><summary>更多内容选项</summary><div class="notice-stack">
              <div class="notice-vars" aria-label="插入变量">${vars.map(key=>`<button class="btn small" data-var="${key}" type="button" title="${varHints[key]}">{${key}}</button>`).join('')}<button class="btn small" type="button" data-n="import">${icon('download')} 从 Telegram 消息导入</button></div>
              <details><summary>自定义变量</summary><label class="community-field"><span>每行一项，例如 team=运营组</span><textarea class="field" data-n="vars" rows="2" maxlength="2400"></textarea></label></details>
              <div data-n="links" class="notice-stack"><details><summary>添加文字链接</summary><div class="notice-grid"><label class="community-field"><span>链接文字</span><input class="field" name="linkLabel" maxlength="80"></label><label class="community-field"><span>链接地址</span><input class="field" name="linkUrl" maxlength="1024" placeholder="https://"></label></div></details><label class="check"><input type="checkbox" name="linkPreview" ${draft?.linkPreview?'checked':''}>显示链接预览</label></div>
              </div></details>
            </div>
            <div data-n="source" class="notice-stack" hidden><label class="community-field"><span>来源会话</span><select class="field" data-n="source-peer" aria-label="来源会话"><option value="">选择收藏夹或管理的群组、频道</option></select></label><button class="btn small" type="button" data-n="more-sources" hidden>加载更多来源</button><label class="community-field"><span>原消息</span><select class="field" data-n="source-msg" aria-label="原消息"><option value="">请选择原消息</option></select></label><button class="btn small" type="button" data-n="more-messages" hidden>加载更早消息</button><button class="btn small" type="button" data-n="use-source" hidden>导入原消息文字</button><p class="sub" data-n="source-status" role="status"></p></div>
          </section>
          <section class="notice-section" aria-labelledby="notice-run"><h4 id="notice-run">执行设置</h4><div class="notice-grid"><label class="community-field"><span>执行方式</span><input class="field" value="确认后发送一次" readonly></label><label class="community-field"><span>固定发送间隔（秒）</span><input class="field" name="interval" type="number" min="0" max="60" step="1" value="${Number(draft?.intervalSeconds || 0)}"></label></div></section>
        </fieldset>
        <div data-n="preview" class="notice-stack" hidden></div>
        <p data-n="error" class="community-error" role="alert" hidden></p>
      </div>
      <div class="modal-actions notice-dialog-foot"><button class="btn" type="button" data-close>取消</button><button class="btn" type="button" data-n="save">保存草稿</button><button class="btn" type="submit" data-n="review">${icon('eye')} 预览任务</button><button class="btn primary" type="submit" data-n="quick" title="跳过预览页面，按勾选名单发送">${icon('send')} <span data-n="quick-label">批量发送</span></button><button class="btn" type="button" data-n="back" hidden>返回编辑</button><button class="btn primary" type="button" data-n="confirm" hidden>${icon('send')} 确认发送</button></div></form>
      <dialog id="notice-single-dm" class="notice-single-dm" aria-labelledby="notice-single-dm-title">
        <form>
          <h3 id="notice-single-dm-title">单人私信</h3>
          <dl class="personal-profile"><dt>发件账号</dt><dd data-dm-account></dd><dt>收件人</dt><dd data-dm-recipient></dd></dl>
          <label class="community-field"><span>私信正文</span><textarea class="field" name="text" required rows="4" maxlength="4096"></textarea></label>
          <p class="sub" role="status" hidden></p>
          <div class="modal-actions"><button class="btn" type="button" data-dm-cancel>返回名单</button><button class="btn primary" type="submit">${icon('send')} 确认发送</button></div>
        </form>
      </dialog>`, { closeOnBackdrop: false });
    const form = document.querySelector('#notice-editor');
    const el = Object.fromEntries([...form.querySelectorAll('[data-n]')].map(n => [n.dataset.n,n]));
    const fields = form.elements;
    const set = (node, text = '') => { node.textContent = text; };
    const error = (text = '') => { el.error.hidden = !text; set(el.error,text); if (text) el.error.scrollIntoView({ block:'nearest' }); };
    let accounts = [], accountId = draft?.accountId || initialAccountId || '', mode = Object.hasOwn(modes,draft?.mode) ? draft.mode : 'text';
    let selected = new Set(draft?.ids || initialSpeakers?.authors.map(author=>author.id) || []), rows = new Map(), cursor = null, loading = false, revision = 0, busy = false, importing = false, image = draft?.image || '';
    let sources = new Map(), sourceCursor = null, sourceStarted = false, messages = new Map(), before = null, sourceRevision = 0, pendingSource = draft?.source;
    const recipientGroups = new Map(), groupAuthors = new Map(speakerSource?.authors.map(author=>[author.id, author]));
    let groupCursor, groupBusy = false, groupIssue = '', filterByGroup = Boolean(draft?.sourceGroup && !speakerSource);
    let prepared, visibleRecipients = [];
    const account = () => accounts.find(a=>a.id === accountId);
    const draftId = draft?.id || crypto.randomUUID();
    el.folder.value = String(draft?.folder ?? initialSpeakers?.folder) === '1' ? '1' : '0';
    el.text.value = draft?.text || '';
    fields.linkLabel.value = draft?.link?.label || '';
    fields.linkUrl.value = draft?.link?.url || '';
    el.vars.value = draft?.rawVars || '';
    const byGroup = () => filterByGroup || !!speakerSource;
    const recipientGroupId = () => speakerSource?.groupId || el['recipient-group'].value;
    const selectable = id => byGroup() ? !!directPeer(id) : rows.has(id);
    const directPeer = id => {
      if (!byGroup() || !groupAuthors.has(id)) return null;
      const author = groupAuthors.get(id);
      const group = recipientGroupId();
      if (rows.has(id)) return rows.get(id);
      return group && author.canPrivateMessage ? { ...author, sourceGroup: group } : null;
    };
    const requestedCount = () => /^\d+$/.test(el['select-count'].value.trim()) ? Number(el['select-count'].value) : NaN;
    const validCount = count => Number.isSafeInteger(count) && count >= 1 && count <= visibleRecipients.length;

    function state() {
      el.account.disabled = !!speakerSource || !accounts.length || busy || groupBusy;
      el.folder.disabled = !account()?.connected || busy || groupBusy;
      el.reload.disabled = loading || busy || groupBusy;
      el.more.hidden = byGroup() || !cursor;
      el.more.disabled = loading || busy || groupBusy;
      el['filter-private'].disabled = el['filter-group'].disabled = !account()?.connected || loading || busy || groupBusy;
      el['filter-private'].setAttribute('aria-pressed', String(!byGroup()));
      el['filter-group'].setAttribute('aria-pressed', String(byGroup()));
      el['group-filter'].hidden = !!speakerSource || !byGroup();
      el['recipient-group'].disabled = loading || busy || groupBusy || !recipientGroups.size;
      el['more-groups'].hidden = groupCursor === null;
      el['more-groups'].disabled = loading || busy || groupBusy;
      set(el['more-groups'], groupCursor === undefined ? '读取群组' : '加载更多群组');
      el['refresh-members'].hidden = !el['recipient-group'].value;
      el['refresh-members'].disabled = loading || busy || groupBusy;
      el.manage.hidden = !!account()?.connected;
      el.review.disabled = el.quick.disabled = !account()?.connected || !selected.size || loading || groupBusy || busy || !!activeRun;
      el.save.disabled = busy;
      set(el.count, `已选 ${selected.size} 人`);
      const visibleCount = visibleRecipients.length;
      const locked = loading || groupBusy || busy || !account()?.connected;
      el['quick-select'].hidden = visibleCount === 0;
      el['quick-count'].hidden = visibleCount < 2;
      el['select-all'].disabled = locked || !visibleCount;
      el['select-count'].disabled = locked || visibleCount < 2;
      el['select-first'].disabled = el['select-count'].disabled || !validCount(requestedCount());
      for (const button of el.recipients.querySelectorAll('[data-notice-dm]')) button.disabled = locked || !!activeRun;
    }

    function showRows() {
      const q = el.search.value.trim().replace(/^@/, '').toLowerCase();
      const grouped = byGroup();
      const matched = grouped ? [...rows.values()].filter(row=>groupAuthors.has(row.id)) : [...rows.values()];
      const candidates = grouped ? [...matched, ...[...groupAuthors.values()].filter(author=>!rows.has(author.id))] : matched;
      const list = candidates.filter(row=>`${row.title} ${row.username || ''}`.toLowerCase().includes(q));
      visibleRecipients = list.filter(row=>selectable(row.id)).map(row=>row.id);
      const empty = loading || groupBusy ? '正在同步…' : !account()?.connected ? '无可用账号' : grouped && !speakerSource && !el['recipient-group'].value ? '未选择群组' : q ? '未找到匹配结果' : grouped ? (speakerSource ? '暂无发言人' : '暂无带私聊入口的成员或发言人') : '当前页暂无私聊会话';
      el.recipients.setAttribute('aria-label', grouped ? (speakerSource ? '群内发言人' : '群成员与近期发言人') : '私聊收件人');
      el.recipients.classList.toggle('notice-group-speakers', grouped);
      const scrollTop = el.recipients.scrollTop;
      el.recipients.innerHTML = list.length ? list.map(r=>{
        const eligible = selectable(r.id);
        const dm = directPeer(r.id);
        return `<div class="publication-row notice-recipient-entry"><label class="notice-recipient-label${eligible?'':' notice-recipient-unavailable'}"><input type="checkbox" value="${esc(r.id)}" ${!eligible?'disabled':selected.has(r.id)?'checked':''}><span><strong>${esc(r.title || 'Telegram 用户')}</strong>${r.username?`<small>@${esc(r.username)}</small>`:''}${grouped?`<small>${rows.has(r.id)?'已有私聊':dm?(speakerSource || groupAuthors.get(r.id)?.recentSpeaker?'群内发言人':'群成员'):'无私信入口'}</small>`:''}</span></label>${dm?`<button class="btn small" type="button" data-notice-dm="${esc(r.id)}" aria-label="私信 ${esc(r.title || 'Telegram 用户')}">${icon('message-circle')} 私信</button>`:''}</div>`;
      }).join('') : `<div class="publication-empty">${empty}</div>`;
      el.recipients.scrollTop = scrollTop;
      set(el['group-status'], groupIssue);
      state();
    }

    function resetRecipientsGroup() {
      filterByGroup = false;
      el['recipient-group'].replaceChildren(new Option('选择来源群组', ''));
      recipientGroups.clear(); groupAuthors.clear();
      groupCursor = undefined;
      groupIssue = '';
    }

    const waitForNextPage = () => new Promise(resolve => setTimeout(resolve, 1050));

    async function loadRecipientGroups(wantedGroup) {
      if (!byGroup() || !account()?.connected || loading || busy || groupBusy || groupCursor === null) return;
      const current = el['recipient-group'].value;
      groupBusy = true;
      groupIssue = '正在读取群组…';
      showRows();
      try {
        do {
          const data = await api(url(accountId, 'dialogs', { folder:el.folder.value, ...(groupCursor ? {cursor:groupCursor} : {}) }));
          if (!form.isConnected) return;
          for (const row of data.dialogs) if (row.type === 'group') recipientGroups.set(row.id, row);
          groupCursor = data.nextCursor || null;
          if (!wantedGroup || recipientGroups.has(wantedGroup) || !groupCursor) break;
          await waitForNextPage();
        } while (form.isConnected);
        if (!form.isConnected) return;
        el['recipient-group'].replaceChildren(new Option('选择来源群组', ''), ...[...recipientGroups.values()].map(row => new Option(row.title, row.id)));
        el['recipient-group'].value = recipientGroups.has(wantedGroup) ? wantedGroup : current;
        groupIssue = wantedGroup && !recipientGroups.has(wantedGroup) ? '当前会话范围找不到草稿的来源群组' :
          recipientGroups.size ? '' : groupCursor ? '本页没有群组' : '当前会话范围没有群组';
      } catch (e) { if (form.isConnected) groupIssue = e.message; }
      finally { groupBusy = false; if (form.isConnected) showRows(); }
    }

    async function loadGroupMembers() {
      const group = el['recipient-group'].value;
      if (!recipientGroups.has(group) || !account()?.connected || loading || busy || groupBusy) return;
      groupBusy = true;
      groupAuthors.clear();
      groupIssue = '正在读取近期发言人…';
      showRows();
      let speakersError, memberError, page;
      let speakerCount = 0;
      try {
        try {
          const { speakers } = await api(url(accountId, 'group-speakers', {peer:group}));
          if (!form.isConnected) return;
          for (const speaker of speakers) groupAuthors.set(speaker.id, { ...speaker, recentSpeaker:true });
          speakerCount = speakers.length;
        } catch (e) { speakersError = e.message; }

        if (!form.isConnected) return;
        groupIssue = '正在读取成员名单…';
        showRows();
        try {
          let offset = 0;
          while (form.isConnected) {
            page = await api(url(accountId, 'group-members', {peer:group, offset}));
            if (!form.isConnected) return;
            for (const member of page.members) {
              groupAuthors.set(member.id, { ...member, recentSpeaker:groupAuthors.get(member.id)?.recentSpeaker });
            }
            offset = page.nextOffset;
            if (offset === null) break;
            showRows();
            await waitForNextPage();
          }
        } catch (e) { memberError = e.message; }

        if (!form.isConnected) return;
        const counts = [
          Number.isInteger(page?.total) ? `群成员 ${page.total} 位` : '',
          Number.isInteger(page?.visible) ? `成员名单返回 ${page.visible} 位` : '',
          speakersError ? '' : `近期发言人 ${speakerCount} 位`,
          `合计 ${groupAuthors.size} 位有私聊入口`,
        ].filter(Boolean);
        if (page?.hidden) counts.push('群成员名单对当前账号隐藏');
        else if (page?.limited) counts.push('Telegram 只返回了部分成员');
        if (memberError) counts.push('成员名单读取失败：' + memberError);
        if (speakersError) counts.push('近期发言人读取失败：' + speakersError);

        if (!memberError && !speakersError) {
          const removed = [...selected].filter(id => !groupAuthors.has(id));
          for (const id of removed) selected.delete(id);
          if (removed.length) counts.push(`已移除 ${removed.length} 位当前不可选的收件人`);
        }
        groupIssue = counts.join(' · ');
      } finally { groupBusy = false; if (form.isConnected) showRows(); }
    }

    async function load({ refresh = false, more = false } = {}) {
      const turn = ++revision;
      const live = () => form.isConnected && turn === revision;
      if (!more) { rows = new Map(); cursor = null; }
      loading = true;
      showRows();
      set(el['recipient-status'], '正在读取私聊会话…');
      try {
        if (refresh) {
          const res = await api('/api/user-accounts');
          if (!live()) return;
          accounts = res.accounts;
          if (!accountId) accountId = (accounts.find(a=>a.connected) || accounts[0])?.id || '';
          el.account.replaceChildren(new Option('选择执行账号', ''), ...accounts.map(a=>new Option(`${accountLabel(a)}${a.connected?'':'（未连接）'}`, a.id)));
          el.account.value = accountId;
        }
        if (!account()?.connected) { set(el['recipient-status'], accountId ? '执行账号未连接或不存在' : '尚未登录个人账号'); return; }
        const folder = el.folder.value;
        const data = await api(url(accountId,'notice-dialogs',{ folder, ...(cursor ? { cursor } : {}) }));
        if (!live()) return;
        for (const row of data.dialogs) rows.set(row.id,row);
        cursor = data.nextCursor;
        set(el['recipient-status'], !byGroup() && draft && [...selected].some(id=>!rows.has(id)) ? '部分已选会话不在当前页；可继续加载或清空重选' : '');
      } catch (e) { if (live()) set(el['recipient-status'],e.message); }
      finally { if (live()) { loading = false; showRows(); } }
    }

    async function loadSource(more = false) {
      const turn = ++sourceRevision;
      const live = () => form.isConnected && turn === sourceRevision;
      const a = account();
      if (!a?.connected) { set(el['source-status'],'请选择已连接的执行账号'); return; }
      set(el['source-status'],'正在读取来源…');
      el['more-sources'].disabled = true;
      try {
        const folder = el.folder.value;
        const data = await api(url(a.id,'dialogs',{ folder, ...(more && sourceCursor ? { cursor:sourceCursor } : {}) }));
        if (!live()) return;
        sourceStarted = true;
        for (const d of data.dialogs) if (d.noticeSource || d.self) sources.set(d.id,d);
        sourceCursor = data.nextCursor;
        const previous = el['source-peer'].value || pendingSource?.peer;
        el['source-peer'].replaceChildren(new Option('选择收藏夹或管理的群组、频道',''), ...[...sources.values()].map(d=>new Option(d.title,d.id)));
        if (sources.has(previous)) el['source-peer'].value = previous;
        el['more-sources'].hidden = !sourceCursor;
        set(el['source-status'], sources.size ? '' : '当前列表没有可用来源');
        if (pendingSource && sources.has(pendingSource.peer)) void loadMessages();
      } catch(e) { if (live()) set(el['source-status'],e.message); }
      finally { if (form.isConnected) el['more-sources'].disabled = false; }
    }

    async function loadMessages(more = false) {
      const peer = el['source-peer'].value, a = account();
      const turn = ++sourceRevision;
      const live = () => form.isConnected && turn === sourceRevision;
      if (!more) { messages.clear(); before = null; el['source-msg'].replaceChildren(new Option('请选择原消息','')); }
      el['more-messages'].hidden = !before;
      if (!a?.connected || !sources.has(peer)) return;
      el['more-messages'].disabled = true;
      set(el['source-status'],'正在读取原消息…');
      try {
        const data = await api(url(a.id,'history',{ peer,before:before || 0 }));
        if (!live()) return;
        for (const m of data.messages) if (m.kind !== 'service' && Number.isSafeInteger(m.id)) messages.set(m.id,m);
        const previous = el['source-msg'].value || String(pendingSource?.messageId || '');
        el['source-msg'].replaceChildren(new Option('请选择原消息',''), ...[...messages.values()].map(m=>new Option(`#${m.id} · ${(m.text || '媒体消息').replace(/\s+/g,' ').slice(0,80)}`, String(m.id))));
        if (messages.has(Number(previous))) { el['source-msg'].value = previous; pendingSource = null; }
        before = data.nextBefore;
        el['more-messages'].hidden = !before;
        set(el['source-status'], messages.size?'':'暂无可选消息');
      } catch(e) { if (live()) set(el['source-status'],e.message); }
      finally { if (form.isConnected) el['more-messages'].disabled = false; }
    }

    function resetSource() {
      sourceRevision++;
      sources.clear(); messages.clear(); sourceCursor = before = null; sourceStarted = false; pendingSource = null;
      el['source-peer'].replaceChildren(new Option('选择收藏夹或管理的群组、频道',''));
      el['source-msg'].replaceChildren(new Option('请选择原消息',''));
      el['more-sources'].hidden = el['more-messages'].hidden = true;
    }

    function setMode() {
      form.querySelectorAll('[data-mode]').forEach(e=>{ e.classList.toggle('active',e.dataset.mode === mode);e.setAttribute('aria-pressed',String(e.dataset.mode === mode)); });
      el.ai.hidden = mode !== 'ai';
      el.image.hidden = mode !== 'image';
      el.links.hidden = mode === 'image';
      el.body.hidden = mode === 'forward';
      el.source.hidden = mode !== 'forward' && !importing;
      el['use-source'].hidden = !importing;
      set(el['copy-label'], mode==='image'?'图片说明（可留空）':mode==='checklist'?'清单项目（每行一项）':'私信正文');
      const pic = picture(image);
      el.photo.hidden = !pic;
      if (pic) el.photo.src = pic; else el.photo.removeAttribute('src');
    }

    function snapshot() {
      const messageId = Number(el['source-msg'].value);
      const rawVars = el.vars.value;
      return { id:draftId, name:fields.title.value.trim(), accountId, account:account()?accountLabel(account()):draft?.account, at:Date.now(),
        ids:[...selected], sourceGroup:byGroup() ? recipientGroupId() || undefined : undefined, folder:el.folder.value, speakerSource, mode, intervalSeconds:Number(fields.interval.value || 0), text:el.text.value.trim(), rawVars,
        link:fields.linkLabel.value.trim() || fields.linkUrl.value.trim() ? { label:fields.linkLabel.value.trim(), url:fields.linkUrl.value.trim() } : undefined,
        linkPreview:fields.linkPreview.checked, image:mode === 'image' ? image : undefined,
        source:mode === 'forward' ? (messageId ? { peer:el['source-peer'].value,messageId } : pendingSource) : undefined };
    }

    function payload(task) {
      const custom = Object.create(null);
      for (const line of task.rawVars.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)) {
        const i = line.indexOf('=');
        const key = line.slice(0,i).trim();
        if (i < 1 || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key) || vars.includes(key) || Object.hasOwn(custom,key)) throw new Error('请用 key=value 定义不重复的自定义变量');
        custom[key] = line.slice(i+1).trim();
      }
      const type = task.mode === 'ai' ? 'text' : task.mode;
      return { ids:task.ids, sourceGroup:task.sourceGroup, mode:type, text:type === 'forward' ? '' : task.text, source:task.source, intervalSeconds:task.intervalSeconds,
        vars:custom, link:task.link, linkPreview:task.linkPreview, image:task.image, nonce:crypto.randomUUID() };
    }

    const sync = () => { state(); el.edit.disabled = busy; };
    function quickSelect(count) {
      if (!account()?.connected || loading || groupBusy || busy || !validCount(count)) return;
      selected = new Set(visibleRecipients.slice(0, count));
      error(); showRows();
    }
    el['select-all'].onclick = () => quickSelect(visibleRecipients.length);
    el['select-first'].onclick = () => quickSelect(requestedCount());
    el['select-count'].oninput = state;
    el['select-count'].onkeydown = event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      el['select-first'].click();
    };
    el.recipients.onchange = e => {
      const c = e.target;
      if (c.type !== 'checkbox' || !selectable(c.value)) return;
      if (c.checked) selected.add(c.value); else selected.delete(c.value);
      error(); state();
    };
    const dmDialog = document.querySelector('#notice-single-dm');
    const dmForm = dmDialog.querySelector('form');
    const dmBody = dmForm.elements.text;
    const dmCancel = dmForm.querySelector('[data-dm-cancel]');
    const dmSend = dmForm.querySelector('[type=submit]');
    const dmStatus = dmForm.querySelector('[role=status]');
    let dmTarget, dmOpener, dmPending = false;
    el.recipients.onclick = event => {
      const button = event.target.closest('[data-notice-dm]');
      if (!button || button.disabled || busy || groupBusy || loading || activeRun || dmDialog.open) return;
      const recipient = directPeer(button.dataset.noticeDm);
      const sender = account();
      if (!sender?.connected || !recipient) return;
      dmTarget = { accountId:sender.id, group:recipientGroupId(), recipient };
      dmOpener = button;
      set(dmForm.querySelector('[data-dm-account]'), accountLabel(sender));
      set(dmForm.querySelector('[data-dm-recipient]'), recipient.username ? `${recipient.title} (@${recipient.username})` : recipient.title);
      dmBody.value = '';
      dmBody.disabled = dmSend.disabled = false;
      dmStatus.hidden = true;
      dmDialog.showModal();
      dmBody.focus();
    };
    dmCancel.onclick = () => { if (!dmPending) dmDialog.close(); };
    dmDialog.addEventListener('cancel', event => { if (dmPending) event.preventDefault(); });
    dmDialog.addEventListener('close', () => {
      dmTarget = null;
      dmOpener?.focus();
    });
    dmForm.onsubmit = async event => {
      event.preventDefault();
      if (!dmDialog.open || !dmTarget || dmPending || dmSend.disabled || busy || activeRun ||
          dmTarget.accountId !== accountId || dmTarget.group !== recipientGroupId()) return;
      const text = dmBody.value.trim();
      if (!text) { dmBody.focus(); return; }
      const { recipient } = dmTarget;
      dmPending = dmBody.disabled = dmSend.disabled = dmCancel.disabled = true;
      dmStatus.hidden = false;
      set(dmStatus, '正在发送…');
      let retry = false;
      try {
        const result = await sendPrivateText(accountId, recipient, text);
        if (result.status === 'sent') {
          dmDialog.close(); toast('单人私信已发送');
        } else {
          retry = result.status === 'failed';
          set(dmStatus, result.error);
        }
      } finally {
        dmPending = dmCancel.disabled = false;
        dmBody.disabled = dmSend.disabled = !retry;
      }
    };
    el.search.oninput = () => { el.recipients.scrollTop = 0; showRows(); };
    const changeContext = () => {
      selected.clear(); el.search.value=''; resetSource(); resetRecipientsGroup(); error();
      void load().then(()=>{ if (form.isConnected && (mode === 'forward' || importing)) void loadSource(); });
    };
    el.account.onchange = () => { accountId=el.account.value;el.folder.value='0';changeContext(); };
    el.folder.onchange = speakerSource ? () => {
      resetSource(); error();
      void load().then(()=>{ if (form.isConnected && (mode === 'forward' || importing)) void loadSource(); });
    } : changeContext;
    function changeRecipientFilter(nextByGroup) {
      if (nextByGroup === byGroup()) return;
      selected.clear(); el.search.value = ''; error();
      if (nextByGroup) filterByGroup = true;
      else resetRecipientsGroup();
      showRows();
      if (byGroup()) void loadRecipientGroups();
    }
    el['filter-private'].onclick = () => changeRecipientFilter(false);
    el['filter-group'].onclick = () => changeRecipientFilter(true);
    el['recipient-group'].onchange = () => {
      selected.clear(); groupAuthors.clear(); groupIssue = '';
      el.search.value = ''; error(); showRows();
      if (el['recipient-group'].value) void loadGroupMembers();
    };
    el['more-groups'].onclick = () => void loadRecipientGroups();
    el['refresh-members'].onclick = () => void loadGroupMembers();
    el.more.onclick = () => void load({more:true});
    el.reload.onclick = () => byGroup() && !speakerSource && el['recipient-group'].value ? void loadGroupMembers() : void load({refresh:true});
    el.manage.onclick = () => { closeModal();setView('accounts'); };
    el['source-peer'].onchange = () => { pendingSource=null;void loadMessages(); };
    el['more-sources'].onclick = () => void loadSource(true);
    el['more-messages'].onclick = () => void loadMessages(true);
    el.import.onclick = () => { importing=!importing;setMode();if (importing&&!sourceStarted) void loadSource(); };
    el['use-source'].onclick = () => {
      const message = messages.get(Number(el['source-msg'].value));
      if (!message?.text) { error('这条消息没有可导入的文字');return; }
      el.text.value=message.text.slice(0,3500);importing=false;setMode();error();el.text.focus();
    };
    form.onclick = e => {
      const choice=e.target.closest('[data-mode]');
      if (choice) { mode=choice.dataset.mode;importing=false;setMode();error();if (mode==='forward'&&!sourceStarted) void loadSource(); }
      const chip=e.target.closest('[data-var]');
      if (chip) { el.text.setRangeText(`{${chip.dataset.var}}`,el.text.selectionStart,el.text.selectionEnd,'end');el.text.focus(); }
    };
    el.file.onchange = async () => {
      const file = el.file.files[0];
      if (!file) return;
      if (file.size > 512*1024 || !['image/png','image/jpeg'].includes(file.type)) { el.file.value='';error('请选择不超过 512 KB 的 PNG 或 JPEG');return; }
      const reader = new FileReader();
      reader.onload = () => { if (form.isConnected && el.file.files[0] === file) { image=String(reader.result).split(',')[1] || '';setMode();error(); } };
      reader.onerror = () => error('无法读取图片');
      reader.readAsDataURL(file);
    };
    el.generate.onclick = async () => {
      const prompt=el.prompt.value.trim();
      if (!(account()?.aiReady ?? ai())) {set(el['ai-status'],'请先在「AI 模型」中配置并启用模型');return;}
      if (!prompt) {set(el['ai-status'],'请填写生成要求');return;}
      const a = account(), current = el.text.value;
      if (!a?.connected) {set(el['ai-status'],'请选择已连接的执行账号');return;}
      el.generate.disabled=true;set(el['ai-status'],'正在生成…');
      try { const res=await api(url(a.id,'draft'),{method:'POST',body:JSON.stringify({prompt})});if(form.isConnected && mode==='ai') { if(accountId===a.id && el.text.value===current) { el.text.value=String(res.text).slice(0,3500);set(el['ai-status'],'草稿已生成'); } else set(el['ai-status'],'账号或正文已变更，未覆盖草稿'); } }
      catch(e){if(form.isConnected)set(el['ai-status'],e.message);}
      finally{el.generate.disabled=false;}
    };

    el.save.onclick = () => {
      const task = snapshot();
      if (!task.name) { error('请填写任务名称');fields.title.focus();return; }
      try { store('drafts',task);closeModal();draw();toast('草稿已保存'); }
      catch (cause) { error(cause.message); }
    };

    function showReview(show) {
      el.edit.hidden = el.save.hidden = el.review.hidden = el.quick.hidden = show;
      el.preview.hidden = el.back.hidden = !show;
      el.confirm.hidden = !show || !prepared;
      el['scroll'].scrollTop=0;
      if (show) el.back.focus(); else fields.title.focus();
    }

    form.onsubmit = async e => {
      e.preventDefault();
      if (busy || !el.preview.hidden || activeRun || loading || groupBusy) return;
      const quick = e.submitter === el.quick;
      const task = snapshot();
      if (!task.name || !account()?.connected || !task.ids.length || !fields.interval.checkValidity()) return error('请填写任务名称、执行账号和收件人，并检查发送间隔');
      if ([...selected].some(id=>!selectable(id))) return error('请先加载所有已选收件人，或切换会话范围后重选');
      if (mode==='forward' && !messages.has(Number(el['source-msg'].value))) return error('请从来源会话选择原消息');
      busy=true;sync();error();
      if (quick) set(el['quick-label'], '准备发送…');
      try {
        const body={...payload(task),title:task.name};
        if (quick && body.mode === 'text' && !body.link && !body.linkPreview && !/\{[A-Za-z][A-Za-z0-9_]{0,31}\}/.test(body.text)) {
          if (!body.text) return error('请填写发送内容');
          const recipients = task.ids.map(id=>byGroup() ? directPeer(id) : rows.get(id));
          await sendNotice({task,body,recipients});
          return;
        }
        const result=await api(url(task.accountId,'notice-preview'),{method:'POST',body:JSON.stringify(body)});
        if(!form.isConnected)return;
        if (result.recipients.length !== task.ids.length || result.recipients.some((r,i)=>r.id!==task.ids[i])) {
          return error('收件人名单已变更，请刷新后重试');
        }
        if (quick) {
          await sendNotice({task,body});
          return;
        }
        prepared={task,body};
        el.preview.innerHTML=`<h4>发送预览</h4><dl class="personal-profile"><dt>任务</dt><dd>${esc(task.name)}</dd><dt>执行账号</dt><dd>${esc(task.account)}</dd><dt>收件人</dt><dd>${task.ids.length} 位</dd><dt>发送间隔</dt><dd>${task.intervalSeconds} 秒</dd>${result.sourceTitle?`<dt>转发来源</dt><dd>${esc(result.sourceTitle)}</dd>`:''}</dl>${task.image?`<img class="notice-photo" src="${picture(task.image)}" alt="待发送图片">`:''}${result.recipients.map(r=>`<section class="notice-section"><h4>${esc(r.title)}</h4><pre class="community-message notice-preview-text">${esc(r.text || '')}</pre>${r.linkUrl?`<p class="sub">${esc(r.linkLabel)} → ${esc(r.linkUrl)}</p>`:''}</section>`).join('')}`;
        showReview(true);
      } catch(err){if(form.isConnected)error(err.message);}
      finally{busy=false;if(form.isConnected){set(el['quick-label'],'批量发送');sync();}}
    };
    el.back.onclick=()=>{prepared=null;showReview(false);error();};
    el.confirm.onclick=()=>{
      if (prepared && !busy) void sendNotice(prepared);
    };

    async function sendNotice({task, body, recipients}) {
      if (activeRun) return error('已有私信任务正在发送，请等它结束后再试');
      const record = { id:body.nonce, name:task.name, accountId:task.accountId, account:task.account, count:task.ids.length, at:Date.now(), mode:task.mode, state:'running', results:[] };
      try {recordRuns([record]);} catch {error('无法保存执行记录，本次未发送');return;}
      activeRun=record.id;busy=true;sync();el.confirm.disabled=el.back.disabled=true;
      for (const button of form.querySelectorAll('[data-close]')) button.disabled=true;
      set(el.confirm,'正在发送…');
      set(el['quick-label'],'发送中…');
      try {
        if (recipients) {
          const interval = Math.max(1100, task.intervalSeconds * 1000);
          for (const [index, recipient] of recipients.entries()) {
            if (index) await new Promise(resolve=>setTimeout(resolve, interval));
            set(el['quick-label'], `发送中 ${index+1}/${recipients.length}`);
            const { status, error: reason, stop } = await sendPrivateText(task.accountId, recipient, body.text);
            record.results.push({ id:recipient.id, title:recipient.title, status, error:reason });
            if (stop) {
              record.error = reason;
              for (const remaining of recipients.slice(index+1)) record.results.push({ id:remaining.id, title:remaining.title, status:'skipped', error:'本次发送已停止' });
              break;
            }
            if (index+1 < recipients.length) store('runs',record);
          }
        } else {
          const data=await api(url(task.accountId,'notices'),{method:'POST',body:JSON.stringify(body)});
          record.results=data.results; record.error=data.error;
        }
      } catch(e){record.error=`${e.message}。若结果不明，请先到 Telegram 核对。`;}
      finally{
        activeRun='';record.state='finished';record.finishedAt=Date.now();
        try {store('runs',record);} catch {toast('执行结果未能保存到账号，请在 Telegram 核对');}
        if(form.isConnected){
          const sent = record.results.filter(r=>r.status==='sent').length;
          closeModal();
          toast(`任务结束 · 已发送 ${sent} / ${record.count}${record.error ? ' · ' + record.error : ''}`);
        }
        window.dispatchEvent(new Event('tg-notice-update'));
      }
    }
    setMode();
    if (initialSpeakers) el.text.focus();
    void load({refresh:true}).then(async () => {
      if (!form.isConnected) return;
      if (filterByGroup) {
        await loadRecipientGroups(draft.sourceGroup);
        if (form.isConnected && el['recipient-group'].value === draft.sourceGroup) await loadGroupMembers();
      }
      if (form.isConnected && mode === 'forward') void loadSource();
    });
  }
  function openFromSpeakers({ accountId, folder, groupId, title, authors }) {
    open(null, ()=>liveState.ai?.enabled, ()=>{}, accountId, {
      folder, groupId, title, authors:authors.map(({ id, title, username, canPrivateMessage })=>({ id, title, username, canPrivateMessage })),
    });
  }
  return { mount, openFromSpeakers, recordRuns };
})();
