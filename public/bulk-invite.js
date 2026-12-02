/* global document, window, api, esc, toast, heading, workspaceStore */
'use strict';

window.BulkInvite = (() => {
  const USERS_STORAGE_KEY = 'tg-bulk-invite-users-v1';
  const GROUPS_STORAGE_KEY = 'tg-bulk-invite-groups-v1';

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
      // ignore storage errors
    }
  };

  let accounts = [];
  let jobState = {
    running: false,
    totalUsers: 0,
    totalGroups: 0,
    success: 0,
    failed: 0,
    pendingUsers: [],
    failedItems: [],
    results: [],
    logs: [],
    accountStats: {},
  };
  let usersText = String(loadStored(USERS_STORAGE_KEY, '') || '');
  let groupsText = String(loadStored(GROUPS_STORAGE_KEY, '') || '');
  let statusFilter = '';
  let moduleFilter = '';
  const selectedIds = new Set();
  let pollTimer = null;
  let rootEl = null;

  const countLines = text =>
    String(text || '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean).length;

  const accountName = a =>
    a.persona?.alias ||
    [a.firstName, a.lastName].filter(Boolean).join(' ') ||
    (a.username ? `@${a.username}` : a.userId);

  const accountIdentity = a => a.phone || (a.username ? `@${a.username}` : a.userId);

  const savedAccountIssue = a => a.issues?.invite || a.issues?.global || Object.values(a.issues || {})[0] || null;

  const accountHasIssue = a => {
    const stat = jobState.accountStats?.[a.id];
    if (stat?.hasIssue || stat?.disabled) return true;
    if (a.connection === 'relogin') return true;
    return Object.keys(a.issues || {}).length > 0;
  };

  const accountStatusLabel = a => {
    const stat = jobState.accountStats?.[a.id];
    if (stat?.hasIssue || stat?.disabled) return { text: stat.statusText || '受限停用', cls: 'danger' };
    const savedIssue = savedAccountIssue(a);
    if (savedIssue) return { text: savedIssue.code || '账号异常', cls: 'danger' };
    if (a.connected) return { text: '已登录', cls: 'green' };
    if (a.connection === 'restoring') return { text: '连接中', cls: 'blue' };
    if (a.connection === 'relogin') return { text: '待重登', cls: 'orange' };
    return { text: '未登录', cls: 'gray' };
  };

  function filteredAccounts() {
    return accounts.filter(a => {
      const modules = Array.isArray(a.modules) ? a.modules : [];
      if (moduleFilter === 'invite' && !modules.includes('invite')) return false;
      if (moduleFilter === 'compatible' && modules.length && !modules.includes('invite')) return false;
      if (moduleFilter === 'unassigned' && modules.length) return false;

      const hasIssue = accountHasIssue(a);
      if (statusFilter === 'healthy') return a.connected && !hasIssue;
      if (statusFilter === 'connected') return a.connected || hasIssue;
      if (statusFilter === 'issue') return hasIssue;
      if (statusFilter === 'offline') return !a.connected;
      return true;
    });
  }

  function renderAccountRows() {
    if (!rootEl) return;
    const tbody = rootEl.querySelector('[data-bi-accounts-body]');
    const countLabel = rootEl.querySelector('[data-bi-account-count]');
    const allBox = rootEl.querySelector('[data-bi-select-all]');
    if (!tbody) return;

    const visible = filteredAccounts();
    if (countLabel) {
      countLabel.textContent = `(${accounts.length}/${selectedIds.size})`;
    }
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
              ? `成功 ${stat.invited} / 失败 ${stat.failed} · 曾标红(${savedIssue.code})`
              : `成功 ${stat.invited} / 失败 ${stat.failed}`
          : savedIssue
            ? `异常(${savedIssue.message || savedIssue.code})`
            : a.connected
              ? '就绪'
              : '离线';
        return `<tr class="${hasIssue ? 'is-account-issue' : ''}">
          <td><input type="checkbox" data-bi-acc="${esc(a.id)}" ${selectedIds.has(a.id) ? 'checked' : ''} ${jobState.running ? 'disabled' : ''}></td>
          <td>${idx + 1}</td>
          <td class="bi-mono">${esc(accountIdentity(a))}</td>
          <td><span class="tag ${st.cls}">${esc(st.text)}</span></td>
          <td class="bi-log-cell" title="${esc(logText)}">${esc(logText)}</td>
          <td>${esc(accountName(a))}</td>
        </tr>`;
      })
      .join('');
  }

  function renderStatusBoxes() {
    if (!rootEl) return;
    const failedBox = rootEl.querySelector('[data-bi-failed-box]');
    const pendingBox = rootEl.querySelector('[data-bi-pending-box]');
    const successCount = rootEl.querySelector('[data-bi-success-count]');
    const failedCount = rootEl.querySelector('[data-bi-failed-count]');
    const logBox = rootEl.querySelector('[data-bi-logs]');
    const startBtn = rootEl.querySelector('[data-bi-start]');
    const stopBtn = rootEl.querySelector('[data-bi-stop]');
    const exportBtn = rootEl.querySelector('[data-bi-export]');

    if (failedBox) {
      failedBox.value = (jobState.failedItems || [])
        .map(item => `${item.user} ${item.error}`)
        .join('\n');
    }
    if (pendingBox) {
      pendingBox.value = (jobState.pendingUsers || []).join('\n');
    }
    if (successCount) successCount.textContent = String(jobState.success || 0);
    if (failedCount) failedCount.textContent = String(jobState.failed || 0);
    if (startBtn) startBtn.disabled = Boolean(jobState.running);
    if (stopBtn) stopBtn.disabled = !jobState.running;
    if (exportBtn) exportBtn.disabled = !(jobState.results && jobState.results.length);

    if (logBox) {
      const logs = jobState.logs || [];
      logBox.innerHTML = logs.length
        ? logs
            .map(
              l =>
                `<div class="bi-log-line is-${esc(l.level || 'info')}"><span>[${esc(l.time)}]</span> ${esc(l.message)}</div>`
            )
            .join('')
        : '<div class="bi-log-empty">等待开始任务…</div>';
      logBox.scrollTop = logBox.scrollHeight;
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
      const next = await api('/api/user-accounts/bulk-invite');
      jobState = next;
      for (const acc of accounts) {
        const st = next.accountStats?.[acc.id];
        if (st?.hasIssue && !acc.issues?.invite) {
          acc.issues = { ...(acc.issues || {}), invite: { code: st.statusText || 'ACCOUNT_ISSUE', message: st.statusText || '账号异常' } };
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
      minDelaySec: numVal('minDelaySec', 1),
      maxDelaySec: numVal('maxDelaySec', 5),
      disableOnLimit: val('disableOnLimit').checked,
      stopOnAddFailed: val('stopOnAddFailed').checked,
      stopOnInviteExpired: val('stopOnInviteExpired').checked,
      stopOnChatRestricted: val('stopOnChatRestricted').checked,
      perAccountLimit: numVal('perAccountLimit', 0),
      perGroupUserLimit: numVal('perGroupUserLimit', 0),
      perAccountGroupLimit: numVal('perAccountGroupLimit', 0),
      perGroupTotalLimit: numVal('perGroupTotalLimit', 0),
      perAccountJoinLimit: numVal('perAccountJoinLimit', 0),
      leaveAfterDone: val('leaveAfterDone').checked,
      contactsMode: val('contactsMode').checked,
    };
  }

  function exportCsv() {
    const rows = jobState.results || [];
    if (!rows.length) return;
    const header = '序号,目标用户,目标群组,执行账号,结果,错误码,时间';
    const body = rows
      .map(r =>
        [r.index, r.user, r.group, r.account, r.status === 'success' ? '成功' : '失败', r.error || '', r.time]
          .map(v => `"${String(v ?? '').replaceAll('"', '""')}"`)
          .join(',')
      )
      .join('\r\n');
    const href = URL.createObjectURL(new Blob(['\ufeff' + header + '\r\n' + body], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = href;
    a.download = `bulk-invite-${Date.now()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  function mount(container) {
    rootEl = container;
    container.innerHTML =
      heading(
        '批量拉人',
        '输入目标用户（手机号 / ID / @用户名）与群组链接，使用已登录的个人账号按限制策略逐个拉入群组',
        `<button class="btn" type="button" data-bi-refresh-accounts>刷新账号</button><button class="btn" type="button" data-go="accounts">管理账号</button>`
      ) +
      `<div class="bi-shell">
        <div class="bi-top-grid">
          <section class="panel bi-col-left">
            <div class="bi-section-head">
              <strong>要拉入的用户（一行一个，支持手机号 / ID / @用户名）</strong>
              <div class="bi-head-tools">
                <span class="bi-count" data-bi-users-count>${countLines(usersText)}</span>
                <button class="btn small" type="button" data-bi-clear-users>清空</button>
              </div>
            </div>
            <textarea class="field bi-textarea-main" data-bi-users placeholder="每行一个手机号、Telegram 用户 ID 或 @用户名&#10;例如：&#10;14155550101&#10;+14155550101&#10;@username">${esc(usersText)}</textarea>
            <div class="bi-subbox">
              <div class="bi-sublabel">失败数据</div>
              <textarea class="field bi-textarea-sub" data-bi-failed-box readonly placeholder="拉入失败的账号与原因将显示在此处"></textarea>
            </div>
            <div class="bi-subbox">
              <div class="bi-sublabel">未处理</div>
              <textarea class="field bi-textarea-sub" data-bi-pending-box readonly placeholder="未处理或中断后剩余的用户"></textarea>
            </div>
          </section>

          <div class="bi-col-right">
            <section class="panel bi-groups-box">
              <div class="bi-section-head">
                <strong>要拉入的群组或频道（一行一个链接或 @用户名）</strong>
                <div class="bi-head-tools">
                  <span class="bi-count" data-bi-groups-count>${countLines(groupsText)}</span>
                  <button class="btn small" type="button" data-bi-clear-groups>清空</button>
                </div>
              </div>
              <textarea class="field bi-textarea-groups" data-bi-groups placeholder="每行一个群链接、@用户名或群 ID&#10;例如：&#10;https://t.me/+xxxxxxxxxxxx&#10;https://t.me/mygroup">${esc(groupsText)}</textarea>
            </section>

            <section class="panel bi-accounts-box">
              <div class="bi-section-head">
                <strong>参与拉人的账户 <span data-bi-account-count>(0/0)</span></strong>
                <div class="bi-head-tools">
                  <label class="check"><input type="checkbox" data-bi-select-all>全部</label>
                  <select class="field bi-compact" data-bi-status-filter>
                    <option value="">全部状态</option>
                    <option value="connected">已登录</option>
                    <option value="healthy">正常（不红）</option>
                    <option value="issue">异常（标红）</option>
                    <option value="offline">未登录</option>
                  </select>
                  <select class="field bi-compact" data-bi-module-filter aria-label="板块筛选">
                    <option value="" selected>全部板块</option>
                    <option value="compatible">拉人+通用</option>
                    <option value="invite">仅拉人板块</option>
                    <option value="unassigned">未分板块</option>
                  </select>
                  <input class="field bi-num-sm" type="number" min="1" value="1" data-bi-range-from aria-label="起始序号">
                  <span>-</span>
                  <input class="field bi-num-sm" type="number" min="1" value="30" data-bi-range-to aria-label="结束序号">
                  <button class="btn small" type="button" data-bi-range-select>选择</button>
                  <button class="btn small healthy-pick" type="button" data-bi-select-healthy title="仅勾选当前列表中未标红的正常已登录账号">选不红账号</button>
                  <button class="btn small" type="button" data-bi-range-invert>反选</button>
                  <button class="btn small" type="button" data-bi-range-clear>取消</button>
                </div>
              </div>
              <div class="tablewrap bi-accounts-table-wrap">
                <table class="table bi-accounts-table">
                  <thead>
                    <tr>
                      <th style="width:36px"></th>
                      <th style="width:48px">#</th>
                      <th>手机号码 / 标识</th>
                      <th>账号状态</th>
                      <th>日志</th>
                      <th>显示名字</th>
                    </tr>
                  </thead>
                  <tbody data-bi-accounts-body></tbody>
                </table>
              </div>
            </section>
          </div>
        </div>

        <section class="panel bi-controls-panel">
          <div class="bi-controls-row">
            <div class="bi-control-group">
              <label>单账号拉人时间间隔(秒)</label>
              <input class="field bi-num-sm" type="number" name="minDelaySec" min="0" max="300" value="1">
              <span>~</span>
              <input class="field bi-num-sm" type="number" name="maxDelaySec" min="0" max="300" value="5">
            </div>
            <label class="check"><input type="checkbox" name="disableOnLimit" checked>账号限制立即停用</label>
            <label class="check"><input type="checkbox" name="stopOnAddFailed" checked>CHAT_MEMBER_ADD_FAILED 停止该群拉人</label>
            <label class="check"><input type="checkbox" name="stopOnInviteExpired" checked>INVITE_HASH_EXPIRED 停止该群拉人</label>
            <label class="check"><input type="checkbox" name="stopOnChatRestricted" checked>CHAT_RESTRICTED 停止该群拉人</label>
            <div class="bi-stats-inline">
              <span class="bi-stat-ok">成功：<b data-bi-success-count>0</b></span>
              <span class="bi-stat-err">失败：<b data-bi-failed-count>0</b></span>
            </div>
          </div>

          <div class="bi-controls-row">
            <label class="bi-limit-item">单账号拉人数量 <input class="field bi-num-sm" type="number" name="perAccountLimit" min="0" value="4"> <small>(0 不限制)</small></label>
            <label class="bi-limit-item">单群拉人用户数量 <input class="field bi-num-sm" type="number" name="perGroupUserLimit" min="0" value="0"> <small>(0 不限制)</small></label>
            <label class="bi-limit-item">单账号对单群拉人数量 <input class="field bi-num-sm" type="number" name="perAccountGroupLimit" min="0" value="1"> <small>(0 不限制)</small></label>
            <label class="bi-limit-item">单群组总拉人数量 <input class="field bi-num-sm" type="number" name="perGroupTotalLimit" min="0" value="0"> <small>(0 不限制)</small></label>
            <label class="bi-limit-item">单账号进群数量 <input class="field bi-num-sm" type="number" name="perAccountJoinLimit" min="0" value="0"> <small>(0 不限制)</small></label>
            <label class="check"><input type="checkbox" name="leaveAfterDone">完成后退群</label>
            <label class="check"><input type="checkbox" name="contactsMode">联系人模式</label>
            <div class="bi-run-actions">
              <button class="btn primary" type="button" data-bi-start>开始工作</button>
              <button class="btn danger" type="button" data-bi-stop disabled>取消工作</button>
            </div>
          </div>
        </section>

        <section class="panel bi-bottom-panel">
          <div class="bi-section-head">
            <strong>运行日志与报表</strong>
            <div class="bi-head-tools">
              <button class="btn small" type="button" data-bi-export disabled>导出结果 CSV</button>
            </div>
          </div>
          <div class="bi-log-viewer" data-bi-logs></div>
        </section>
      </div>`;

    const usersArea = container.querySelector('[data-bi-users]');
    const groupsArea = container.querySelector('[data-bi-groups]');

    usersArea.oninput = () => {
      usersText = usersArea.value;
      saveStored(USERS_STORAGE_KEY, usersText);
      container.querySelector('[data-bi-users-count]').textContent = String(countLines(usersText));
    };
    groupsArea.oninput = () => {
      groupsText = groupsArea.value;
      saveStored(GROUPS_STORAGE_KEY, groupsText);
      container.querySelector('[data-bi-groups-count]').textContent = String(countLines(groupsText));
    };

    container.querySelector('[data-bi-clear-users]').onclick = () => {
      usersText = '';
      usersArea.value = '';
      saveStored(USERS_STORAGE_KEY, usersText);
      container.querySelector('[data-bi-users-count]').textContent = '0';
    };
    container.querySelector('[data-bi-clear-groups]').onclick = () => {
      groupsText = '';
      groupsArea.value = '';
      saveStored(GROUPS_STORAGE_KEY, groupsText);
      container.querySelector('[data-bi-groups-count]').textContent = '0';
    };

    container.querySelector('[data-bi-refresh-accounts]').onclick = refreshAccounts;
    container.querySelector('[data-bi-status-filter]').onchange = e => {
      statusFilter = e.target.value;
      renderAccountRows();
    };
    container.querySelector('[data-bi-module-filter]').onchange = e => {
      moduleFilter = e.target.value;
      renderAccountRows();
    };

    container.querySelector('[data-bi-select-all]').onchange = e => {
      const visible = filteredAccounts();
      if (e.target.checked) visible.forEach(a => selectedIds.add(a.id));
      else visible.forEach(a => selectedIds.delete(a.id));
      renderAccountRows();
    };

    container.querySelector('[data-bi-accounts-body]').onchange = e => {
      const box = e.target;
      if (!box.dataset.biAcc) return;
      if (box.checked) selectedIds.add(box.dataset.biAcc);
      else selectedIds.delete(box.dataset.biAcc);
      renderAccountRows();
    };

    container.querySelector('[data-bi-range-select]').onclick = () => {
      const from = Math.max(1, Number(container.querySelector('[data-bi-range-from]').value || 1));
      const to = Math.max(from, Number(container.querySelector('[data-bi-range-to]').value || from));
      filteredAccounts().forEach((a, idx) => {
        if (idx + 1 >= from && idx + 1 <= to) selectedIds.add(a.id);
      });
      renderAccountRows();
    };
    container.querySelector('[data-bi-select-healthy]').onclick = () => {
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
    container.querySelector('[data-bi-range-invert]').onclick = () => {
      filteredAccounts().forEach(a => {
        if (selectedIds.has(a.id)) selectedIds.delete(a.id);
        else selectedIds.add(a.id);
      });
      renderAccountRows();
    };
    container.querySelector('[data-bi-range-clear]').onclick = () => {
      selectedIds.clear();
      renderAccountRows();
    };

    container.querySelector('[data-bi-start]').onclick = async () => {
      const chosen = accounts.filter(a => selectedIds.has(a.id) && a.connected).map(a => a.id);
      if (!chosen.length) {
        toast('请至少勾选 1 个已登录的个人账号');
        return;
      }
      try {
        jobState = await api('/api/user-accounts/bulk-invite/start', {
          method: 'POST',
          body: JSON.stringify({
            accountIds: chosen,
            usersText,
            groupsText,
            config: readConfig(),
          }),
        });
        renderStatusBoxes();
        renderAccountRows();
        startPolling();
        toast('批量拉人任务已启动');
      } catch (error) {
        toast(error.message);
      }
    };

    container.querySelector('[data-bi-stop]').onclick = async () => {
      try {
        const res = await api('/api/user-accounts/bulk-invite/stop', { method: 'POST', body: '{}' });
        jobState = res.state;
        renderStatusBoxes();
        toast('已发送停止指令');
      } catch (error) {
        toast(error.message);
      }
    };

    container.querySelector('[data-bi-export]').onclick = exportCsv;

    void refreshAccounts();
    void pollStatus().then(() => {
      if (jobState.running) startPolling();
    });
  }

  return { mount, stop: stopPolling };
})();
