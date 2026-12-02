function renderModelSettings() {
  if (content.querySelector('#aiConfigForm')) return;
  panelPage('AI 模型','管理模型、测试回复，并为当前账号创建模型访问 Key。',`<form id="aiConfigForm"><h2 class="model-heading">${workspaceIcon('sliders-horizontal')}模型服务</h2>
    <div class="formgrid"><label class="formrow">模型配置<select class="field" name="profile" disabled></select></label>
    <label class="formrow">配置名称<input class="field" name="label" maxlength="80" required></label>
    <label class="formrow">服务地址<input class="field" name="address" type="url" placeholder="https://…/v1"></label>
    <label class="formrow">模型名称或部署名称<input class="field" name="model"></label>
    <label class="formrow full">服务商 API Key<input class="field" name="secret" type="password" autocomplete="off"></label>
    <div class="formrow full actions"><label class="check"><input type="checkbox" name="enabled">启用模型</label>
    <label class="check"><input type="checkbox" name="clear">清除已保存的服务商 Key</label></div></div>
    <div class="actions"><button class="btn primary" type="submit">保存配置</button><button class="btn" type="button" name="test">发送 hi 测试</button><button class="btn" type="button" name="add">新增模型</button></div>
    <p class="notice" role="status" data-model-status style="white-space:pre-wrap;overflow-wrap:anywhere">正在读取模型…</p></form>
    <section class="model-access"><h2 class="model-heading">${workspaceIcon('key-round')}账号访问 Key</h2><p class="sub">每个 Key 绑定一个模型，使用 Bearer 认证。</p><code class="model-endpoint">${esc(location.origin)}/v1/chat/completions</code>
    <form id="modelKeyForm"><div class="formgrid"><label class="formrow">Key 名称<input class="field" name="label" required maxlength="80"></label><label class="formrow">绑定模型<select class="field" name="profile" required></select></label></div><button class="btn" type="submit">创建 Key</button></form>
    <div data-key-secret hidden><label class="community-field">新 Key（仅显示一次）<input class="field" readonly></label></div>
    <p class="sub" data-key-status role="status"></p><div data-model-keys></div></section>`);
  const form = content.querySelector('#aiConfigForm'), f = form.elements;
  const keyForm = content.querySelector('#modelKeyForm'), k = keyForm.elements;
  const status = form.querySelector('[data-model-status]'), keyStatus = content.querySelector('[data-key-status]');
  const list = content.querySelector('[data-model-keys]'), secretBox = content.querySelector('[data-key-secret]');
  let profiles = [], keys = [];
  function show(id) {
    delete status.dataset.state;
    const row = profiles.find(p => p.id === id);
    f.profile.replaceChildren(...profiles.map(p => new Option(p.name,p.id)));
    if (!row) f.profile.add(new Option('新模型','new'));
    f.profile.value = row?.id || 'new';
    f.label.value = row?.name || '';
    f.model.value = row?.model || '';
    f.address.value = row?.baseUrl || '';
    f.enabled.checked = row?.enabled ?? true;
    f.secret.value = '';
    f.secret.placeholder = row?.hasKey ? '已保存，留空保留现有 Key' : '按服务商要求填写';
    f.clear.checked = false;
    f.clear.disabled = !row?.hasKey;
    status.textContent = row ? '已加载配置' : '填写新模型配置后保存';
  }
  function drawKeys() {
    const selected = k.profile.value;
    k.profile.replaceChildren(...profiles.filter(p => p.enabled && p.model && p.baseUrl).map(p => new Option(p.name,p.id)));
    if ([...k.profile.options].some(o => o.value === selected)) k.profile.value = selected;
    keyForm.querySelector('button').disabled = !k.profile.options.length;
    list.innerHTML = keys.map(key => `<div class="actions"><strong>${esc(key.name)}</strong><span>${esc(profiles.find(p => p.id === key.profileId)?.name || '')}</span><button type="button" class="btn small" data-revoke="${esc(key.id)}">撤销</button></div>`).join('');
  }
  function lock(locked) { for (const el of f) el.disabled = locked; }
  async function read() {
    lock(true);
    try {
      const library = await api('/api/ai/library');
      profiles = library.profiles; keys = library.keys;
      lock(false); show('default'); drawKeys();
    } catch (e) {
      status.textContent = e.message + ' ';
      const retry = document.createElement('button');
      retry.type = 'button'; retry.className = 'btn small'; retry.textContent = '重试'; retry.onclick = read;
      status.append(retry);
    }
  }
  const fields = () => ({id:f.profile.value,name:f.label.value.trim(),model:f.model.value.trim(),baseUrl:f.address.value.trim(),apiKey:f.secret.value,clearKey:f.clear.checked,enabled:f.enabled.checked});
  f.profile.onchange = () => show(f.profile.value);
  f.add.onclick = () => { show('new'); f.label.focus(); };
  form.oninput = () => { delete status.dataset.state; status.textContent = '有未保存的修改'; };
  form.onsubmit = async event => {
    event.preventDefault();
    const data = fields(), creating = data.id === 'new';
    lock(true); delete status.dataset.state; status.textContent = '正在保存…';
    try {
      const row = await api(creating ? '/api/ai/profiles' : '/api/ai/config',{method:creating?'POST':'PUT',body:JSON.stringify(data)});
      if (creating) profiles.push(row); else profiles = profiles.map(p => p.id === row.id ? row : p);
      if (row.id === 'default') liveState.ai = row;
      show(row.id); drawKeys(); status.textContent = '配置已保存';
    } catch (e) { status.textContent = e.message; }
    finally { lock(false); f.clear.disabled = !profiles.find(p => p.id === f.profile.value)?.hasKey; }
  };
  f.test.onclick = async () => {
    if (!f.address.reportValidity()) return;
    const data = fields();
    lock(true); status.dataset.state = 'pending'; status.textContent = '正在向 ' + (data.model || '模型') + ' 发送 hi，等待回复…';
    try {
      const start = performance.now();
      const result = await api('/api/ai/test',{method:'POST',body:JSON.stringify(data)});
      status.dataset.state = 'success'; status.textContent = '测试成功 · ' + ((performance.now()-start)/1000).toFixed(1) + ' 秒\n' + result.text;
    } catch (e) { status.dataset.state = 'error'; status.textContent = '测试失败：' + e.message; }
    finally { lock(false); f.clear.disabled = !profiles.find(p => p.id === f.profile.value)?.hasKey; }
  };
  keyForm.onsubmit = async e => {
    e.preventDefault(); const button = keyForm.querySelector('button'); button.disabled = true;
    try {
      const {secret,...key} = await api('/api/ai/keys',{method:'POST',body:JSON.stringify({name:k.label.value,profileId:k.profile.value})});
      keys.push(key); drawKeys(); k.label.value='';
      secretBox.hidden=false; secretBox.querySelector('input').value=secret;
      secretBox.querySelector('input').select(); keyStatus.textContent='已创建，请复制并保存新 Key。';
    } catch (error) { keyStatus.textContent=error.message; }
    finally { button.disabled=false; }
  };
  list.onclick = async e => {
    const button=e.target.closest('[data-revoke]');
    if (!button || !confirm('撤销这个 Key？使用它的调用会立即失效。')) return;
    button.disabled=true;
    try {
      await api('/api/ai/keys/'+button.dataset.revoke,{method:'DELETE'});
      keys=keys.filter(key=>key.id!==button.dataset.revoke);
      secretBox.hidden=true; secretBox.querySelector('input').value='';
      drawKeys(); keyStatus.textContent='Key 已撤销';
    } catch(error){keyStatus.textContent=error.message;button.disabled=false;}
  };
  void read();
}
