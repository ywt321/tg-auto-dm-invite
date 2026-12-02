let personalLoadId = 0;
let personalData = { accounts: [], configured: false, aiReady: false };
const selectedPersonalAccounts = new Set();
let removingPersonalAccounts = false;
let personalModuleFilter = '';
let personalIssueFilter = '';
const MODULE_LABELS = { dm: '批量私发', invite: '批量拉人', broadcast: '群发消息', engagement: 'AI 炒群' };
const ISSUE_SCOPE_LABELS = { ...MODULE_LABELS, global: '全局/授权' };
const personalUrl = (id, suffix = '') => `/api/user-accounts/${encodeURIComponent(id)}${suffix}`;
const accountName = a => [a.firstName, a.lastName].filter(Boolean).join(' ') || (a.username ? `@${a.username}` : a.userId);
const accountLabel = a => a.persona.alias || accountName(a);
const connectionLabel = a => a.connected ? '已连接' : a.connection === 'restoring' ? '恢复连接中' : a.connection === 'relogin' ? '待重新登录' : '未连接';
const accountTime = value => value ? new Date(value).toLocaleString('zh-CN') : '未刷新';
const activeDialog = element => element?.isConnected && document.querySelector('#modalBackdrop').classList.contains('open');
const personalButton = (action, label, account, extra = '') => `<button type="button" class="btn small ${extra}" data-personal="${action}" data-account-id="${esc(account.id)}">${label}</button>`;

function accountIssueEntries(a) {
  const entries = Object.entries(a.issues || {}).map(([scope, info]) => ({
    scope,
    label: ISSUE_SCOPE_LABELS[scope] || scope,
    code: info?.code || 'ACCOUNT_ISSUE',
    message: info?.message || info?.code || '账号异常',
    at: info?.at || '',
  }));
  if (a.connection === 'relogin' && !a.issues?.global) {
    entries.push({ scope: 'global', label: '全局/授权', code: '待重新登录', message: 'Telegram 授权已失效，请重新登录', at: '' });
  }
  return entries;
}

const accountIsRed = a => accountIssueEntries(a).length > 0;

function visiblePersonalAccounts() {
  return personalData.accounts.filter(a => {
    const modules = Array.isArray(a.modules) ? a.modules : [];
    if (personalModuleFilter === 'unassigned' && modules.length) return false;
    if (personalModuleFilter && personalModuleFilter !== 'unassigned' && !modules.includes(personalModuleFilter)) return false;
    const isRed = accountIsRed(a);
    if (personalIssueFilter === 'healthy' && isRed) return false;
    if (personalIssueFilter === 'issue' && !isRed) return false;
    return true;
  });
}

function updatePersonalSelection() {
  const panel = document.querySelector('#userAccountsPanel');
  const all = panel?.querySelector('[data-personal-select-all]');
  if (!all) return;
  const boxes = [...panel.querySelectorAll('[data-personal-select]')];
  for (const box of boxes) {
    box.checked = selectedPersonalAccounts.has(box.value);
    box.disabled = removingPersonalAccounts;
  }
  const count = boxes.filter(box => box.checked).length;
  const expired = personalData.accounts.filter(account => account.connection === 'relogin').length;
  all.checked = boxes.length > 0 && count === boxes.length;
  all.indeterminate = count > 0 && count < boxes.length;
  all.disabled = removingPersonalAccounts;
  panel.querySelector('[data-personal-count]').textContent = `已选 ${count} 个`;
  panel.querySelector('[data-personal="remove-selected"]').disabled = removingPersonalAccounts || !count;
  const batchModulesBtn = panel.querySelector('[data-personal="batch-modules"]');
  if (batchModulesBtn) batchModulesBtn.disabled = removingPersonalAccounts || !count;
  const clearIssuesBtn = panel.querySelector('[data-personal="clear-issues"]');
  if (clearIssuesBtn) clearIssuesBtn.disabled = removingPersonalAccounts || !count;
  const expiredButton = panel.querySelector('[data-personal="remove-expired"]');
  expiredButton.textContent = `删除不可用账号${expired ? `（${expired}）` : ''}`;
  expiredButton.disabled = removingPersonalAccounts || !expired;
}

function renderPersonalAccountsTable() {
  const panel = document.querySelector('#userAccountsPanel');
  if (!panel) return;
  const data = personalData;
  const visible = visiblePersonalAccounts();
  const rows = visible.map(a => {
    const isRed = accountIsRed(a);
    const modules = Array.isArray(a.modules) ? a.modules : [];
    const moduleBadges = modules.length
      ? modules.map(m => `<span class="tag">${esc(MODULE_LABELS[m] || m)}</span>`).join('')
      : '<span class="tag gray">未分板块</span>';
    const issues = accountIssueEntries(a);
    const issueBadges = issues.length
      ? issues.map(item => `<span class="tag danger" title="${esc(`${item.label}：${item.message}`)}">${esc(`${item.label} · ${item.code}`)}</span>`).join('')
      : '<span class="tag">正常</span>';
    const hasSavedIssues = Object.keys(a.issues || {}).length > 0;
    const issueAction = hasSavedIssues
      ? personalButton('clear-issue', '清除标红', a)
      : personalButton('mark-issue', '标红', a);
    return `<tr class="${isRed ? 'is-account-issue' : ''}"><td><div class="rowname"><input type="checkbox" data-personal-select value="${esc(a.id)}" aria-label="选择 ${esc(accountLabel(a))}"><div class="avatar-sm">${esc(Array.from(accountLabel(a))[0] || 'TG')}</div><div><div class="name">${esc(accountLabel(a))}</div><div class="sub">${esc(a.username ? `@${a.username}` : `ID ${a.userId}`)}${a.phone ? ` · ${esc(a.phone)}` : ''}</div></div></div></td><td><span class="tag ${a.connected ? '' : 'orange'}">${connectionLabel(a)}</span></td><td><div class="pa-badge-list">${moduleBadges}${personalButton('modules', '分板块', a)}</div></td><td><div class="pa-badge-list">${issueBadges}${issueAction}</div></td><td>${esc(a.persona.role || a.persona.tone || a.persona.language || (a.persona.guidelines ? '已配置' : '未配置'))}</td><td><div class="actions">${personalButton('profile', '资料', a)}${personalButton('persona', '人格配置', a)}${a.connected ? personalButton('conversations', '查看会话', a, 'primary') + personalButton('groups', '已加入群组', a) + personalButton('discover', '找群 / 加入', a) + (isRed ? personalButton('qr', '重新登录', a) : '') : a.connection === 'relogin' ? personalButton('qr', '重新扫码', a) : personalButton('reconnect', '重连', a)}${personalButton('remove', '移除', a, 'danger')}</div></td></tr>`;
  }).join('');

  const settingsButton = data.credentialSource === 'environment' ? '' : '<button class="btn" type="button" data-personal="credentials">应用设置</button>';
  const codeButton = data.configured ? '<button class="btn" type="button" data-personal="login">验证码登录</button>' : '';
  const counts = {
    all: data.accounts.length,
    dm: data.accounts.filter(a => (a.modules || []).includes('dm')).length,
    invite: data.accounts.filter(a => (a.modules || []).includes('invite')).length,
    broadcast: data.accounts.filter(a => (a.modules || []).includes('broadcast')).length,
    engagement: data.accounts.filter(a => (a.modules || []).includes('engagement')).length,
    unassigned: data.accounts.filter(a => !(a.modules || []).length).length,
  };
  const tabHtml = [
    ['', `全部板块 (${counts.all})`],
    ['dm', `批量私发 (${counts.dm})`],
    ['invite', `批量拉人 (${counts.invite})`],
    ['broadcast', `群发消息 (${counts.broadcast})`],
    ['engagement', `AI 炒群 (${counts.engagement})`],
    ['unassigned', `未分板块 (${counts.unassigned})`],
  ].map(([key, label]) => `<button type="button" class="pa-module-tab ${personalModuleFilter === key ? 'active' : ''}" data-personal-module-tab="${esc(key)}">${esc(label)}</button>`).join('');

  panel.innerHTML = `<div class="panel-title"><h2>个人 Telegram 账号</h2><div class="actions"><button class="btn primary" type="button" data-personal="qr">扫码登录</button>${codeButton}<button class="btn" type="button" data-personal="import-session">导入 Session</button>${settingsButton}</div></div>${!data.configured ? '<div class="notice" role="status">Telegram 登录服务尚未配置。</div>' : ''}${data.accounts.length ? `<div class="pa-filter-bar"><div class="pa-module-tabs">${tabHtml}</div><select class="field bi-compact" data-personal-issue-filter aria-label="异常筛选"><option value="" ${personalIssueFilter === '' ? 'selected' : ''}>全部状态</option><option value="healthy" ${personalIssueFilter === 'healthy' ? 'selected' : ''}>仅正常（不红）</option><option value="issue" ${personalIssueFilter === 'issue' ? 'selected' : ''}>仅异常（标红）</option></select></div><div class="actions personal-account-bulk"><label class="check"><input type="checkbox" data-personal-select-all>全选</label><span class="sub" data-personal-count role="status"></span><button class="btn small healthy-pick" type="button" data-personal="select-healthy" title="勾选当前列表中所有正常（未标红）的账号">选不红账号</button><button class="btn small" type="button" data-personal="batch-modules" disabled>批量分板块</button><button class="btn small" type="button" data-personal="clear-issues" disabled>清除标红</button><button class="btn small" type="button" data-personal="batch-login" title="连接已勾选的离线账号，未勾选则连接全部离线账号">批量登录</button><button class="btn small" type="button" data-personal="batch-offline" title="下线已勾选的在线账号，未勾选则下线全部在线账号">批量下线</button><button class="btn small danger" type="button" data-personal="remove-selected" disabled>批量删除</button><button class="btn small danger" type="button" data-personal="remove-expired" title="移除状态为待重新登录的账号" disabled>删除不可用账号</button></div><div class="tablewrap"><table class="table"><thead><tr><th>账号</th><th>连接状态</th><th>所属板块</th><th>异常标记</th><th>人格</th><th>操作</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="empty">当前筛选条件下没有账号。</td></tr>'}</tbody></table></div>` : '<div class="empty">还没有登录个人 Telegram 账号。</div>'}`;
  updatePersonalSelection();
}

async function loadUserAccountsPanel() {
  const panel = document.querySelector('#userAccountsPanel');
  if (!panel) return;
  const loadId = ++personalLoadId;
  try {
    const data = await api('/api/user-accounts');
    if (!panel.isConnected || loadId !== personalLoadId) return;
    personalData = data;
    const currentIds = new Set(data.accounts.map(account => account.id));
    for (const id of selectedPersonalAccounts) if (!currentIds.has(id)) selectedPersonalAccounts.delete(id);
    renderPersonalAccountsTable();
  } catch (error) {
    if (panel.isConnected && loadId === personalLoadId) panel.innerHTML = `<div class="panel-title"><h2>个人 Telegram 账号</h2></div><div class="notice">${esc(error.message)}</div>`;
  }
}

const feedback = '<div class="sub personal-feedback" role="status"></div>';
const dialogCancel = '<button class="btn" type="button" data-close>关闭</button>';
const sendJson = (url, data = {}, method = 'POST') => api(url, { method, body: JSON.stringify(data) });

async function submitPersonal(form, task) {
  const button = form.querySelector('button[type="submit"]');
  const status = form.querySelector('[role="status"]');
  button.disabled = true;
  status.textContent = '处理中…';
  try { await task(new FormData(form), status); }
  catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
}

function showPersonalRemoval(expiredOnly) {
  if (removingPersonalAccounts) return;
  const accounts = personalData.accounts.filter(account => expiredOnly ? account.connection === 'relogin' : selectedPersonalAccounts.has(account.id));
  if (!accounts.length) return;
  const title = expiredOnly ? '删除不可用账号' : '批量删除账号';
  showModal(`<h3>${title}</h3><form id="personalRemoveAccounts"><p data-removal-description>将从工作台移除以下 ${accounts.length} 个账号及其本地会话和人格配置。</p><ul class="notice-result-list" data-removal-list>${accounts.map(account => `<li><strong>${esc(accountLabel(account))}</strong><small>${esc(account.username ? `@${account.username}` : `ID ${account.userId}`)}</small><span class="tag gray">${connectionLabel(account)}</span></li>`).join('')}</ul>${feedback}<div class="modal-actions">${dialogCancel}<button class="btn danger" type="submit">确认删除 ${accounts.length} 个账号</button></div></form>`, { closeOnBackdrop: false });
  const form = document.querySelector('#personalRemoveAccounts');
  form.onsubmit = event => {
    event.preventDefault();
    if (removingPersonalAccounts || form.querySelector('[type="submit"]').hidden) return;
    void submitPersonal(form, async (_, status) => {
      const close = form.querySelector('[data-close]');
      removingPersonalAccounts = close.disabled = true;
      updatePersonalSelection();
      try {
        const suffix = expiredOnly ? '?only=relogin' : '';
        const results = await Promise.all(accounts.map(async account => {
          try {
            await api(personalUrl(account.id, suffix), { method: 'DELETE' });
            selectedPersonalAccounts.delete(account.id);
            return { account };
          } catch (error) { return { account, error: error.message }; }
        }));
        const failures = results.filter(result => result.error);
        const summary = `已删除 ${results.length - failures.length} 个账号${failures.length ? `，${failures.length} 个未删除` : ''}`;
        if (activeDialog(form)) {
          status.textContent = summary;
          form.querySelector('[data-removal-description]').hidden = true;
          form.querySelector('[type="submit"]').hidden = true;
          form.querySelector('[data-removal-list]').innerHTML = failures.map(({ account, error }) => `<li><strong>${esc(accountLabel(account))}</strong><span>${esc(error)}</span></li>`).join('');
        } else toast(summary);
        await loadUserAccountsPanel();
      } finally {
        removingPersonalAccounts = close.disabled = false;
        updatePersonalSelection();
      }
    });
  };
}

function showPersonalCredentials({ next, submitLabel = '保存 API 凭据' } = {}) {
  const title = 'Telegram 应用设置';
  showModal(`<h3>${title}</h3><p>一次性配置，由所有接入账号共用。<a href="https://my.telegram.org" target="_blank" rel="noopener noreferrer">打开 my.telegram.org</a> · API development tools</p><form id="personalCredentials" autocomplete="off"><div class="formgrid"><div class="formrow"><label for="telegramApiId">API ID</label><input class="field" id="telegramApiId" name="apiId" type="text" inputmode="numeric" pattern="[0-9]{1,10}" maxlength="10" placeholder="例如 12345678" required></div><div class="formrow"><label for="telegramApiHash">API Hash</label><input class="field" id="telegramApiHash" name="apiHash" type="password" autocomplete="new-password" pattern="[0-9a-fA-F]{32}" maxlength="32" placeholder="32 位十六进制字符" required></div></div>${feedback}<div class="modal-actions">${dialogCancel}<button class="btn primary" type="submit">${submitLabel}</button></div></form>`);
  document.querySelector('#personalCredentials').onsubmit = e => {
    e.preventDefault();
    const form = e.currentTarget;
    void submitPersonal(form, async fields => {
      const config = await sendJson('/api/user-accounts/credentials', Object.fromEntries(fields));
      personalData = { ...personalData, ...config };
      form.reset();
      if (activeDialog(form)) {
        if (next) next();
        else closeModal();
      }
      if (!next) toast('应用设置已保存');
      void loadUserAccountsPanel();
    });
  };
}

function showPersonalSessionImport() {
  if (!personalData.configured) {
    showPersonalCredentials({ next: showPersonalSessionImport, submitLabel: '保存并继续导入' });
    return;
  }
  showModal(`<h3>导入 Telegram Session</h3><p>可以选文件夹（支持 Telethon .session 或 Telegram Desktop tdata）、单个 ZIP 或多个 .session 文件。同名的 .session 和 .json 算一个账号，登录使用 .session。一次最多 3,000 个账号。上传文件总计最多 128 MB，单个文件最多 4 MB。提交后可关闭此窗口，稍后重新打开查看进度。</p><form id="personalSessionImport"><div class="formgrid"><div class="formrow"><label for="personalSessionFiles">文件或 ZIP</label><input class="field" id="personalSessionFiles" name="sessionFiles" type="file" accept=".zip,.session,.json" multiple></div><div class="formrow"><label for="personalSessionFolder">文件夹</label><input class="field" id="personalSessionFolder" name="sessionFolder" type="file" webkitdirectory multiple></div></div>${feedback}<div class="personal-results"></div><div class="modal-actions">${dialogCancel}<button class="btn primary" type="submit">导入并登录</button></div></form>`);
  const form = document.querySelector('#personalSessionImport');
  const fileInput = form.elements.sessionFiles;
  const folderInput = form.elements.sessionFolder;
  const clearResults = () => {
    status.textContent = '';
    resultsPanel.replaceChildren();
  };
  fileInput.onchange = () => {
    if (fileInput.files.length) folderInput.value = '';
    clearResults();
  };
  folderInput.onchange = () => {
    if (folderInput.files.length) fileInput.value = '';
    clearResults();
  };
  const endpoint = '/api/user-accounts/import-session';
  const status = form.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  const resultsPanel = form.querySelector('.personal-results');
  async function follow(job) {
    let shown = 0;
    const counts = { imported: 0, duplicate: 0, failed: 0 };
    resultsPanel.replaceChildren();
    while (job && activeDialog(form)) {
      for (const result of job.results) counts[result.state]++;
      resultsPanel.insertAdjacentHTML('beforeend', job.results.map(result => {
        const label = { imported: '已连接', duplicate: '已跳过', failed: '失败' }[result.state];
        const detail = result.account ? accountName(result.account) : result.error || '账号已在工作台连接';
        return `<div class="personal-result"><div><strong>${esc(result.name || '会话文件')}</strong><div class="sub">${esc(detail)}</div></div><span class="tag ${result.state === 'failed' ? 'orange' : result.state === 'duplicate' ? 'gray' : ''}">${label}</span></div>`;
      }).join(''));
      shown += job.results.length;
      status.textContent = `${job.running ? '正在验证' : '验证结束'} ${shown} / ${job.total} · 已连接 ${counts.imported} · 重复 ${counts.duplicate} · 失败 ${counts.failed}${job.error ? ' · ' + job.error : ''}`;
      if (!job.running) {
        await loadUserAccountsPanel();
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (!activeDialog(form)) return;
      const next = await api(endpoint + '?' + new URLSearchParams({id: job.id, after: shown}));
      if (!next.job || next.job.id !== job.id) throw Error('工作台已切换导入任务，可重新打开此窗口查看最新进度');
      job = next.job;
    }
  }
  submit.disabled = true;
  void api(endpoint).then(({job}) => (job?.running ? follow(job) : undefined)).catch(error => { status.textContent = error.message; })
    .finally(() => { submit.disabled = false; });
  form.onsubmit = event => {
    event.preventDefault();
    if (submit.disabled) return;
    clearResults();
    void submitPersonal(form, async () => {
      const fromFolder = folderInput.files.length > 0;
      const files = [...(fromFolder ? folderInput.files : fileInput.files)];
      const zip = fromFolder ? undefined : files.find(file => /\.zip$/i.test(file.name));
      if (zip && files.length !== 1) throw Error('请选择单个 ZIP，或直接选择包含会话的文件夹');
      const isSessionData = name => /\.(?:session)$/i.test(name) || /^(?:key_datas|d877f783d5d3ef8cs)$/i.test(name);
      const entries = files.filter(file => (isSessionData(file.name) || /\.json$/i.test(file.name)) && !file.name.startsWith('._') && !file.webkitRelativePath.split('/').includes('__MACOSX'));
      if (!zip && !entries.length) throw Error('请选择含有 .session 或 tdata 会话的文件夹、ZIP 或会话文件');
      if (!zip && entries.length > 12000) throw Error('所选文件过多');
      const size = zip?.size ?? entries.reduce((total, file) => total + (isSessionData(file.name) ? file.size : 0), 0);
      if (size > 128 * 1024 * 1024) throw Error('上传文件总计不能超过 128 MB');

      status.textContent = '正在上传并读取会话文件…';
      const selection = new FormData();
      for (const file of entries) {
        selection.append('path', file.webkitRelativePath || file.name);
        if (isSessionData(file.name)) selection.append('session', file);
      }
      const options = { method: 'POST', body: zip || selection };
      if (zip) options.headers = { 'Content-Type': 'application/octet-stream' };
      else options.headers = {};
      const { id } = await api(endpoint, options);
      form.reset();
      const { job } = await api(endpoint);
      if (job?.id !== id) throw Error('工作台已切换导入任务，可重新打开此窗口查看最新进度');
      await follow(job);
    });
  };
}

function showPersonalLogin(phone = '') {
  showModal(`<h3>登录个人 Telegram 账号</h3><form id="personalLogin"><div class="formrow"><label for="personalPhone">手机号</label><input class="field" id="personalPhone" name="phone" type="tel" autocomplete="tel" maxlength="24" placeholder="+8613800000000" value="${esc(phone)}" required></div>${feedback}<div class="modal-actions">${dialogCancel}<button class="btn primary" type="submit">发送验证码</button></div></form>`);
  document.querySelector('#personalLogin').onsubmit = e => {
    e.preventDefault();
    const form = e.currentTarget;
    void submitPersonal(form, async (fields, status) => {
      const enteredPhone = fields.get('phone').replace(/[\s()-]/g, '');
      const signal = AbortSignal.timeout(45_000);
      status.textContent = '正在联系本机工作台…';
      try {
        const requestKey = sessionStorage.getItem('tg.phoneLogin.request.' + workspaceStore.userId) || crypto.randomUUID();
        sessionStorage.setItem('tg.phoneLogin.request.' + workspaceStore.userId, requestKey);
        let result = await api('/api/user-accounts/login', {
          method: 'POST', body: JSON.stringify({ phone: enteredPhone, requestKey, background: true }), signal,
        });
        const resumed = result.resumed;
        while (activeDialog(form) && ['connecting', 'requesting'].includes(result.stage)) {
          status.textContent = result.stage === 'connecting' ? '工作台已受理，正在连接 Telegram…' : '正在等待 Telegram 返回验证码投递方式…';
          await new Promise(resolve => setTimeout(resolve, 700));
          if (!activeDialog(form)) return;
          result = await api(`/api/user-accounts/login/${encodeURIComponent(result.loginId)}/status`, { signal });
        }
        if (activeDialog(form)) showPersonalVerify(result.loginId, enteredPhone, result.stage === 'password', result.delivery, result.expiresAt, resumed, result);
      } catch (error) {
        if (signal.aborted) throw new Error('工作台未返回验证码请求结果。请确认工作台仍在运行，并查看 Telegram 是否已经收到验证码。');
        throw error;
      }
    });
  };
}

function showPersonalVerify(loginId, phone, password, delivery, expiresAt, resumed = false, diagnostics = {}) {
  const label = password ? 'Telegram 两步验证密码' : 'Telegram 登录验证码';
  const directions = {
    telegram: '请查看已登录账号中带认证标记的「Telegram」官方会话。',
    sms: 'Telegram 选择了手机短信。', call: 'Telegram 选择了语音电话。',
    email: 'Telegram 选择了登录邮箱。', missedCall: 'Telegram 选择了未接来电。',
    fragment: 'Telegram 选择了 Fragment 验证码。',
  };
  let instruction = password ? '此账号已启用两步验证。' :
    (resumed ? '正在继续上次的验证码请求。' : 'Telegram 已响应本次验证码请求。') +
    (directions[delivery] || 'Telegram 返回了其他验证方式。');
  if (!password && diagnostics.sentType) {
    const types = { App: 'Telegram 应用内通知', Sms: '短信', Call: '语音电话', FlashCall: '闪呼', MissedCall: '未接来电',
      EmailCode: '登录邮箱', SetUpEmailRequired: '需先设置登录邮箱', FirebaseSms: 'Firebase 短信', SmsWord: '短信词语',
      SmsPhrase: '短信短语', FragmentSms: 'Fragment 验证码' };
    const labelFor = type => types[type.replace(/^(?:Sent)?CodeType/, '')] || type;
    instruction += ` 本次渠道：${labelFor(diagnostics.sentType)}（${diagnostics.sentType}）。`;
    instruction += diagnostics.nextType ? ` 后续渠道：${labelFor(diagnostics.nextType)}。` : ' Telegram 未提供后续渠道。';
    if (Number.isInteger(diagnostics.timeout)) instruction += ` Telegram 返回的等待时间为 ${diagnostics.timeout} 秒。`;
  }
  if (Number.isFinite(expiresAt)) instruction += ` 本次验证截至 ${new Date(expiresAt).toLocaleTimeString('zh-CN')}。`;
  showModal(`<h3>${label}</h3><p>${esc(phone)} · ${esc(instruction)}</p><form id="personalVerify"><div class="formrow"><label for="personalSecret">${label}</label><input id="personalSecret" class="field" name="secret" type="${password ? 'password' : 'text'}" ${password ? 'maxlength="512" autocomplete="current-password"' : 'inputmode="numeric" maxlength="8" autocomplete="one-time-code"'} required></div>${feedback}<div class="modal-actions">${password ? '<button class="btn" type="button" id="personalLoginBack">返回手机号</button>' : '<button class="btn" type="button" id="personalCancelCode">结束本次验证</button>'}${dialogCancel}<button class="btn primary" type="submit">${password ? '完成登录' : '验证'}</button></div></form>`);
  if (password) document.querySelector('#personalLoginBack').onclick = () => showPersonalLogin(phone);
  else document.querySelector('#personalCancelCode').onclick = async event => {
    const button = event.currentTarget;
    const form = button.form;
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    button.disabled = submit.disabled = true;
    const status = form.querySelector('[role="status"]');
    status.textContent = '正在取消本次验证码请求…';
    try {
      await sendJson(`/api/user-accounts/login/${encodeURIComponent(loginId)}/cancel`);
      if (activeDialog(form)) showPersonalLogin(phone);
    } catch (error) {
      status.textContent = error.message;
    } finally { button.disabled = submit.disabled = false; }
  };
  document.querySelector('#personalVerify').onsubmit = e => {
    e.preventDefault();
    const form = e.currentTarget;
    void submitPersonal(form, async fields => {
      const key = password ? 'password' : 'code';
      form.elements.secret.value = '';
      const data = await sendJson(`/api/user-accounts/login/${encodeURIComponent(loginId)}/${key}`, { [key]: fields.get('secret') });
      if (data.requiresPassword) {
        if (activeDialog(form)) showPersonalVerify(loginId, phone, true, delivery, expiresAt);
        return;
      }
      if (activeDialog(form)) closeModal();
      toast('个人账号已连接');
      await loadUserAccountsPanel();
    });
  };
}

function showPersonalQr() {
  if (!personalData.configured) {
    showPersonalCredentials({ next: showPersonalQr, submitLabel: '保存并扫码' });
    return;
  }
  const route = '/api/user-accounts/qr';
  showModal(`<h3>Telegram 扫码登录</h3><div id="qrLoginDialog"><p id="qrPath">手机 Telegram → 设置 → 设备 → 连接桌面设备</p><div class="personal-qr-box" id="qrBox"><img id="qrImage" alt="Telegram 登录二维码" width="240" height="240" hidden><span id="qrPlaceholder">正在连接 Telegram…</span></div><div class="sub personal-feedback" id="qrFeedback" role="status"></div><form id="qrPassword" hidden><div class="formrow"><label for="qrSecret">Telegram 两步验证密码</label><input class="field" id="qrSecret" name="password" type="password" autocomplete="current-password" maxlength="512" required></div><div class="modal-actions"><button class="btn primary" type="submit">完成登录</button></div></form><div class="modal-actions"><button class="btn" id="qrRetry" type="button" hidden>重新扫码</button>${dialogCancel}</div></div>`);
  const el = document.querySelector('#qrLoginDialog');
  const select = id => el.querySelector('#'+id);
  const img=select('qrImage'), box=select('qrBox'), placeholder=select('qrPlaceholder'), status=select('qrFeedback'), form=select('qrPassword'), retry=select('qrRetry');
  let id, stopped=false, timer, currentImage='', failures=0;
  const url=()=>`${route}/${encodeURIComponent(id)}`;
  const destroy = path => { void fetch(path,{method:'DELETE',keepalive:true}).catch(()=>{}); };
  function stop() {
    if(stopped)return;
    stopped=true; clearTimeout(timer); observer.disconnect(); window.removeEventListener('pagehide',stop);
    img.removeAttribute('src'); form.elements.password.value='';
    if (id) destroy(url());
  }
  const observer = new MutationObserver(()=>{if(!activeDialog(el))stop();});
  observer.observe(document.querySelector('#modalBackdrop'),{attributes:true,childList:true,subtree:true,attributeFilter:['class']});
  window.addEventListener('pagehide',stop,{once:true});
  function failed(message) {
    img.hidden=true;img.removeAttribute('src');box.hidden=true;select('qrPath').hidden=true;form.hidden=true;retry.hidden=false;
    status.textContent=message;stop();
  }
  function draw(data) {
    if(stopped||!activeDialog(el))return;
    if(data.state==='complete') {
      stop();closeModal();toast('Telegram 个人账号已连接');void loadUserAccountsPanel();return;
    }
    if(data.state==='failed') { failed(data.error||'扫码登录未完成');return; }
    if(data.state==='password') {
      img.hidden=true;img.removeAttribute('src');box.hidden=true;select('qrPath').hidden=true;form.hidden=false;
      status.textContent='扫码已确认，请输入两步验证密码。';form.elements.password.focus();return;
    }
    if(data.state==='saving'||data.state==='verifying') {
      img.hidden=true;img.removeAttribute('src');placeholder.hidden=false;placeholder.textContent='正在完成登录…';status.textContent='';return;
    }
    const visible=typeof data.image==='string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data.image) && data.qrExpiresAt>Date.now();
    if(visible && currentImage!==data.image){img.src=data.image;currentImage=data.image;}
    if(!visible){img.removeAttribute('src');currentImage='';}
    img.hidden=!visible;placeholder.hidden=visible;
    placeholder.textContent=data.state==='starting'?'正在连接 Telegram…':'正在刷新二维码…';
    status.textContent=visible?`二维码剩余 ${Math.ceil((data.qrExpiresAt-Date.now())/1000)} 秒`:'';
  }
  async function poll() {
    if(stopped||!activeDialog(el))return stop();
    try {
      const data=await api(url(),{signal:AbortSignal.timeout(6000)});failures=0; draw(data);
      if(!stopped && data.state!=='password')timer=setTimeout(poll,1000);
    } catch (e) {
      if(stopped)return;
      img.hidden=true;img.removeAttribute('src');currentImage='';placeholder.hidden=false;placeholder.textContent='正在获取登录状态…';
      if(++failures>=3||/过期/.test(e.message))failed(e.name==='TimeoutError'?'工作台未及时返回扫码状态，请重新扫码':e.message);
      else timer=setTimeout(poll,1500);
    }
  }
  retry.onclick=showPersonalQr;
  form.onsubmit=async e=>{
    e.preventDefault(); const button=form.querySelector('button');if(button.disabled||stopped)return;
    const password=form.elements.password.value;form.elements.password.value='';button.disabled=true; status.textContent='正在验证…';
    try { draw(await sendJson(url()+'/password',{password})); }
    catch(e) {
      if(stopped)return;
      try {
        const data=await api(url());draw(data);
        if(data.state==='password')status.textContent=e.message;
        else if(!stopped)timer=setTimeout(poll,1000);
      } catch { if(!stopped)failed(e.message); }
    } finally { button.disabled=false; }
  };
  void api(route,{method:'POST',body:'{}',signal:AbortSignal.timeout(8000)}).then(data=>{
    id=data.loginId;
    if(stopped||!activeDialog(el)){destroy(url());return;}
    draw(data);timer=setTimeout(poll,450);
  }).catch(e=>{if(!stopped)failed(e.name==='TimeoutError'?'工作台未及时启动扫码登录，请重新扫码':e.message);});
}

function showPersonalProfile(a) {
  const fields = [['Telegram 显示名', accountName(a)], ['用户名', a.username && `@${a.username}`], ['用户 ID', a.userId], ['手机号', a.phone], ['简介', a.bio], ['登录时间', accountTime(a.connectedAt)], ['资料更新时间', accountTime(a.profileUpdatedAt)]];
  showModal(`<h3>Telegram 账号资料</h3><dl class="personal-profile">${fields.map(([key, val]) => `<dt>${key}</dt><dd>${esc(val || '未填写')}</dd>`).join('')}</dl><div class="sub" id="profileStatus" role="status"></div><div class="modal-actions">${dialogCancel}${a.connected ? '<button class="btn primary" id="refreshPersonalProfile">刷新资料</button>' : ''}</div>`);
  const button = document.querySelector('#refreshPersonalProfile');
  if (!button) return;
  button.onclick = async () => {
    const status = document.querySelector('#profileStatus');
    button.disabled = true;
    status.textContent = '正在读取 Telegram 资料…';
    try {
      const { account } = await sendJson(personalUrl(a.id, '/profile'));
      if (activeDialog(button)) showPersonalProfile(account);
      await loadUserAccountsPanel();
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  };
}

function showPersonalPersona(a, { aiReady = personalData.aiReady, onSave } = {}) {
  const fields = [['alias', '内部备注名', 60, '例如：产品社区号'], ['role', '角色定位', 120, '例如：产品社区管理员'], ['language', '语言', 40, '例如：简体中文'], ['tone', '语气', 80, '例如：专业、简洁']];
  showModal(`<h3>人格配置 · ${esc(accountLabel(a))}</h3><p>仅保存在工作台，不修改 Telegram 资料，也不自动发消息。</p><form id="personalPersona"><div class="formgrid">${fields.map(([key, label, max, placeholder]) => `<div class="formrow"><label for="persona-${key}">${label}</label><input class="field" id="persona-${key}" name="${key}" maxlength="${max}" placeholder="${placeholder}" value="${esc(a.persona[key])}"></div>`).join('')}<label class="formrow full">使用模型<select class="field" name="modelId" disabled><option>正在加载模型…</option></select></label><div class="formrow full"><label for="persona-guidelines">写作规则</label><textarea class="field" id="persona-guidelines" name="guidelines" maxlength="1200" rows="3" placeholder="例如：先给结论，不使用 emoji。">${esc(a.persona.guidelines)}</textarea></div></div>${feedback}<div class="modal-actions">${dialogCancel}<button class="btn" id="personalDraftButton" type="button" ${aiReady ? '' : 'disabled title="请先配置并启用 AI 模型"'}>试写草稿</button><button class="btn primary" type="submit">保存配置</button></div></form>`);
  const editor = document.querySelector('#personalPersona');
  const selector = editor.elements.modelId;
  void api('/api/ai/library').then(({profiles}) => {
    if (!editor.isConnected) return;
    selector.replaceChildren(...profiles.map(row => new Option(row.name + (row.model ? ' · ' + row.model : '') + (row.enabled ? '' : '（未启用）'), row.id)));
    selector.value = a.persona.modelId || 'default';
    selector.disabled = false;
  }).catch(error => { if (editor.isConnected) editor.querySelector('[role=status]').textContent = error.message; });
  document.querySelector('#personalDraftButton').onclick = () => showPersonalDraft(a);
  document.querySelector('#personalPersona').onsubmit = e => {
    e.preventDefault();
    const form = e.currentTarget;
    void submitPersonal(form, async (fields, status) => {
      const { account } = await sendJson(personalUrl(a.id, '/persona'), Object.fromEntries(fields), 'PATCH');
      if (activeDialog(form)) form.querySelector('#personalDraftButton').onclick = () => showPersonalDraft(account);
      status.textContent = '配置已保存。试写时将使用已保存的设置。';
      if (onSave) onSave(account);
      else await loadUserAccountsPanel();
    });
  };
}

function showPersonalDraft(a) {
  showModal(`<h3>试写草稿 · ${esc(accountLabel(a))}</h3><p>已保存的写作风格和下方要求会发给配置的 AI 模型。请勿填写敏感资料。</p><form id="personalDraft"><div class="formrow"><label for="personalPrompt">草稿要求</label><textarea class="field" id="personalPrompt" name="prompt" maxlength="4000" required rows="3" placeholder="例如：为产品交流群写一段周末维护公告。"></textarea></div><div class="formrow" id="personalDraftOutput" hidden><label for="personalDraftText">草稿</label><textarea class="field" id="personalDraftText" readonly rows="6"></textarea></div>${feedback}<div class="modal-actions">${dialogCancel}<button class="btn primary" type="submit">生成草稿</button></div></form>`);
  document.querySelector('#personalDraft').onsubmit = e => {
    e.preventDefault();
    const form = e.currentTarget;
    void submitPersonal(form, async (fields, status) => {
      const { text } = await sendJson(personalUrl(a.id, '/draft'), { prompt: fields.get('prompt') });
      if (!activeDialog(form)) return;
      form.querySelector('#personalDraftText').value = text;
      form.querySelector('#personalDraftOutput').hidden = false;
      status.textContent = '草稿已生成，未发送。';
    });
  };
}

function showPersonalSearch(a) {
  const groupStatus = { joined: '已加入', requested: '已提交申请' };
  showModal(`<h3>公开群组 · ${esc(accountLabel(a))}</h3><p>按 Telegram 搜索结果展示；有成员数时按人数排序，不是全站热度榜。</p><form id="personalSearch"><div class="formrow"><label for="personalSearchQuery">关键词或公开群链接</label><input class="field" id="personalSearchQuery" name="q" type="search" maxlength="100" minlength="2" required placeholder="例如：开源、Python、https://t.me/群用户名"></div>${feedback}<div class="modal-actions">${dialogCancel}<button class="btn primary" type="submit">搜索</button></div><div id="personalSearchResults" class="personal-results"></div></form>`);
  const form = document.querySelector('#personalSearch');
  const results = form.querySelector('#personalSearchResults');
  const requested = new Set();
  form.onsubmit = e => {
    e.preventDefault();
    const searchButton = form.querySelector('button[type="submit"]');
    if (searchButton.disabled) return;
    void submitPersonal(form, async (fields, status) => {
      results.replaceChildren();
      const { groups } = await api(`${personalUrl(a.id, '/groups/search')}?${new URLSearchParams({ q: fields.get('q') })}`);
      if (!activeDialog(form)) return;
      status.textContent = groups.length ? `找到 ${groups.length} 个公开群组` : '没有找到公开群组，请更换关键词或输入公开群链接。';
      results.innerHTML = groups.map((g, i) => `<div class="personal-result"><div><div class="name">${esc(g.title)}</div><div class="sub"><a href="https://t.me/${esc(g.username)}" target="_blank" rel="noopener noreferrer">@${esc(g.username)}</a>${g.participantsCount == null ? '' : ` · ${esc(g.participantsCount.toLocaleString('zh-CN'))} 人`}</div></div><button class="btn small" type="button" data-group-index="${i}" ${groupStatus[g.status] || requested.has(g.id) ? 'disabled' : ''}>${groupStatus[g.status] || (requested.has(g.id) ? '已提交申请' : g.requiresApproval ? '申请加入' : '加入')}</button></div>`).join('');
      results.querySelectorAll('[data-group-index]').forEach(button => {
        button.onclick = async () => {
          const group = groups[Number(button.dataset.groupIndex)];
          const confirmLabel = group.requiresApproval ? '申请加入' : '加入';
          if (!confirm(`用「${accountLabel(a)}」${confirmLabel}「${group.title}」(@${group.username})？`)) return;
          searchButton.disabled = true;
          const buttons = [...results.querySelectorAll('button:not(:disabled)')];
          buttons.forEach(item => { item.disabled = true; });
          status.textContent = '正在提交 Telegram 请求…';
          try {
            const data = await sendJson(personalUrl(a.id, '/groups/join'), { username: group.username, groupId: group.id, confirmed: true });
            group.status = data.group.status;
            if (group.status === 'requested') requested.add(group.id);
            button.textContent = groupStatus[group.status];
            status.textContent = `「${group.title}」：${groupStatus[group.status]}`;
          } catch (error) { status.textContent = error.message; }
          finally {
            searchButton.disabled = false;
            buttons.forEach(item => { if (item !== button || !groupStatus[group.status]) item.disabled = false; });
          }
        };
      });
    });
  };
}

function showPersonalModulesModal(targetAccounts) {
  const isBatch = targetAccounts.length > 1;
  const currentSet = isBatch
    ? new Set()
    : new Set(Array.isArray(targetAccounts[0]?.modules) ? targetAccounts[0].modules : []);
  const title = isBatch ? `批量分板块（已选 ${targetAccounts.length} 个账号）` : `设置所属板块 · ${accountLabel(targetAccounts[0])}`;
  const checks = Object.entries(MODULE_LABELS).map(([key, label]) => `
    <label class="pa-module-check-card">
      <input type="checkbox" name="modules" value="${esc(key)}" ${currentSet.has(key) ? 'checked' : ''}>
      <span>${esc(label)}</span>
    </label>`).join('');
  const modeField = isBatch
    ? `<div class="formrow"><label for="personalModuleMode">应用方式</label><select class="field" id="personalModuleMode" name="mode"><option value="set">覆盖为所选板块</option><option value="add">追加到现有板块</option><option value="remove">从现有板块移除</option></select></div>`
    : '';
  showModal(`<h3>${esc(title)}</h3><form id="personalModulesForm"><p class="sub">可将不同账号分配到不同业务板块（不勾选则表示未分板块/通用）。</p><div class="pa-module-check-grid">${checks}</div>${modeField}${feedback}<div class="modal-actions">${dialogCancel}<button class="btn primary" type="submit">保存板块设置</button></div></form>`);
  const form = document.querySelector('#personalModulesForm');
  form.onsubmit = event => {
    event.preventDefault();
    void submitPersonal(form, async fields => {
      const modules = fields.getAll('modules').map(String);
      if (isBatch) {
        const mode = String(fields.get('mode') || 'set');
        await sendJson('/api/user-accounts/batch-modules', {
          accountIds: targetAccounts.map(a => a.id),
          modules,
          mode,
        });
      } else {
        await sendJson(personalUrl(targetAccounts[0].id, '/modules'), { modules }, 'PATCH');
      }
      closeModal();
      toast('板块设置已保存');
      await loadUserAccountsPanel();
    });
  };
}

document.addEventListener('change', event => {
  const box = event.target;
  if (!box.closest('#userAccountsPanel') || removingPersonalAccounts) return;
  if (box.matches('[data-personal-issue-filter]')) {
    personalIssueFilter = box.value;
    renderPersonalAccountsTable();
    return;
  }
  if (box.matches('[data-personal-select-all]')) {
    const visible = visiblePersonalAccounts();
    if (box.checked) for (const account of visible) selectedPersonalAccounts.add(account.id);
    else for (const account of visible) selectedPersonalAccounts.delete(account.id);
  } else if (box.matches('[data-personal-select]')) {
    if (box.checked) selectedPersonalAccounts.add(box.value);
    else selectedPersonalAccounts.delete(box.value);
  } else return;
  updatePersonalSelection();
});

document.addEventListener('click', async e => {
  const tab = e.target.closest('[data-personal-module-tab]');
  if (tab) {
    personalModuleFilter = tab.dataset.personalModuleTab || '';
    renderPersonalAccountsTable();
    return;
  }
  const button = e.target.closest('[data-personal]');
  if (!button) return;
  const action = button.dataset.personal;
  if (action === 'credentials') return showPersonalCredentials();
  if (action === 'login') return showPersonalLogin();
  if (action === 'qr') return showPersonalQr();
  if (action === 'import-session') return showPersonalSessionImport();
  if (action === 'select-healthy') {
    selectedPersonalAccounts.clear();
    for (const account of visiblePersonalAccounts()) {
      if (!accountIsRed(account)) selectedPersonalAccounts.add(account.id);
    }
    updatePersonalSelection();
    toast(`已选中 ${selectedPersonalAccounts.size} 个正常（不红）账号`);
    return;
  }
  if (action === 'batch-modules') {
    const targets = personalData.accounts.filter(a => selectedPersonalAccounts.has(a.id));
    if (targets.length) showPersonalModulesModal(targets);
    return;
  }
  if (action === 'clear-issues') {
    const accountIds = [...selectedPersonalAccounts];
    if (!accountIds.length) return;
    button.disabled = true;
    try {
      await sendJson('/api/user-accounts/clear-issues', { accountIds });
      toast('已清除所选账号的异常标红');
      await loadUserAccountsPanel();
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'batch-login' || action === 'batch-offline') {
    const isLogin = action === 'batch-login';
    const accountIds = [...selectedPersonalAccounts];
    button.disabled = true;
    toast(isLogin ? '正在批量登录离线账号…' : '正在批量下线在线账号…');
    try {
      const result = await sendJson(isLogin ? '/api/user-accounts/batch-login' : '/api/user-accounts/batch-offline', { accountIds });
      if (isLogin) {
        const firstErr = result.results?.find(r => !r.ok)?.error;
        toast(`批量登录完成：成功 ${result.connected}，失败 ${result.failed}${firstErr ? `（${firstErr}）` : ''}`);
      } else {
        toast(`批量下线完成：已下线 ${result.disconnected}，跳过 ${result.skipped}`);
      }
      await loadUserAccountsPanel();
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'remove-selected' || action === 'remove-expired') return showPersonalRemoval(action === 'remove-expired');
  const a = personalData.accounts.find(account => account.id === button.dataset.accountId);
  if (!a) return;
  if (action === 'modules') return showPersonalModulesModal([a]);
  if (action === 'clear-issue' || action === 'mark-issue') {
    button.disabled = true;
    try {
      await sendJson(
        personalUrl(a.id, '/issues'),
        action === 'clear-issue'
          ? { action: 'clear' }
          : { action: 'mark', module: personalModuleFilter && personalModuleFilter !== 'unassigned' ? personalModuleFilter : 'global', code: 'MANUAL_FLAG', message: '手动标记异常' },
        'PATCH'
      );
      toast(action === 'clear-issue' ? '已清除异常标红' : '已标红该账号');
      await loadUserAccountsPanel();
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (action === 'profile') showPersonalProfile(a);
  if (action === 'persona') showPersonalPersona(a);
  if (action === 'discover') showPersonalSearch(a);
  if (action === 'conversations' || action === 'groups') PersonalChats.open(a.id, action === 'groups' ? 'joined' : '');
  if (action === 'reconnect') {
    button.disabled = true;
    try {
      await api(personalUrl(a.id, '/reconnect'), { method: 'POST', body: '{}' });
      toast('Telegram 已连接');
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; await loadUserAccountsPanel(); }
  }
  if (action === 'remove') {
    if (!confirm(`从工作台移除「${accountLabel(a)}」？本地会话和人格配置将被删除。要撤销 Telegram 设备授权，请前往 Telegram 的“设备”设置。`)) return;
    button.disabled = true;
    try {
      await api(personalUrl(a.id), { method: 'DELETE' });
      toast('个人账号已移除');
      await loadUserAccountsPanel();
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  }
});
