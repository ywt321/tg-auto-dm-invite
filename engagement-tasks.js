const EngagementTasks = (() => {
  const base = '/api/user-accounts/engagement-tasks';
  const icon = name => `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="/lucide-sprite.svg#${name}"></use></svg>`;
  const statuses = { paused: '已暂停', waiting: '等候生成', generating: '正在生成', review: '待审核', sending: '发送中', 'no-model': '模型未启用', 'no-account': '账号不可用', outside: '不在运行时段', limit: '已达日上限', active: '群内活跃，暂缓' };
  const button = (action, name, glyph, style = '') => `<button type="button" class="btn ${style}" data-act="${action}">${icon(glyph)}${name}</button>`;
  const modalHeader = name => `<header class="eng-task-modal-head"><h3 id="eng-task-modal-title">${esc(name)}</h3><button type="button" class="btn eng-task-close" data-close aria-label="关闭" title="关闭">${icon('x')}</button></header>`;
  const windowLabel = task => task.start ? `${task.start} 至 ${task.end}${task.start > task.end ? '（次日）' : ''}` : '全天';
  function deliveryNote(task) {
    const delivery = task.lastDelivery;
    const match = /^-100(\d+)$/.exec(delivery?.id || '');
    if (delivery?.status === 'unknown') return '<p class="sub community-error">上次发送待核对</p>';
    if (delivery?.status !== 'sent' || !Number.isInteger(delivery.messageId) || delivery.messageId < 1) return '';
    return match ? `<p class="sub"><a href="https://t.me/c/${match[1]}/${delivery.messageId}" target="_blank" rel="noopener noreferrer">在 Telegram 查看上次发送</a></p>`
      : `<p class="sub">上次发送消息 ID ${delivery.messageId}</p>`;
  }

  function mount(root, automatic = false) {
    let tasks = [], accounts = [], tones = [], aiReady = false, loading = false;
    root.classList.add('eng-task-page');
    root.innerHTML = `<div class="eng-task-toolbar"><div class="eng-task-heading">${icon('messages-square')}<h2>${automatic ? '自动互动任务' : 'AI 活跃群任务'}</h2><span class="sub" data-task-count></span></div><div class="actions">${button('quick', '快速草稿', 'file-pen-line')}${button('refresh', '刷新', 'refresh-cw')}${button('new', '新建任务', 'plus', 'primary')}</div></div>
      <div data-task-panel><p class="sub" data-task-status role="status"></p><div class="eng-task-grid" data-task-list></div></div><div class="panel community-panel" data-task-quick hidden></div>`;
    const list = root.querySelector('[data-task-list]'), count = root.querySelector('[data-task-count]'), status = root.querySelector('[data-task-status]');
    const toolbar = root.querySelector('.eng-task-toolbar'), quick = root.querySelector('[data-task-quick]'), panel = root.querySelector('[data-task-panel]');
    const label = id => { const account = accounts.find(item => item.id === id); return account ? accountLabel(account) : '已移除账号'; };
    const hasAccount = id => accounts.some(account => account.id === id && account.connected);
    const action = (id, name, extra) => sendJson(`${base}/${id}`, { action: name, ...extra });
    const isOpen = element => root.isConnected && activeDialog(element);

    function draw() {
      count.textContent = `${tasks.length} 个任务`;
      list.innerHTML = tasks.length ? tasks.map(task => {
        const busy = ['generating', 'sending'].includes(task.status);
        const state = task.draft?.unknown ? '发送待核对' : task.draft ? '待审核' : statuses[task.status] || '未知';
        return `<article class="eng-task-card panel" data-task-id="${esc(task.id)}">
          <div class="eng-task-card-head"><h3>${esc(task.name)}</h3><div>${task.reviewOnly ? '<span class="tag gray">发送前审核</span>' : ''}<span class="tag ${task.draft || task.lastError ? 'orange' : task.enabled ? 'blue' : 'gray'}">${esc(state)}</span></div></div>
          <dl class="eng-task-meta"><dt>目标群</dt><dd>${esc(task.title)}</dd><dt>执行账号</dt><dd title="${esc(task.accountIds.map(label).join('、'))}">${task.accountIds.length} 个 · ${esc(task.accountIds.map(label).join('、'))}</dd><dt>运行时段</dt><dd>${esc(windowLabel(task))} · 北京时间</dd><dt>近 15 分钟</dt><dd>${task.activity === null ? '无群活动观测' : `观测到 ${task.activity} 条消息${automatic ? ' · ' + task.speakers + ' 人发言' : ''}`}</dd>${automatic ? '<dt>AI 主动活跃度</dt><dd>' + task.initiative + '%</dd>' : ''}</dl>
          <div class="eng-task-usage"><div><span>今日生成 ${task.todayGenerated} / ${task.limit} 次</span><span>已发 ${task.todaySent} 条</span></div><progress value="${task.todayGenerated}" max="${task.limit}" aria-label="今日生成用量"></progress></div>
          ${deliveryNote(task)}${task.lastError ? `<p class="sub community-error">${esc(task.lastError)}</p>` : ''}
          <div class="actions eng-task-card-actions">${button(task.enabled ? 'pause' : 'resume', task.enabled ? '暂停' : task.reviewOnly ? '启用草稿生成' : '启用', task.enabled ? 'pause' : 'play', `small ${task.enabled ? '' : 'primary'}`)}${button('detail', task.draft ? '审核草稿' : '详情', 'list', 'small')}${busy || task.draft ? '' : button('edit', '编辑', 'pencil', 'small')}${busy ? '' : button('delete', '删除', 'trash-2', 'small danger')}</div>
        </article>`;
      }).join('') : `<div class="eng-task-empty">${icon('messages-square')}<strong>${automatic ? '暂无 AI 炒群任务' : '暂无活跃群任务'}</strong>${button('new', '新建任务', 'plus', 'small primary')}</div>`;
      toolbar.querySelector('[data-act="new"]').disabled = !accounts.some(a => a.connected);
    }

    async function load(quiet = false) {
      if (loading || !root.isConnected) return;
      loading = true;
      if (!quiet) status.textContent = '正在加载…';
      try {
        const [data, personal] = await Promise.all([api(base), api('/api/user-accounts')]);
        if (!root.isConnected) return;
        ({ tasks, tones, aiReady } = data);
        tasks = tasks.filter(task => Boolean(task.automatic) === automatic);
        accounts = personal.accounts;
        status.innerHTML = !accounts.some(a => a.connected) ? '没有已连接的账号。 <button type="button" class="btn small" data-go="accounts">管理账号</button>'
          : !aiReady ? 'AI 模型未启用。 <button type="button" class="btn small" data-go="models">配置 AI 模型</button>' : '';
        draw();
      } catch (error) { if (root.isConnected) status.textContent = error.message; }
      finally { loading = false; }
    }

    function edit(task) {
      if (!accounts.some(a => a.connected)) return;
      const checked = new Set(task?.accountIds || []);
      const presets = new Map(Object.entries((automatic ? task?.expertise : task?.tones) || {}));
      const allowBatch = automatic && !task;
      showModal(`<form id="eng-task-editor" class="eng-task-modal" role="dialog" aria-modal="true" aria-labelledby="eng-task-modal-title">${modalHeader(task ? '编辑' + (automatic ? ' AI 炒群任务' : ' AI 活跃群任务') : '新建' + (automatic ? ' AI 炒群任务' : ' AI 活跃群任务'))}
        <label class="community-field"><strong>任务名称</strong><input class="field" name="name" required maxlength="80" value="${esc(task?.name || '')}" placeholder="例如：数码交流群话题"></label>
        <fieldset><legend>${automatic ? '候选执行账号' : '执行账号'}</legend>${automatic ? '<div class="actions eng-task-selection"><button class="btn small" type="button" data-select-accounts>一键全选账号</button></div>' : ''}<div class="eng-task-account-list">${accounts.map(a => `<div class="eng-task-account"><label><input type="checkbox" name="accounts" value="${esc(a.id)}" ${checked.has(a.id) ? 'checked' : ''} ${!a.connected && !checked.has(a.id) ? 'disabled' : ''}><span>${esc(accountLabel(a))}${a.connected ? '' : '（未连接）'}</span></label>${automatic ? '' : button(`persona:${esc(a.id)}`, '人格', 'user-round', 'small')}</div>`).join('')}</div><div class="eng-task-tones" data-tones></div></fieldset>
        <label class="community-field" data-single-group><strong>目标群</strong><select class="field" name="group" aria-label="目标群" required disabled></select></label><div class="eng-task-group-state"><span class="sub" role="status" data-group-status></span><div class="actions eng-task-selection">${allowBatch ? '<button class="btn small" type="button" data-select-groups disabled>一键全选目标群</button><button class="btn small" type="button" data-single-mode hidden>返回单群选择</button>' : ''}${button('sync', '同步群组', 'refresh-cw', 'small')}</div></div>${automatic ? '<p class="sub" role="status" data-group-accounts hidden></p>' : ''}
        ${allowBatch ? '<fieldset data-batch-groups hidden><legend>目标群</legend><div class="eng-task-account-list" data-group-list></div><p class="sub" role="status" data-batch-summary></p></fieldset>' : ''}
        <label class="community-field"><strong>群主题与要求</strong><textarea class="field" name="brief" rows="4" maxlength="4000" required placeholder="填写群聊主题、语气和不应涉及的内容，不粘贴聊天原文">${esc(task?.brief || '')}</textarea></label><span class="sub eng-task-length" data-length></span>
        <fieldset><legend>运行时段 <small class="sub">北京时间</small></legend><div class="eng-task-segments"><label><input type="radio" name="schedule" value="all" ${task?.start ? '' : 'checked'}><span>全天运行</span></label><label><input type="radio" name="schedule" value="range" ${task?.start ? 'checked' : ''}><span>指定时段</span></label></div><div class="eng-task-advanced-fields" data-time-fields><label class="community-field">开始时间<input class="field" type="time" name="start" value="${esc(task?.start || '09:00')}"></label><label class="community-field">结束时间<input class="field" type="time" name="end" value="${esc(task?.end || '22:00')}"></label></div></fieldset>
        <details class="eng-task-advanced"><summary>高级设置</summary><div class="eng-task-advanced-fields"><label class="community-field">生成间隔（分钟）<input class="field" type="number" name="interval" min="${automatic ? 1 : 15}" max="1440" value="${task?.interval ?? 60}" required></label><label class="community-field">每日生成上限<input class="field" type="number" name="limit" min="1" max="${automatic ? 600 : 12}" value="${task?.limit ?? 3}" required></label><label class="community-field">活跃暂停阈值（0 不限）<input class="field" type="number" name="quiet" min="0" max="100" value="${task?.quiet ?? (automatic ? 8 : 0)}" required></label></div></details>
        ${automatic ? '<p class="sub" data-task-mode></p>' : ''}<p class="community-error" data-form-error role="alert"></p><div class="modal-actions"><button class="btn" type="button" data-close>取消</button><button class="btn primary" type="submit">${icon('save')}保存任务</button></div></form>`, { closeOnBackdrop: false });
      const form = document.querySelector('#eng-task-editor'), fields = form.elements, error = form.querySelector('[data-form-error]');
      const groupStatus = form.querySelector('[data-group-status]'), sync = form.querySelector('[data-act="sync"]'), save = form.querySelector('[type="submit"]'), toneList = form.querySelector('[data-tones]');
      const groupAccounts = form.querySelector('[data-group-accounts]');
      const selectAccounts = form.querySelector('[data-select-accounts]');
      const singleGroup = form.querySelector('[data-single-group]');
      const selectGroups = form.querySelector('[data-select-groups]'), singleMode = form.querySelector('[data-single-mode]');
      const batchGroups = form.querySelector('[data-batch-groups]'), groupList = form.querySelector('[data-group-list]'), batchSummary = form.querySelector('[data-batch-summary]');
      const modeHint = form.querySelector('[data-task-mode]');
      const accountBoxes = [...form.querySelectorAll('[name="accounts"]')];
      const connectedBoxes = accountBoxes.filter(box => hasAccount(box.value));
      const allAccountsSelected = () => connectedBoxes.every(box => box.checked);
      const accountIds = () => accountBoxes.filter(box => box.checked).map(box => box.value);
      const batchIds = new Set();
      let request = 0, desired = task?.groupId || '', availableGroups = [], submitting = false, batch = false;
      let lastBatchSave;
      const selectedGroup = () => availableGroups.find(group => group.id === fields.group.value);
      const selectedBatch = () => availableGroups.filter(group => batchIds.has(group.id));
      const updateToneFields = (ids = accountIds()) => { toneList.innerHTML = ids.map(id => automatic
        ? `<label class="community-field"><span>${esc(label(id))} · 专业方向</span><input class="field" maxlength="120" data-expertise="${esc(id)}" placeholder="例如 礼品卡兑换和渠道价格" value="${esc(presets.get(id) ?? accounts.find(account => account.id === id)?.persona?.role ?? '')}"></label>`
        : `<label class="community-field"><span>${esc(label(id))} · 风格</span><select class="field" data-tone="${esc(id)}">${tones.map(tone => `<option ${tone === presets.get(id) ? 'selected' : ''}>${esc(tone)}</option>`).join('')}</select></label>`).join(''); };
      const updateGroupSelection = () => {
        const group = selectedGroup();
        const chosen = selectedBatch();
        const tooMany = automatic && !task?.reviewOnly && (group?.accountIds.length || 0) > 10;
        save.disabled = batch ? !chosen.length : !group || tooMany;
        if (!automatic) return;
        modeHint.textContent = batch || task?.reviewOnly
          ? '生成时会把目标群最近的文字片段交给已配置的 AI 模型。草稿发送前需逐条确认。'
          : '生成时会把目标群最近的文字片段交给已配置的 AI 模型。任务启用后可按设定自动发言。';
        groupAccounts.hidden = batch || !group;
        groupAccounts.textContent = group ? `此群执行账号：${group.accountIds.map(label).join('、')}${tooMany ? '（单群自动任务最多可用 10 个账号）' : ''}` : '';
        if (allowBatch) {
          singleGroup.hidden = batch;
          fields.group.required = !batch;
          fields.group.disabled = batch || !availableGroups.length;
          batchGroups.hidden = singleMode.hidden = !batch;
          selectGroups.disabled = !availableGroups.length;
          selectGroups.textContent = batch && chosen.length === availableGroups.length && chosen.length ? '取消全选目标群' : '一键全选目标群';
          batchSummary.textContent = `已选 ${chosen.length} 个群，按群保存审核任务`;
          save.innerHTML = `${icon('save')}${batch ? `保存 ${chosen.length} 个审核任务` : '保存任务'}`;
        }
        updateToneFields(batch ? [...new Set(chosen.flatMap(item => item.accountIds))] : group?.accountIds);
      };
      function drawBatchGroups() {
        if (!allowBatch) return;
        groupList.innerHTML = availableGroups.map(group => `<div class="eng-task-account"><label><input type="checkbox" name="batchGroup" value="${esc(group.id)}" ${batchIds.has(group.id) ? 'checked' : ''}><span>${esc(group.title)}</span></label><span class="sub">${group.accountIds.length} 个账号</span></div>`).join('');
      }
      if (selectAccounts) selectAccounts.onclick = () => {
        const select = !allAccountsSelected();
        const available = new Set(connectedBoxes);
        for (const box of accountBoxes) box.checked = select && available.has(box);
        void groups();
      };
      if (allowBatch) {
        selectGroups.onclick = () => {
          const select = !batch || selectedBatch().length !== availableGroups.length;
          batch = true;
          batchIds.clear();
          if (select) for (const group of availableGroups) batchIds.add(group.id);
          drawBatchGroups();
          updateGroupSelection();
        };
        singleMode.onclick = () => { batch = false; updateGroupSelection(); };
      }
      toneList.oninput = event => {
        if (event.target.dataset.expertise) presets.set(event.target.dataset.expertise, event.target.value);
      };
      async function groups(refresh = false) {
        const ids = accountIds(), token = ++request;
        availableGroups = [];
        if (selectAccounts) selectAccounts.textContent = allAccountsSelected() ? '取消全选账号' : '一键全选账号';
        drawBatchGroups();
        fields.group.replaceChildren(new Option(ids.length ? '正在同步群组…' : '请先选择执行账号', ''));
        fields.group.disabled = save.disabled = true;
        sync.disabled = !ids.length;
        groupStatus.textContent = '';
        if (automatic) updateGroupSelection();
        else updateToneFields();
        if (!ids.length) return;
        if (!automatic && ids.length > 10) { groupStatus.textContent = '最多选择 10 个账号'; return; }
        try {
          const data = await sendJson('/api/user-accounts/engagement-task-groups', { accountIds: ids, refresh, includeAll: automatic });
          if (!isOpen(form) || token !== request) return;
          availableGroups = data.groups;
          const groupIds = new Set(availableGroups.map(group => group.id));
          for (const id of batchIds) if (!groupIds.has(id)) batchIds.delete(id);
          const groupType = automatic ? '群组' : '共同群组';
          fields.group.replaceChildren(new Option(availableGroups.length ? `请选择${groupType}` : `没有${groupType}`, ''), ...availableGroups.map(row => new Option(automatic ? `${row.title}（${row.accountIds.length} 个账号）` : row.title, row.id)));
          if (availableGroups.some(row => row.id === desired)) fields.group.value = desired;
          else if (availableGroups.length === 1 && !desired) fields.group.value = availableGroups[0].id;
          fields.group.disabled = !availableGroups.length;
          groupStatus.textContent = `已匹配 ${availableGroups.length} 个${groupType}${data.truncated ? ' · 仅显示已同步范围' : ''}`;
          drawBatchGroups();
          updateGroupSelection();
        } catch (failure) { if (isOpen(form) && token === request) groupStatus.textContent = failure.message; }
      }
      fields.group.onchange = () => { desired = fields.group.value; updateGroupSelection(); };
      const timeFields = () => { const range = fields.schedule.value === 'range'; form.querySelector('[data-time-fields]').hidden = !range; fields.start.required = fields.end.required = range; };
      const length = () => { form.querySelector('[data-length]').textContent = `${fields.brief.value.length} / 4000`; };
      fields.brief.oninput = length;
      form.onchange = event => {
        if (event.target.name === 'accounts') void groups();
        if (event.target.name === 'batchGroup') {
          if (event.target.checked) batchIds.add(event.target.value);
          else batchIds.delete(event.target.value);
          updateGroupSelection();
        }
        if (event.target.name === 'schedule') timeFields();
        if (event.target.dataset.tone) presets.set(event.target.dataset.tone, event.target.value);
      };
      sync.onclick = () => void groups(true);
      form.onclick = event => {
        const id = event.target.closest('[data-act^="persona:"]')?.dataset.act.slice(8);
        if (id && window.confirm('打开账号人格设置会关闭当前任务表单，未保存的修改将丢失。继续吗？')) showPersonalPersona(accounts.find(a => a.id === id), { aiReady, onSave: () => void load() });
      };
      form.onsubmit = async event => {
        event.preventDefault();
        const group = selectedGroup(), range = fields.schedule.value === 'range';
        if (submitting || save.disabled) return;
        const ids = automatic && !batch ? group.accountIds : accountIds();
        const input = { automatic, name: fields.name.value, accountIds: ids, groupId: group?.id, brief: fields.brief.value, start: range ? fields.start.value : '', end: range ? fields.end.value : '', interval: +fields.interval.value, limit: +fields.limit.value, quiet: +fields.quiet.value,
          [automatic ? 'expertise' : 'tones']: Object.fromEntries(ids.filter(id => presets.has(id)).map(id => [id, presets.get(id)])) };
        if (batch) {
          input.groupIds = selectedBatch().map(item => item.id);
          const details = JSON.stringify(input);
          if (lastBatchSave?.details !== details) lastBatchSave = { details, id: crypto.randomUUID() };
          input.requestId = lastBatchSave.id;
        }
        const controls = [...form.querySelectorAll('input,button:not([data-close]),select,textarea')].filter(node => !node.disabled);
        submitting = true;
        controls.forEach(node => { node.disabled = true; });
        error.textContent = '';
        try {
          await sendJson(batch ? `${base}/batch` : task ? `${base}/${task.id}` : base, input, task ? 'PATCH' : 'POST');
          if (isOpen(form)) closeModal();
          await load();
        } catch (failure) { if (isOpen(form)) error.textContent = failure.message; }
        finally { submitting = false; controls.forEach(node => { node.disabled = false; }); }
      };
      timeFields(); length(); void groups();
    }

    function detail(task, edited = task.draft?.text || '') {
      const draft = task.draft;
      showModal(`<div class="eng-task-modal" id="eng-task-detail" role="dialog" aria-modal="true" aria-labelledby="eng-task-modal-title">${modalHeader(task.name)}
        <dl class="personal-profile"><dt>目标群</dt><dd>${esc(task.title)}</dd><dt>运行时段</dt><dd>${esc(windowLabel(task))} · 北京时间</dd><dt>群主题</dt><dd>${esc(task.brief)}</dd>${draft ? `<dt>草稿执行账号</dt><dd>${esc(label(draft.accountId))}</dd>` : ''}</dl>
        ${task.lastAnalysis ? `<div class="engagement-analysis"><strong>话题分析</strong><p>${esc(task.lastAnalysis)}</p></div>` : ''}${deliveryNote(task)}
        ${draft ? `<label class="community-field">互动草稿<textarea class="field" rows="5" maxlength="3500" ${draft.unknown ? 'readonly' : ''}>${esc(edited)}</textarea></label>${draft.unknown ? '<div class="notice">发送结果待核对，请先查看 Telegram；此草稿不会重复发送。</div>' : ''}` : ''}
        ${draft?.replyTo ? '<p class="sub">发送方式：回复群内原消息</p>' : ''}
        <p class="sub" role="status" data-detail-status>${esc(task.lastError || '')}</p><div class="modal-actions">${draft ? button('discard', '丢弃草稿', 'trash-2', 'danger') : button('generate', '立即生成', 'sparkles', 'primary')}${automatic && draft && !draft.unknown ? button('regenerate', '按上下文重写', 'sparkles') : ''}${draft && !draft.unknown ? button('preview', '预览发送', 'eye', 'primary') : ''}<button class="btn" data-close type="button">关闭</button></div></div>`, { closeOnBackdrop: false });
      const modal = document.querySelector('#eng-task-detail'), message = modal.querySelector('[data-detail-status]'), generate = modal.querySelector('[data-act="generate"],[data-act="regenerate"]'), preview = modal.querySelector('[data-act="preview"]');
      if (generate) generate.disabled = !aiReady || task.todayGenerated >= task.limit || ['generating', 'sending'].includes(task.status) || !task.accountIds.some(hasAccount);
      if (preview && !hasAccount(draft.accountId)) preview.disabled = true;
      modal.onclick = async event => {
        const btn = event.target.closest('[data-act]');
        if (!btn || btn.disabled) return;
        const name = btn.dataset.act;
        if (name === 'preview') { const text = modal.querySelector('textarea').value.trim(); if (text) confirmSend(task, text); else message.textContent = '草稿不能为空'; return; }
        if (name === 'discard' && !window.confirm('确认丢弃这一条草稿？')) return;
        const text = modal.querySelector('textarea')?.value;
        const actions = [...modal.querySelectorAll('[data-act]:enabled')];
        actions.forEach(control => { control.disabled = true; });
        message.textContent = name === 'generate' || name === 'regenerate' ? '正在生成…' : '正在处理…';
        try {
          const data = await action(task.id, name, name === 'regenerate' ? { draftId: draft.id } : undefined);
          if (isOpen(modal) && data.task) detail(data.task, data.task.draft?.id === draft?.id ? text : undefined);
          await load();
        } catch (error) {
          if (isOpen(modal)) { message.textContent = error.message; actions.forEach(control => { control.disabled = false; }); }
        }
      };
    }

    function confirmSend(task, text) {
      showModal(`<div class="eng-task-modal" id="eng-task-send" role="dialog" aria-modal="true" aria-labelledby="eng-task-modal-title">${modalHeader('确认发送互动草稿')}<dl class="personal-profile"><dt>目标群</dt><dd>${esc(task.title)}</dd><dt>执行账号</dt><dd>${esc(label(task.draft.accountId))}</dd></dl><p class="publication-preview">${esc(text)}</p><p role="status" class="sub"></p><div class="modal-actions">${button('back', '返回编辑', 'arrow-left')}${button('publish', '确认发送', 'send', 'primary')}</div></div>`, { closeOnBackdrop: false });
      const modal = document.querySelector('#eng-task-send'), send = modal.querySelector('[data-act="publish"]'), back = modal.querySelector('[data-act="back"]');
      back.onclick = () => detail(task, text);
      send.onclick = async () => {
        send.disabled = back.disabled = true;
        try {
          const { outcome } = await action(task.id, 'publish', { draftId: task.draft.id, text });
          if (isOpen(modal)) closeModal();
          toast(outcome.status === 'sent' ? '草稿已发送' : outcome.status === 'unknown' ? '发送结果待核对，请查看 Telegram' : outcome.error || '未发送，请检查执行记录');
          await load();
        } catch (error) { if (isOpen(modal)) { modal.querySelector('[role="status"]').textContent = error.message; send.disabled = back.disabled = false; } }
      };
    }

    root.addEventListener('click', async event => {
      const btn = event.target.closest('[data-act]');
      if (!btn || btn.disabled || quick.contains(btn)) return;
      const name = btn.dataset.act, task = tasks.find(row => row.id === btn.closest('[data-task-id]')?.dataset.taskId);
      if (name === 'new' || name === 'edit') return edit(task);
      if (name === 'detail') return detail(task);
      if (name === 'refresh') return load();
      if (name === 'quick') {
        quick.hidden = !quick.hidden;
        panel.hidden = !quick.hidden;
        btn.innerHTML = quick.hidden ? `${icon('file-pen-line')}快速草稿` : `${icon('list')}返回任务`;
        if (!quick.hidden && !quick.hasChildNodes()) GroupEngagement.mount(quick);
        return;
      }
      if (!task || (name === 'delete' && !window.confirm(`删除任务「${task.name}」及未发送草稿？`))) return;
      btn.disabled = true;
      try { await action(task.id, name); await load(); } catch (error) { toast(error.message); }
      finally { btn.disabled = false; }
    });
    void load();
    const timer = setInterval(() => {
      if (!root.isConnected) clearInterval(timer);
      else if (!document.hidden && quick.hidden && !activeDialog(root) && !list.contains(document.activeElement)) void load(true);
    }, 10_000);
  }
  return { mount };
})();
