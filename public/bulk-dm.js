/* global document, window, api, esc, toast, heading, showModal, closeModal, workspaceStore */
'use strict';

window.BulkDm = (() => {
  const MSG_STORAGE_KEY = 'tg-bulk-dm-messages-v1';
  const USERS_STORAGE_KEY = 'tg-bulk-dm-users-v1';
  const CONFIG_STORAGE_KEY = 'tg-bulk-dm-config-v1';
  const HISTORY_STORAGE_KEY = 'tg-bulk-dm-history-v1';
  const PENDING_STORAGE_KEY = 'tg-bulk-dm-pending-v1';
  const FAILED_STORAGE_KEY = 'tg-bulk-dm-failed-v1';
  const POSTBOT_FORMAT_VERSION = 2;
  const isPostBotCode = text => /^@postbot[ \t]+\S+$/i.test(String(text || '').trim());

  let accounts = [];
  let jobState = {
    running: false,
    totalUsers: 0,
    totalMessages: 0,
    success: 0,
    failed: 0,
    pendingUsers: [],
    failedItems: [],
    results: [],
    logs: [],
    accountStats: {},
  };

  const loadStored = (key, fallback) => {
    try {
      const raw = typeof workspaceStore !== 'undefined' ? workspaceStore.getItem(key) : window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  };
  const saveStored = (key, val) => {
    try {
      const str = JSON.stringify(val);
      if (typeof workspaceStore !== 'undefined') workspaceStore.setItem(key, str);
      else window.localStorage.setItem(key, str);
    } catch {
      // ignore storage quota errors
    }
  };

  let usersText = loadStored(USERS_STORAGE_KEY, '');
  let messages = loadStored(MSG_STORAGE_KEY, []);
  if (!Array.isArray(messages)) messages = [];
  let historyRows = loadStored(HISTORY_STORAGE_KEY, []);
  if (!Array.isArray(historyRows)) historyRows = [];
  let savedPendingText = String(loadStored(PENDING_STORAGE_KEY, '') || '');
  let savedFailedText = String(loadStored(FAILED_STORAGE_KEY, '') || '');

  let statusFilter = 'connected';
  let moduleFilter = '';
  let hidePhone = false;
  const selectedIds = new Set();
  let pollTimer = null;
  let rootEl = null;

  const countLines = text =>
    String(text || '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean).length;

  const maskPhone = value => {
    const str = String(value || '');
    if (!hidePhone || str.length < 7) return str;
    return `${str.slice(0, 4)}****${str.slice(-3)}`;
  };

  const accountIdentity = a => maskPhone(a.phone || (a.username ? `@${a.username}` : a.userId));

  const savedAccountIssue = a => a.issues?.dm || a.issues?.global || Object.values(a.issues || {})[0] || null;

  const accountHasIssue = a => {
    const stat = jobState.accountStats?.[a.id];
    if (stat?.hasIssue) return true;
    if (stat?.disabled && stat.statusText !== '达到上限' && stat.statusText !== '就绪') return true;
    if (a.connection === 'relogin') return true;
    return Object.keys(a.issues || {}).length > 0;
  };

  const accountStatusLabel = a => {
    const stat = jobState.accountStats?.[a.id];
    if (stat?.hasIssue || (stat?.disabled && stat.statusText !== '达到上限')) {
      return { text: stat.statusText || '受限停用', cls: 'danger' };
    }
    const savedIssue = savedAccountIssue(a);
    if (savedIssue) return { text: savedIssue.code || '账号异常', cls: 'danger' };
    if (stat?.disabled && stat.statusText === '达到上限') return { text: '达到上限', cls: 'gray' };
    if (a.connected) return { text: '已登录', cls: 'green' };
    if (a.connection === 'restoring') return { text: '连接中', cls: 'blue' };
    if (a.connection === 'relogin') return { text: '待重登', cls: 'orange' };
    return { text: '未登录', cls: 'gray' };
  };

  function filteredAccounts() {
    return accounts.filter(a => {
      const modules = Array.isArray(a.modules) ? a.modules : [];
      if (moduleFilter === 'dm' && !modules.includes('dm')) return false;
      if (moduleFilter === 'compatible' && modules.length && !modules.includes('dm')) return false;
      if (moduleFilter === 'unassigned' && modules.length) return false;

      const hasIssue = accountHasIssue(a);
      if (statusFilter === 'healthy') return a.connected && !hasIssue;
      if (statusFilter === 'connected') return a.connected || hasIssue;
      if (statusFilter === 'issue') return hasIssue;
      if (statusFilter === 'offline') return !a.connected;
      return true;
    });
  }

  const formatMessagePreview = raw => {
    const text = String(raw || '');
    if (!text.trim()) return '（仅附件）';
    const tokenPattern = /(@[A-Za-z][A-Za-z0-9_]*bot)\s+([^\s]+)|\[([^\]\n]+)\]\(((?:https?:\/\/|tg:\/\/)[^\s)]+)\)/gi;
    const formatLine = line => {
      let out = '';
      let last = 0;
      for (const m of line.matchAll(tokenPattern)) {
        out += esc(line.slice(last, m.index));
        if (m[1]) {
          out += `<span class="bd-inline-bot">${esc(m[1])}</span> <span class="bd-inline-query">${esc(m[2])}</span>`;
        } else {
          out += `<span class="bd-link-tag" title="${esc(m[4])}">${esc(m[0])}</span>`;
        }
        last = m.index + m[0].length;
      }
      out += esc(line.slice(last));
      return out;
    };
    return text.split(/\r?\n/).map(formatLine).join(' / ');
  };

  function renderMessageRows() {
    if (!rootEl) return;
    const tbody = rootEl.querySelector('[data-bd-messages-body]');
    const countLabel = rootEl.querySelector('[data-bd-msg-count]');
    const allBox = rootEl.querySelector('[data-bd-msg-select-all]');
    if (!tbody) return;

    const selectedCount = messages.filter(m => m.selected).length;
    if (countLabel) countLabel.textContent = `(已选 ${selectedCount}/${messages.length})`;
    if (allBox) {
      allBox.checked = messages.length > 0 && selectedCount === messages.length;
      allBox.indeterminate = selectedCount > 0 && selectedCount < messages.length;
    }

    if (!messages.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="empty">暂无消息，请点击下方「编辑消息列表」添加</td></tr>`;
      return;
    }

    tbody.innerHTML = messages
      .map(
        (m, idx) => `<tr>
          <td style="text-align:center"><input type="checkbox" data-bd-msg-idx="${idx}" ${m.selected ? 'checked' : ''} ${jobState.running ? 'disabled' : ''}></td>
          <td>${esc(m.type || '普通')}</td>
          <td class="bd-msg-preview" title="${esc(m.text || '')}">${formatMessagePreview(m.text)}</td>
          <td class="bd-att-cell">${esc(m.attachment?.name || '')}</td>
        </tr>`
      )
      .join('');
  }

  function renderAccountRows() {
    if (!rootEl) return;
    const tbody = rootEl.querySelector('[data-bd-accounts-body]');
    const countLabel = rootEl.querySelector('[data-bd-account-count]');
    const allBox = rootEl.querySelector('[data-bd-select-all]');
    if (!tbody) return;

    const visible = filteredAccounts();
    if (countLabel) countLabel.textContent = `(${accounts.length}/${selectedIds.size})`;
    if (allBox) {
      const checkedVisible = visible.filter(a => selectedIds.has(a.id)).length;
      allBox.checked = visible.length > 0 && checkedVisible === visible.length;
      allBox.indeterminate = checkedVisible > 0 && checkedVisible < visible.length;
    }

    if (!visible.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty">暂无符合条件的个人账号，请先在「TG 账号」导入或登录</td></tr>`;
      return;
    }

    tbody.innerHTML = visible
      .map((a, idx) => {
        const st = accountStatusLabel(a);
        const stat = jobState.accountStats?.[a.id];
        const hasIssue = accountHasIssue(a);
        const savedIssue = savedAccountIssue(a);
        const logText = stat
          ? stat.disabled
            ? `已停用(${stat.statusText})`
            : savedIssue
              ? `${stat.lastLog || `成功 ${stat.sent} / 失败 ${stat.failed}`} · 曾标红(${savedIssue.code})`
              : stat.lastLog || `成功 ${stat.sent} / 失败 ${stat.failed}`
          : savedIssue
            ? `异常(${savedIssue.message || savedIssue.code})`
            : a.connected
              ? '就绪'
              : '离线';
        return `<tr class="${hasIssue ? 'is-account-issue' : ''}">
          <td><input type="checkbox" data-bd-acc="${esc(a.id)}" ${selectedIds.has(a.id) ? 'checked' : ''} ${jobState.running ? 'disabled' : ''}></td>
          <td>${idx + 1}</td>
          <td class="bi-mono">${esc(accountIdentity(a))}</td>
          <td><span class="tag ${st.cls}">${esc(st.text)}</span></td>
          <td class="bi-log-cell" title="${esc(logText)}">${esc(logText)}</td>
          <td style="text-align:center"><button class="btn small danger" type="button" data-bd-remove-acc="${esc(a.id)}" ${jobState.running ? 'disabled' : ''}>删除</button></td>
        </tr>`;
      })
      .join('');

    const warnEl = rootEl.querySelector('.bd-account-warn');
    if (warnEl) {
      const unusable = accounts
        .filter(a => accountHasIssue(a))
        .map(a => `${accountIdentity(a)}(${accountStatusLabel(a).text})`);
      warnEl.textContent = unusable.length
        ? `异常/已标红账号（${unusable.length}）：${unusable.join('、')}`
        : '请多选择账号，避免单账号私发过多死号(30)';
    }
  }

  function renderStatusBoxes() {
    if (!rootEl) return;
    const failedBox = rootEl.querySelector('[data-bd-failed-box]');
    const pendingBox = rootEl.querySelector('[data-bd-pending-box]');
    const successCount = rootEl.querySelector('[data-bd-success-count]');
    const failedCount = rootEl.querySelector('[data-bd-failed-count]');
    const logBox = rootEl.querySelector('[data-bd-logs]');
    const reportBody = rootEl.querySelector('[data-bd-report-body]');
    const startBtn = rootEl.querySelector('[data-bd-start]');
    const stopBtn = rootEl.querySelector('[data-bd-stop]');
    const exportBtn = rootEl.querySelector('[data-bd-export]');

    if (failedBox) {
      if (jobState.startedAt) {
        const nextFailed = (jobState.failedItems || []).map(item => `${item.user} ${item.error}`).join('\n');
        if (nextFailed !== savedFailedText) {
          savedFailedText = nextFailed;
          saveStored(FAILED_STORAGE_KEY, savedFailedText);
        }
      }
      failedBox.value = savedFailedText;
    }
    if (pendingBox) {
      if (jobState.startedAt) {
        const nextPending = (jobState.pendingUsers || []).join('\n');
        if (nextPending !== savedPendingText) {
          savedPendingText = nextPending;
          saveStored(PENDING_STORAGE_KEY, savedPendingText);
        }
      }
      pendingBox.value = savedPendingText;
    }
    if (successCount) successCount.textContent = String(jobState.success || 0);
    if (failedCount) failedCount.textContent = String(jobState.failed || 0);
    if (startBtn) startBtn.disabled = Boolean(jobState.running);
    if (stopBtn) stopBtn.disabled = !jobState.running;
    const mergeHistory = results => {
      if (!results?.length) return;
      const runKey = jobState.startedAt || 'run';
      const existing = new Set(historyRows.map(item => item.uid));
      let added = false;
      for (const r of results) {
        const uid = `${runKey}#${r.index}`;
        if (existing.has(uid)) continue;
        existing.add(uid);
        historyRows.unshift({ ...r, uid });
        added = true;
      }
      if (added) {
        if (historyRows.length > 500) historyRows.length = 500;
        saveStored(HISTORY_STORAGE_KEY, historyRows);
      }
    };
    mergeHistory(jobState.results);

    const clearHistoryBtn = rootEl.querySelector('[data-bd-clear-history]');
    if (exportBtn) exportBtn.disabled = !historyRows.length;
    if (clearHistoryBtn) clearHistoryBtn.disabled = !historyRows.length;

    if (logBox) {
      const logs = jobState.logs || [];
      logBox.innerHTML = logs.length
        ? logs
            .map(l => `<div class="bi-log-line is-${esc(l.level || 'info')}"><span>[${esc(l.time)}]</span> ${esc(l.message)}</div>`)
            .join('')
        : '<div class="bi-log-empty">等待开始私发任务…</div>';
      logBox.scrollTop = logBox.scrollHeight;
    }

    if (reportBody) {
      const fmtTime = iso => {
        if (!iso) return '—';
        try {
          return new Date(iso).toLocaleString('zh-CN', { hour12: false });
        } catch {
          return String(iso);
        }
      };
      reportBody.innerHTML = historyRows.length
        ? historyRows
            .slice(0, 200)
            .map(
              r => `<tr>
                <td class="bi-mono">${esc(fmtTime(r.time))}</td>
                <td>${esc(r.user)}</td>
                <td>${esc(r.resolvedUser || '—')}</td>
                <td>${esc(r.account)}</td>
                <td class="bd-msg-preview" title="${esc(r.content || '')}">${r.content ? formatMessagePreview(r.content) : '—'}</td>
                <td><span class="tag ${r.status === 'success' ? 'green' : 'danger'}">${r.status === 'success' ? '成功' : esc(r.error || '失败')}</span></td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="6" class="empty">暂无发送报表</td></tr>';
    }
  }

  async function refreshAccounts() {
    try {
      const data = await api('/api/user-accounts');
      accounts = data.accounts || [];
      const validIds = new Set(accounts.map(a => a.id));
      for (const id of [...selectedIds]) {
        if (!validIds.has(id)) selectedIds.delete(id);
      }
      renderAccountRows();
    } catch (error) {
      toast(error.message);
    }
  }

  async function pollStatus() {
    if (!rootEl || !rootEl.isConnected) {
      stopPolling();
      return;
    }
    try {
      const wasRunning = jobState.running;
      const next = await api('/api/user-accounts/bulk-dm');
      jobState = next;
      for (const acc of accounts) {
        const st = next.accountStats?.[acc.id];
        if (st?.hasIssue && !acc.issues?.dm) {
          acc.issues = { ...(acc.issues || {}), dm: { code: st.statusText || 'ACCOUNT_ISSUE', message: st.lastLog || st.statusText || '账号异常' } };
        }
      }
      renderStatusBoxes();
      renderAccountRows();
      if (!next.running) {
        stopPolling();
        if (wasRunning) void refreshAccounts();
      }
    } catch {
      stopPolling();
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = window.setInterval(pollStatus, 1000);
  }

  function stopPolling() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function readConfig() {
    const val = name => rootEl.querySelector(`[name="${name}"]`);
    const numVal = (name, fallback) => {
      const raw = val(name).value.trim();
      return raw === '' ? fallback : Number(raw);
    };
    return {
      onlyContacts: val('onlyContacts').checked,
      mutual: val('mutual').checked,
      receiveCount: numVal('receiveCount', 1),
      disableOnLimit: val('disableOnLimit').checked,
      silent: val('silent').checked,
      background: val('background').checked,
      threads: numVal('threads', 0),
      minDelaySec: numVal('minDelaySec', 10),
      maxDelaySec: numVal('maxDelaySec', 15),
      delayMode: val('delayMode').value,
      singleLineSend: val('singleLineSend').checked,
      perAccountLimit: numVal('perAccountLimit', 3),
      showPhone: val('showPhone').checked,
      delayMinutes: numVal('delayMinutes', 0),
      linkPreview: val('linkPreview').checked,
      contactsMode: val('contactsMode').checked,
      dropAuthor: val('dropAuthor').checked,
      voiceFirst: val('voiceFirst').checked,
      hidePhone: val('hidePhone').checked,
      perUserMinDelaySec: numVal('perUserMinDelaySec', 1),
      perUserMaxDelaySec: numVal('perUserMaxDelaySec', 3),
      listSendMode: val('listSendMode').value,
      postBotFormat: val('postBotFormat').value,
      postBotFormatVersion: POSTBOT_FORMAT_VERSION,
      deleteAfterSend: val('deleteAfterSend').checked,
      deleteDelaySec: numVal('deleteDelaySec', 0),
      pinMessage: val('pinMessage').checked,
    };
  }

  function applyStoredConfig() {
    const saved = loadStored(CONFIG_STORAGE_KEY, null);
    if (!saved || typeof saved !== 'object') return;
    for (const [key, value] of Object.entries(saved)) {
      if (key === 'postBotFormat' && saved.postBotFormatVersion !== POSTBOT_FORMAT_VERSION) continue;
      const el = rootEl?.querySelector(`[name="${key}"]`);
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = Boolean(value);
      else if (value !== undefined && value !== null) el.value = String(value);
    }
    hidePhone = Boolean(saved.hidePhone);
  }

  function exportCsv() {
    const rows = historyRows;
    if (!rows.length) return;
    const header = '序号,时间,目标手机号/用户,匹配Telegram用户,执行账号,执行内容,结果,错误码';
    const body = rows
      .map((r, idx) =>
        [idx + 1, r.time || '', r.user, r.resolvedUser || '', r.account, r.content || '', r.status === 'success' ? '成功' : '失败', r.error || '']
          .map(v => `"${String(v ?? '').replaceAll('"', '""')}"`)
          .join(',')
      )
      .join('\r\n');
    const href = URL.createObjectURL(new Blob(['\ufeff' + header + '\r\n' + body], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = href;
    a.download = `bulk-dm-${Date.now()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  function openMessageEditor() {
    let draftList = messages.map(m => ({ ...m }));
    let pendingAttachment = null;

    showModal(
      `<div class="bd-editor-modal">
        <h3>编辑私发消息列表</h3>
        <div class="bd-editor-form">
          <div class="bd-editor-row">
            <label>类型
              <select class="field" id="bdEditType">
                <option value="普通">普通</option>
                <option value="图片">图片</option>
                <option value="文件">文件</option>
                <option value="语音">语音</option>
              </select>
            </label>
            <label>附件（可选）
              <input class="field" type="file" id="bdEditFile">
            </label>
          </div>
          <label>消息内容（支持 [文字](https://...) 超链接，或 @PostBot 代码 发送行内卡片）
            <textarea class="field" id="bdEditText" rows="4" placeholder="例如 @PostBot 你的代码。只填写这一行并留空附件，即可发送 PostBot 卡片。"></textarea>
          </label>
          <div class="bd-syntax-hint" id="bdSyntaxHint"></div>
          <div class="actions">
            <button class="btn primary" type="button" id="bdAddMsgBtn">＋ 添加到列表</button>
          </div>
        </div>
        <div class="tablewrap bd-editor-table-wrap">
          <table class="table">
            <thead><tr><th>类型</th><th>消息内容</th><th>附件</th><th style="width:72px">操作</th></tr></thead>
            <tbody id="bdEditTableBody"></tbody>
          </table>
        </div>
        <div class="modal-actions">
          <button class="btn" type="button" data-close>取消</button>
          <button class="btn primary" type="button" id="bdSaveMsgList">保存列表</button>
        </div>
      </div>`,
      { closeOnBackdrop: false }
    );

    const tbody = document.querySelector('#bdEditTableBody');
    const fileInput = document.querySelector('#bdEditFile');
    const textInput = document.querySelector('#bdEditText');
    const typeSelect = document.querySelector('#bdEditType');
    const syntaxHint = document.querySelector('#bdSyntaxHint');

    const updateSyntaxHint = () => {
      const val = String(textInput.value || '');
      const hasInlineBot = /@([A-Za-z][A-Za-z0-9_]*bot)\s+([^\s]+)/i.test(val);
      const hasLink = /\[([^\]\n]+)\]\(((?:https?:\/\/|tg:\/\/)[^\s)]+)\)/.test(val);
      if (hasInlineBot || hasLink) {
        syntaxHint.innerHTML = `识别预览：${formatMessagePreview(val)}`;
        if (isPostBotCode(val)) {
          const help = document.createElement('div');
          help.textContent = '只填代码并留空附件时，按页面下方的「PostBot 格式」发送。';
          syntaxHint.append(help);
        }
      } else {
        syntaxHint.textContent = '';
      }
    };
    textInput.oninput = updateSyntaxHint;

    const drawDrafts = () => {
      tbody.innerHTML = draftList.length
        ? draftList
            .map(
              (m, idx) => `<tr>
                <td>${esc(m.type || '普通')}</td>
                <td class="bd-msg-preview" title="${esc(m.text || '')}">${formatMessagePreview(m.text)}</td>
                <td>${esc(m.attachment?.name || '—')}</td>
                <td><button class="btn small danger" type="button" data-bd-del-draft="${idx}">删除</button></td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="4" class="empty">消息列表为空，请在上方添加</td></tr>';
    };

    fileInput.onchange = () => {
      const file = fileInput.files?.[0];
      if (!file) {
        pendingAttachment = null;
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        toast('附件不能超过 5MB');
        fileInput.value = '';
        pendingAttachment = null;
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const base64 = result.includes(',') ? result.split(',')[1] : result;
        pendingAttachment = { name: file.name, mimeType: file.type, dataBase64: base64 };
      };
      reader.readAsDataURL(file);
    };

    const commitPendingDraft = () => {
      const text = textInput.value.trim();
      if (!text && !pendingAttachment) return false;
      draftList.push({
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        selected: true,
        type: typeSelect.value || '普通',
        text,
        attachment: pendingAttachment,
      });
      textInput.value = '';
      fileInput.value = '';
      pendingAttachment = null;
      updateSyntaxHint();
      return true;
    };

    document.querySelector('#bdAddMsgBtn').onclick = () => {
      if (!commitPendingDraft()) {
        toast('请输入消息内容或选择附件');
        return;
      }
      drawDrafts();
    };

    tbody.onclick = e => {
      const btn = e.target.closest('[data-bd-del-draft]');
      if (!btn) return;
      draftList.splice(Number(btn.dataset.bdDelDraft), 1);
      drawDrafts();
    };

    document.querySelector('#bdSaveMsgList').onclick = () => {
      commitPendingDraft();
      messages = draftList;
      saveStored(MSG_STORAGE_KEY, messages);
      renderMessageRows();
      closeModal();
      toast('消息列表已保存');
    };

    drawDrafts();
  }

  function mount(container) {
    rootEl = container;
    container.innerHTML =
      heading(
        '批量私发',
        '在左侧输入用户手机号（或 @用户名），自动搜索目标用户并使用已登录账号按策略批量发送私信',
        `<button class="btn" type="button" data-bd-refresh-accounts>刷新账号</button><button class="btn" type="button" data-go="accounts">管理账号</button>`
      ) +
      `<div class="bi-shell">
        <div class="bi-top-grid bd-top-grid">
          <section class="panel bi-col-left">
            <div class="bi-section-head">
              <strong>要私发的用户(一行一个 采集格式)</strong>
              <div class="bi-head-tools">
                <label class="check"><input type="checkbox" name="onlyContacts">仅联系人</label>
                <label class="check"><input type="checkbox" name="mutual">双向</label>
                <span class="bi-count" data-bd-users-count>${countLines(usersText)}</span>
                <button class="btn small" type="button" data-bd-clear-users title="清空列表">清空</button>
              </div>
            </div>
            <textarea class="field bi-textarea-main bd-textarea-users" data-bd-users placeholder="每行输入一个用户手机号（自动搜索用户后发送），也支持 @用户名&#10;例如：&#10;+8613800138000&#10;8613800138000&#10;@example_user">${esc(usersText)}</textarea>
            <div class="bi-subbox">
              <div class="bi-sublabel">失败数据</div>
              <textarea class="field bi-textarea-sub" data-bd-failed-box readonly placeholder="搜索或发送失败的手机号与原因将显示在此处"></textarea>
            </div>
            <div class="bi-subbox">
              <div class="bi-sublabel">未处理</div>
              <textarea class="field bi-textarea-sub" data-bd-pending-box readonly placeholder="未处理或中断后剩余的手机号"></textarea>
            </div>
          </section>

          <div class="bi-col-right">
            <section class="panel bd-messages-box">
              <div class="bi-section-head">
                <strong>要私发的消息列表 <span data-bd-msg-count>(已选 0/0)</span></strong>
              </div>
              <div class="tablewrap bd-messages-table-wrap">
                <table class="table bd-messages-table">
                  <thead>
                    <tr>
                      <th style="width:48px;text-align:center">选择</th>
                      <th style="width:68px">类型</th>
                      <th>消息内容</th>
                      <th style="width:110px">附件</th>
                    </tr>
                  </thead>
                  <tbody data-bd-messages-body></tbody>
                </table>
              </div>
              <div class="bd-messages-foot">
                <label class="check"><input type="checkbox" data-bd-msg-select-all>全部</label>
                <button class="btn small" type="button" data-bd-edit-messages>编辑消息列表</button>
              </div>
            </section>

            <section class="panel bi-accounts-box">
              <div class="bi-section-head">
                <strong>参与私发的账户 <span data-bd-account-count>(0/0)</span></strong>
                <div class="bi-head-tools">
                  <label class="check"><input type="checkbox" data-bd-select-all>全部</label>
                  <select class="field bi-compact" data-bd-status-filter>
                    <option value="connected" selected>已登录</option>
                    <option value="healthy">正常（不红）</option>
                    <option value="issue">异常（标红）</option>
                    <option value="offline">未登录</option>
                    <option value="">全部状态</option>
                  </select>
                  <select class="field bi-compact" data-bd-module-filter aria-label="板块筛选">
                    <option value="" selected>全部板块</option>
                    <option value="compatible">私发+通用</option>
                    <option value="dm">仅私发板块</option>
                    <option value="unassigned">未分板块</option>
                  </select>
                  <input class="field bi-num-sm" type="number" min="1" value="1" data-bd-range-from aria-label="起始序号">
                  <span>~</span>
                  <input class="field bi-num-sm" type="number" min="1" value="100" data-bd-range-to aria-label="结束序号">
                  <button class="btn small" type="button" data-bd-range-select>选择</button>
                  <button class="btn small healthy-pick" type="button" data-bd-select-healthy title="仅勾选当前列表中未标红的正常已登录账号">选不红账号</button>
                  <button class="btn small" type="button" data-bd-range-invert>反选</button>
                  <button class="btn small" type="button" data-bd-range-clear>取消</button>
                </div>
              </div>
              <div class="bd-account-warn">请多选择账号，避免单账号私发过多死号(30)</div>
              <div class="tablewrap bi-accounts-table-wrap">
                <table class="table bi-accounts-table">
                  <thead>
                    <tr>
                      <th style="width:36px"></th>
                      <th style="width:48px">#</th>
                      <th>手机号码</th>
                      <th>账号状态</th>
                      <th>日志</th>
                      <th style="width:68px;text-align:center">操作</th>
                    </tr>
                  </thead>
                  <tbody data-bd-accounts-body></tbody>
                </table>
              </div>
            </section>
          </div>
        </div>

        <section class="panel bi-controls-panel bd-controls-panel">
          <div class="bd-controls-left">
            <div class="bi-controls-row">
              <label class="bi-limit-item">用户接收消息次数 <input class="field bi-num-sm" type="number" name="receiveCount" min="1" max="20" value="1"></label>
              <label class="check"><input type="checkbox" name="disableOnLimit" checked>账号限制立即停用</label>
              <label class="check"><input type="checkbox" name="silent">静音消息</label>
              <label class="check"><input type="checkbox" name="background">后台消息</label>
              <label class="bi-limit-item">线程数量 <input class="field bi-num-sm" type="number" name="threads" min="0" max="20" value="0"></label>
            </div>
            <div class="bi-controls-row">
              <div class="bi-control-group">
                <label>单账号发送信息时间间隔(秒)</label>
                <input class="field bi-num-sm" type="number" name="minDelaySec" min="0" max="300" value="10">
                <span>~</span>
                <input class="field bi-num-sm" type="number" name="maxDelaySec" min="0" max="300" value="15">
                <select class="field bi-compact" name="delayMode">
                  <option value="default">默认</option>
                  <option value="random">随机</option>
                  <option value="fixed">固定</option>
                </select>
              </div>
              <label class="check"><input type="checkbox" name="singleLineSend">单行单发</label>
            </div>
            <div class="bi-controls-row">
              <label class="bi-limit-item">单账号私发数量 <input class="field bi-num-sm" type="number" name="perAccountLimit" min="0" value="3"> <small>(0 不限制)</small></label>
              <label class="check"><input type="checkbox" name="showPhone" checked>显示手机号码</label>
            </div>
            <div class="bi-controls-row">
              <label class="bi-limit-item">延时分钟 <input class="field bi-num-sm" type="number" name="delayMinutes" min="0" max="1440" value="0"></label>
              <label class="check"><input type="checkbox" name="linkPreview" checked>链接预览</label>
              <label class="check"><input type="checkbox" name="contactsMode">联系人模式</label>
              <label class="check"><input type="checkbox" name="dropAuthor">转发去除作者</label>
              <label class="check"><input type="checkbox" name="voiceFirst">语音优先</label>
              <label class="check"><input type="checkbox" name="hidePhone">隐藏手机号码</label>
            </div>
            <div class="bi-controls-row">
              <div class="bi-control-group">
                <label>单人信息时间间隔(秒)</label>
                <input class="field bi-num-sm" type="number" name="perUserMinDelaySec" min="0" max="300" value="1">
                <span>-</span>
                <input class="field bi-num-sm" type="number" name="perUserMaxDelaySec" min="0" max="300" value="3">
              </div>
              <label class="bi-limit-item">列表发送方式
                <select class="field bi-compact" name="listSendMode">
                  <option value="random">随机一条</option>
                  <option value="sequential">顺序一条</option>
                  <option value="all">全部发送</option>
                </select>
              </label>
              <label class="bi-limit-item">PostBot 格式
                <select class="field bi-compact" name="postBotFormat">
                  <option value="card">原样卡片</option>
                  <option value="photo-link">图片文字链接</option>
                </select>
              </label>
            </div>
          </div>

          <div class="bd-controls-right">
            <div class="bi-stats-inline bd-stats-box">
              <span class="bi-stat-ok">成功：<b data-bd-success-count>0</b></span>
              <span class="bi-stat-err">失败：<b data-bd-failed-count>0</b></span>
            </div>
            <div class="bi-controls-row">
              <label class="check"><input type="checkbox" name="deleteAfterSend">删除消息</label>
              <label class="bi-limit-item">延迟(秒) <input class="field bi-num-sm" type="number" name="deleteDelaySec" min="0" max="3600" value="0"></label>
              <label class="check"><input type="checkbox" name="pinMessage">置顶</label>
            </div>
            <div class="bi-run-actions bd-run-buttons">
              <button class="btn primary" type="button" data-bd-start>开始工作</button>
              <button class="btn danger" type="button" data-bd-stop disabled>取消工作</button>
            </div>
          </div>
        </section>

        <div class="bd-bottom-grid">
          <section class="panel bi-bottom-panel">
            <div class="bi-section-head">
              <strong>日志</strong>
            </div>
            <div class="bi-log-viewer" data-bd-logs></div>
          </section>

          <section class="panel bi-bottom-panel">
            <div class="bi-section-head">
              <strong>报表（历史记录）</strong>
              <div class="bi-head-tools">
                <button class="btn small" type="button" data-bd-clear-history disabled>清空报表</button>
                <button class="btn small" type="button" data-bd-export disabled>导出结果 CSV</button>
              </div>
            </div>
            <div class="tablewrap bd-report-wrap">
              <table class="table bd-report-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>目标</th>
                    <th>匹配用户</th>
                    <th>执行账号</th>
                    <th>执行内容</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody data-bd-report-body></tbody>
              </table>
            </div>
          </section>
        </div>
      </div>`;

    applyStoredConfig();
    const controlsPanel = container.querySelector('.bd-controls-panel');
    if (controlsPanel) {
      controlsPanel.addEventListener('change', () => {
        saveStored(CONFIG_STORAGE_KEY, readConfig());
      });
    }

    const usersArea = container.querySelector('[data-bd-users]');
    usersArea.oninput = () => {
      usersText = usersArea.value;
      saveStored(USERS_STORAGE_KEY, usersText);
      container.querySelector('[data-bd-users-count]').textContent = String(countLines(usersText));
    };

    container.querySelector('[data-bd-clear-users]').onclick = () => {
      usersText = '';
      usersArea.value = '';
      saveStored(USERS_STORAGE_KEY, usersText);
      container.querySelector('[data-bd-users-count]').textContent = '0';
    };

    container.querySelector('[data-bd-edit-messages]').onclick = openMessageEditor;

    container.querySelector('[data-bd-msg-select-all]').onchange = e => {
      const checked = e.target.checked;
      messages.forEach(m => {
        m.selected = checked;
      });
      saveStored(MSG_STORAGE_KEY, messages);
      renderMessageRows();
    };

    container.querySelector('[data-bd-messages-body]').onchange = e => {
      const box = e.target;
      if (box.dataset.bdMsgIdx === undefined) return;
      const idx = Number(box.dataset.bdMsgIdx);
      if (messages[idx]) {
        messages[idx].selected = box.checked;
        saveStored(MSG_STORAGE_KEY, messages);
        renderMessageRows();
      }
    };

    container.querySelector('[name="hidePhone"]').onchange = e => {
      hidePhone = e.target.checked;
      container.querySelector('[name="showPhone"]').checked = !hidePhone;
      renderAccountRows();
    };
    container.querySelector('[name="showPhone"]').onchange = e => {
      hidePhone = !e.target.checked;
      container.querySelector('[name="hidePhone"]').checked = hidePhone;
      renderAccountRows();
    };

    container.querySelector('[data-bd-refresh-accounts]').onclick = refreshAccounts;
    container.querySelector('[data-bd-status-filter]').onchange = e => {
      statusFilter = e.target.value;
      renderAccountRows();
    };
    container.querySelector('[data-bd-module-filter]').onchange = e => {
      moduleFilter = e.target.value;
      renderAccountRows();
    };

    container.querySelector('[data-bd-select-all]').onchange = e => {
      const visible = filteredAccounts();
      if (e.target.checked) visible.forEach(a => selectedIds.add(a.id));
      else visible.forEach(a => selectedIds.delete(a.id));
      renderAccountRows();
    };

    container.querySelector('[data-bd-accounts-body]').onchange = e => {
      const box = e.target;
      if (!box.dataset.bdAcc) return;
      if (box.checked) selectedIds.add(box.dataset.bdAcc);
      else selectedIds.delete(box.dataset.bdAcc);
      renderAccountRows();
    };

    container.querySelector('[data-bd-accounts-body]').onclick = async e => {
      const btn = e.target.closest('[data-bd-remove-acc]');
      if (!btn || jobState.running) return;
      const acc = accounts.find(a => a.id === btn.dataset.bdRemoveAcc);
      if (!acc) return;
      if (!window.confirm(`确定删除账号「${accountIdentity(acc)}」？本地会话和配置将被删除。`)) return;
      btn.disabled = true;
      try {
        await api(`/api/user-accounts/${encodeURIComponent(acc.id)}`, { method: 'DELETE' });
        selectedIds.delete(acc.id);
        toast('账号已删除');
        await refreshAccounts();
      } catch (error) {
        toast(error.message);
        if (btn.isConnected) btn.disabled = false;
      }
    };

    container.querySelector('[data-bd-range-select]').onclick = () => {
      const from = Math.max(1, Number(container.querySelector('[data-bd-range-from]').value || 1));
      const to = Math.max(from, Number(container.querySelector('[data-bd-range-to]').value || from));
      filteredAccounts().forEach((a, idx) => {
        if (idx + 1 >= from && idx + 1 <= to) selectedIds.add(a.id);
      });
      renderAccountRows();
    };
    container.querySelector('[data-bd-select-healthy]').onclick = () => {
      selectedIds.clear();
      let picked = 0;
      filteredAccounts().forEach(a => {
        if (a.connected && !accountHasIssue(a)) {
          selectedIds.add(a.id);
          picked += 1;
        }
      });
      renderAccountRows();
      toast(`已选中 ${picked} 个正常（不红）账号`);
    };
    container.querySelector('[data-bd-range-invert]').onclick = () => {
      filteredAccounts().forEach(a => {
        if (selectedIds.has(a.id)) selectedIds.delete(a.id);
        else selectedIds.add(a.id);
      });
      renderAccountRows();
    };
    container.querySelector('[data-bd-range-clear]').onclick = () => {
      selectedIds.clear();
      renderAccountRows();
    };

    container.querySelector('[data-bd-start]').onclick = async () => {
      const chosen = accounts.filter(a => selectedIds.has(a.id) && a.connected).map(a => a.id);
      if (!chosen.length) {
        toast('请至少勾选 1 个已登录的个人账号');
        return;
      }
      const chosenMsgs = messages.filter(m => m.selected);
      if (!chosenMsgs.length) {
        toast('请在「要私发的消息列表」中勾选至少 1 条消息');
        return;
      }
      try {
        const config = readConfig();
        const sendsPostBot = chosenMsgs.some(message => isPostBotCode(message.text) && !message.attachment?.dataBase64);
        if (sendsPostBot && !jobState.postBotFormats?.includes(config.postBotFormat)) {
          const status = await api('/api/user-accounts/bulk-dm');
          if (!status.postBotFormats?.includes(config.postBotFormat)) {
            toast(`当前工作台（${window.location.host}）还未加载 PostBot 格式选项，请重启这个端口的服务后再发。`);
            return;
          }
        }
        saveStored(CONFIG_STORAGE_KEY, config);
        jobState = await api('/api/user-accounts/bulk-dm/start', {
          method: 'POST',
          body: JSON.stringify({
            accountIds: chosen,
            usersText,
            messages: chosenMsgs,
            config,
          }),
        });
        renderStatusBoxes();
        renderAccountRows();
        startPolling();
        toast('批量私发任务已启动');
      } catch (error) {
        toast(error.message);
      }
    };

    container.querySelector('[data-bd-stop]').onclick = async () => {
      try {
        const res = await api('/api/user-accounts/bulk-dm/stop', { method: 'POST', body: '{}' });
        jobState = res.state;
        renderStatusBoxes();
        toast('已发送停止指令');
      } catch (error) {
        toast(error.message);
      }
    };

    container.querySelector('[data-bd-export]').onclick = exportCsv;
    container.querySelector('[data-bd-clear-history]').onclick = () => {
      historyRows = [];
      saveStored(HISTORY_STORAGE_KEY, historyRows);
      renderStatusBoxes();
    };

    renderMessageRows();
    void refreshAccounts();
    void pollStatus().then(() => {
      if (jobState.running) startPolling();
    });
  }

  return { mount, stop: stopPolling };
})();
