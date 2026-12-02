// The page receives its account and saved browser fields before feature scripts load.
const workspaceStore = (() => {
  const { identity, values, keys } = JSON.parse(document.getElementById('workspace-bootstrap').textContent);
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin) return originalFetch(input, options);
    const headers = new Headers(options.headers || (input instanceof Request ? input.headers : undefined));
    headers.set('X-Workspace-User', identity.id);
    const response = await originalFetch(input, { ...options, headers });
    if (response.status === 401 && response.headers.has('X-Workspace-Login')) location.replace('/');
    return response;
  };
  function setItem(key, value) {
    if (values[key] === value) return;
    // Existing editors commit synchronously before sending or closing. A successful
    // return means the server has persisted this revision of the field.
    const req = new XMLHttpRequest();
    req.open('PUT', '/api/workspace/storage', false);
    req.setRequestHeader('Content-Type','application/json');
    req.setRequestHeader('X-Workspace-User',identity.id);
    req.send(JSON.stringify({key, value, previous:values[key] ?? null}));
    if (req.status === 401) location.replace('/');
    if (req.status !== 200) throw Error(JSON.parse(req.responseText || '{}').error || '账号数据保存失败');
    values[key] = value;
  }
  if (identity.owner) {
    try {
      for (const key of keys) {
        const legacy = localStorage.getItem(key);
        if (legacy === null) continue;
        if (values[key] === undefined) setItem(key, legacy);
        if (values[key] === legacy) localStorage.removeItem(key);
      }
    } catch (error) { window.alert('旧浏览器数据仍保存在本机。' + error.message); }
  }
  document.querySelector('#workspace-user').textContent = identity.name;
  document.querySelector('#workspace-logout').onclick = async () => {
    try {
      const response = await fetch('/auth/logout',{method:'POST'});
      if (!response.ok) throw Error('退出失败，请重试');
      location.replace('/');
    } catch (error) { window.alert(error.message); }
  };
  window.addEventListener('pageshow',event => { if (event.persisted) location.reload(); });
  return { getItem:key => values[key] ?? null, setItem, userId:identity.id };
})();
