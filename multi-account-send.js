const MultiAccountSend = (() => {
  const url = (id, action) => `/api/user-accounts/${encodeURIComponent(id)}/${action}`;
  const post = (id, action, body) => api(url(id, action), { method: 'POST', body: JSON.stringify(body) });
  const outcome = { sent: '已发送', failed: '未发送', skipped: '未尝试', unknown: '待核对' };

  async function runPlans(plans, operation) {
    const results = new Array(plans.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(plans.length, 4) }, async () => {
      while (next < plans.length) {
        const index = next++;
        results[index] = await operation(plans[index], index);
      }
    }));
    return results;
  }

  function open(privateMessage = false) {
    const targetName = privateMessage ? '收件人' : '群组或频道';
    const taskName = privateMessage ? '多账号群发私信' : '多账号群发消息';
    showModal(`<form id="multi-account-send">
      <h3>${taskName}</h3>
      <div class="multi-send-editor">
        <fieldset><legend>执行账号</legend><button class="btn small" type="button" data-send="allAccounts" disabled>全选已连接账号</button><div class="multi-send-accounts" data-send="accounts">正在读取账号…</div></fieldset>
        <div class="multi-send-targets" data-send="targets"></div>
        <label class="community-field"><span>任务名称</span><input class="field" name="title" maxlength="80" placeholder="${taskName}"></label>
        <label class="community-field"><span>消息内容</span><textarea class="field" name="text" rows="5" maxlength="3500" required></textarea></label>
        ${privateMessage ? '<label class="community-field"><span>每个账号的发送间隔（秒）</span><input class="field" name="interval" type="number" min="0" max="60" value="0" required></label>' : ''}
      </div>
      <div class="multi-send-review" data-send="review" hidden></div>
      <p class="sub" data-send="status" role="status"></p>
      <div class="modal-actions"><button class="btn" type="button" data-close>关闭</button><button class="btn" type="button" data-send="back" hidden>返回编辑</button><button class="btn primary" type="submit" data-send="submit" disabled>预览发送</button></div>
    </form>`, { closeOnBackdrop: false });
    const form = document.querySelector('#multi-account-send');
    const editor = form.querySelector('.multi-send-editor');
    const close = form.querySelector('[data-close]');
    const el = Object.fromEntries([...form.querySelectorAll('[data-send]')].map(node => [node.dataset.send, node]));
    const fields = form.elements;
    const accounts = new Map();
    const senders = new Map();
    const owners = new Map();
    let prepared;
    let busy = false;
    let done = false;
    let updatingAll = false;

    function update(message) {
      const selected = [...senders.values()];
      const ready = selected.filter(sender => sender.chosen.size);
      const count = ready.reduce((total, sender) => total + sender.chosen.size, 0);
      const connectedCount = [...accounts.values()].filter(a => a.connected).length;
      el.allAccounts.disabled = busy || !connectedCount;
      el.allAccounts.textContent = connectedCount && selected.length === connectedCount ? '取消全选账号' : '全选已连接账号';
      editor.hidden = !!prepared;
      el.review.hidden = !prepared;
      close.disabled = busy;
      el.back.hidden = !prepared || done;
      el.back.disabled = busy;
      el.submit.hidden = done;
      el.submit.disabled = busy || (!prepared && (!ready.length || !fields.text.value.trim() || ready.some(sender => sender.loading)));
      el.submit.textContent = busy ? (prepared ? '发送中…' : '正在准备预览…') : (prepared ? '确认发送' : '预览发送');
      el.status.textContent = message ?? `已选 ${selected.length} 个账号，${count} 个${targetName} · ${ready.length} 个账号已选目标`;
      for (const field of editor.querySelectorAll('fieldset')) field.disabled = busy;
      fields.text.readOnly = fields.title.readOnly = busy;
      if (fields.interval) fields.interval.readOnly = busy;
    }

    function matchingTargets(sender) {
      const query = sender.elements.search.value.trim().toLowerCase();
      return [...sender.rows.values()].filter(row => `${row.title} ${row.username || ''}`.toLowerCase().includes(query));
    }

    const availableTo = (sender, id) => !owners.has(id) || owners.get(id) === sender.id;

    function selectTarget(sender, row, selected) {
      if (selected) {
        sender.chosen.set(row.id, row);
        owners.set(row.id, sender.id);
      } else {
        sender.chosen.delete(row.id);
        owners.delete(row.id);
      }
    }

    function renderSender(sender) {
      const { list, selection, label, more, folder, search, feedback, 'select-all': selectAll } = sender.elements;
      const rows = matchingTargets(sender);
      const available = rows.filter(row => availableTo(sender, row.id));
      const allSelected = available.length > 0 && available.every(row => sender.chosen.has(row.id));
      label.textContent = `已选 ${sender.chosen.size} 个${targetName}`;
      selectAll.textContent = allSelected ? '取消全选' : '一键全选';
      selectAll.disabled = sender.loading || !available.length;
      const previousScroll = list.scrollTop;
      list.innerHTML = rows.length ? rows.map(row => {
        const owner = owners.get(row.id);
        const other = owner && owner !== sender.id ? accounts.get(owner) : null;
        const detail = other ? `由 ${accountLabel(other)} 发送` : row.username ? `@${row.username}` : '';
        return `<label class="publication-row"><input type="checkbox" name="target" value="${esc(row.id)}" ${sender.chosen.has(row.id) ? 'checked' : ''} ${other || sender.loading ? 'disabled' : ''}><span><strong>${esc(row.title)}</strong>${detail ? `<small>${esc(detail)}</small>` : ''}</span>${privateMessage ? '' : `<span class="tag gray">${row.type === 'channel' ? '频道' : '群组'}</span>`}</label>`;
      }).join('') : `<p class="publication-empty">${sender.loading ? '正在读取…' : search.value.trim() ? '未找到匹配目标' : '当前页没有可选目标'}</p>`;
      list.scrollTop = previousScroll;
      selection.innerHTML = [...sender.chosen.values()].map(row => `<button class="btn small" type="button" data-unselect="${esc(row.id)}" aria-label="移除 ${esc(row.title)}">${esc(row.title)} ×</button>`).join('');
      selection.hidden = !sender.chosen.size;
      folder.disabled = more.disabled = sender.loading;
      more.hidden = !sender.cursor;
      feedback.textContent = sender.error;
    }

    async function load(sender, more = false) {
      if (sender.loading || (more && !sender.cursor)) return;
      if (!more) { sender.rows.clear(); sender.cursor = null; }
      sender.loading = true;
      sender.error = '';
      renderSender(sender);
      update();
      try {
        const { folder } = sender.elements;
        const params = new URLSearchParams({ folder: folder.value, ...(sender.cursor ? { cursor: sender.cursor } : {}) });
        const data = await api(`${url(sender.id, privateMessage ? 'notice-dialogs' : 'publication-groups')}?${params}`);
        for (const row of data.dialogs) sender.rows.set(row.id, row);
        sender.cursor = data.nextCursor;
      } catch (error) { sender.error = error.message; }
      finally {
        sender.loading = false;
        if (sender.panel.isConnected) { renderSender(sender); update(); }
      }
    }

    function addSender(account) {
      const panel = document.createElement('details');
      panel.className = 'multi-sender';
      panel.open = !updatingAll;
      panel.innerHTML = `<summary>${esc(accountLabel(account))}</summary><fieldset>
        <div class="multi-send-tools"><label class="community-field"><span>会话范围</span><select class="field" data-target="folder"><option value="0">主列表</option><option value="1">已归档</option></select></label><label class="community-field"><span>搜索${targetName}</span><input class="field" type="search" data-target="search"></label></div>
        <div class="multi-send-selection-heading"><p class="sub" data-target="label"></p><button class="btn small" type="button" data-target="select-all" title="切换当前筛选中已加载的可用目标">一键全选</button></div><div class="actions multi-send-selection" data-target="selection" hidden></div>
        <div class="publication-list" data-target="list" role="group" aria-label="${esc(accountLabel(account))}的${targetName}"></div>
        <div class="actions"><button class="btn small" type="button" data-target="more" hidden>加载更多</button><button class="btn small" type="button" data-target="refresh">刷新列表</button></div><p class="sub" data-target="feedback" role="status"></p></fieldset>`;
      const elements = Object.fromEntries([...panel.querySelectorAll('[data-target]')].map(node => [node.dataset.target, node]));
      const sender = { id: account.id, panel, elements, rows: new Map(), chosen: new Map(), cursor: null, error: '', loading: false };
      senders.set(account.id, sender);
      el.targets.append(panel);
      const redraw = () => { for (const row of senders.values()) if (row.panel.open) renderSender(row); update(); };
      elements.list.onchange = event => {
        const box = event.target;
        const target = box.name === 'target' && sender.rows.get(box.value);
        if (!target) return;
        if (!availableTo(sender, target.id)) { box.checked = false; return; }
        selectTarget(sender, target, box.checked);
        redraw();
      };
      elements['select-all'].onclick = () => {
        const rows = matchingTargets(sender).filter(row => availableTo(sender, row.id));
        const select = rows.some(row => !sender.chosen.has(row.id));
        for (const row of rows) selectTarget(sender, row, select);
        redraw();
      };
      elements.selection.onclick = event => {
        const id = event.target.closest('[data-unselect]')?.dataset.unselect;
        const target = sender.chosen.get(id);
        if (!target) return;
        selectTarget(sender, target, false);
        redraw();
      };
      elements.folder.onchange = elements.refresh.onclick = () => void load(sender);
      elements.search.oninput = () => renderSender(sender);
      elements.more.onclick = () => void load(sender, true);
      let loaded = false;
      function loadFirstPage() {
        if (!panel.open || loaded) return;
        loaded = true;
        void load(sender);
      }
      panel.ontoggle = () => {
        if (!panel.open) return;
        if (loaded) renderSender(sender);
        else loadFirstPage();
      };
      loadFirstPage();
    }

    el.accounts.onchange = event => {
      const box = event.target;
      const account = box.name === 'sender' && accounts.get(box.value);
      if (busy || !account?.connected) return;
      if (box.checked) { if (!senders.has(account.id)) addSender(account); return; }
      const sender = senders.get(account.id);
      if (!sender) return;
      for (const id of sender.chosen.keys()) owners.delete(id);
      sender.panel.remove();
      senders.delete(account.id);
      if (!updatingAll) {
        for (const remaining of senders.values()) if (remaining.panel.open) renderSender(remaining);
        update();
      }
    };

    el.allAccounts.onclick = () => {
      const boxes = [...el.accounts.querySelectorAll('input[name=sender]:enabled')];
      const select = boxes.some(box => !box.checked);
      updatingAll = true;
      for (const box of boxes) if (box.checked !== select) {
        box.checked = select;
        box.dispatchEvent(new Event('change', {bubbles:true}));
      }
      updatingAll = false;
      update();
    };

    el.back.onclick = () => { prepared = null; update(); fields.text.focus(); };
    fields.text.oninput = () => update();

    async function previewRecipients(plan) {
      const { recipients } = await post(plan.id, 'notice-preview', plan.body);
      if (recipients.length !== plan.targets.length || recipients.some((r, i) => r.id !== plan.body.ids[i])) {
        throw Error('收件人已变更，请刷新后重新选择');
      }
      plan.previewedAt = Date.now();
      return recipients;
    }

    async function prepare() {
      const title = fields.title.value.trim() || taskName;
      const text = fields.text.value.trim();
      const plans = [...senders.values()].filter(sender => sender.chosen.size).map(sender => {
        const targets = [...sender.chosen.values()];
        const body = { ids: targets.map(row => row.id), text, nonce: crypto.randomUUID() };
        if (privateMessage) Object.assign(body, { title, mode: 'text', intervalSeconds: Number(fields.interval.value) });
        else Object.assign(body, { title, source: 'broadcast' });
        return { id: sender.id, account: accountLabel(accounts.get(sender.id)), targets, body };
      });
      if (privateMessage) {
        const errors = await runPlans(plans, async plan => {
          try { plan.targets = await previewRecipients(plan); }
          catch (error) { return new Error(`${plan.account}：${error.message}`); }
        });
        const error = errors.find(Boolean);
        if (error) throw error;
      }
      if (!form.isConnected) return;
      prepared = { plans, title, text };
      el.review.innerHTML = `<h4>发送预览</h4><p class="sub">${plans.length} 个账号，${plans.reduce((sum, plan) => sum + plan.targets.length, 0)} 个${targetName}</p><pre class="community-message">${esc(text)}</pre>${plans.map(plan => `<section class="multi-send-plan"><h4>${esc(plan.account)} · ${plan.targets.length} 个${targetName}</h4><ul>${plan.targets.map(row => `<li><strong>${esc(row.title)}</strong>${privateMessage && row.text !== text ? `<pre class="community-message">${esc(row.text)}</pre>` : ''}</li>`).join('')}</ul></section>`).join('')}`;
    }

    async function send() {
      const { plans, title } = prepared;
      const at = Date.now();
      const records = privateMessage ? plans.map(plan => ({ id: plan.body.nonce, name: title, accountId: plan.id, account: plan.account, mode: 'text', at, state: 'running', count: plan.targets.length, results: [] })) : [];
      if (privateMessage) {
        try { PersonalNotices.recordRuns(records); }
        catch { throw new Error('无法保存执行记录，请检查账号连接'); }
      }
      let completed = 0;
      const results = await runPlans(plans, async (plan, index) => {
        let response;
        try {
          if (privateMessage && Date.now() - plan.previewedAt > 4 * 60_000) {
            const current = await previewRecipients(plan);
            if (current.some((row, i) => row.text !== plan.targets[i].text || row.linkUrl !== plan.targets[i].linkUrl)) {
              response = { error: '预览内容已变化，请重新预览', results: plan.targets.map(row => ({id:row.id,title:row.title,status:'skipped'})) };
            }
          }
          response ??= await post(plan.id, privateMessage ? 'notices' : 'publications', plan.body);
        }
        catch (error) {
          response = { error: error.message, results: plan.targets.map(row => ({ id: row.id, title: row.title, status: 'unknown' })) };
        }
        if (privateMessage) {
          const record = { ...records[index], state: 'finished', error: response.error, results: response.results };
          try { PersonalNotices.recordRuns([record]); }
          catch { response.historySaved = false; }
        }
        completed++;
        if (form.isConnected) el.status.textContent = `已处理 ${completed} / ${plans.length} 个账号`;
        return { plan, response };
      });
      if (!form.isConnected) return;
      done = true;
      const sent = results.reduce((count, { response }) => count + response.results.filter(row => row.status === 'sent').length, 0);
      const total = plans.reduce((count, plan) => count + plan.targets.length, 0);
      el.review.innerHTML = `<h4>发送结果</h4><p class="sub">已发送 ${sent} / ${total}</p>${results.map(({ plan, response }) => `<section class="multi-send-plan"><h4>${esc(plan.account)}</h4>${response.error ? `<p role="status">${esc(response.error)}</p>` : ''}${response.historySaved === false ? '<p>执行结果未能完整保存，请在 Telegram 核对。</p>' : ''}<ul class="notice-result-list">${response.results.map(row => `<li><strong>${esc(row.title || plan.targets.find(target => target.id === row.id)?.title || row.id)}</strong><span class="tag ${row.status === 'sent' ? '' : 'orange'}">${outcome[row.status] || '待核对'}</span>${row.error ? `<small>${esc(row.error)}</small>` : ''}</li>`).join('')}</ul></section>`).join('')}`;
    }

    form.onsubmit = async event => {
      event.preventDefault();
      if (busy || done || el.submit.disabled) return;
      busy = true;
      update();
      let error;
      try { if (prepared) await send(); else await prepare(); }
      catch (cause) { error = cause.message; }
      finally { busy = false; if (form.isConnected) update(error); }
    };

    void api('/api/user-accounts').then(({ accounts: rows }) => {
      if (!form.isConnected) return;
      for (const row of rows) accounts.set(row.id, row);
      el.accounts.innerHTML = rows.length ? rows.map(row => `<label class="publication-row"><input type="checkbox" name="sender" value="${esc(row.id)}" ${row.connected ? '' : 'disabled'}><strong>${esc(accountLabel(row))}</strong><span class="tag ${row.connected ? '' : 'orange'}">${connectionLabel(row)}</span></label>`).join('') : '<p class="publication-empty">暂无个人账号</p>';
      update();
    }).catch(error => { if (form.isConnected) el.accounts.textContent = error.message; });
  }

  return { open };
})();
