// IsoLink Browser — renderer
// Each Container = isolated session (Electron partition). Tabs inside a container share its session.
// Link Settings decide per service: Own / Shared (Global) / Linked container.
// Session state is saved continuously and restored on launch.

const SERVICES = {
  google:    { label: 'Google',    domains: ['google.com', 'google.com.pk', 'gmail.com', 'youtube.com'], home: 'https://www.google.com' },
  facebook:  { label: 'Facebook',  domains: ['facebook.com', 'messenger.com'], home: 'https://www.facebook.com' },
  whatsapp:  { label: 'WhatsApp',  domains: ['whatsapp.com'], home: 'https://web.whatsapp.com' },
  instagram: { label: 'Instagram', domains: ['instagram.com'], home: 'https://www.instagram.com' }
};

const QUICK = [
  { name: 'WhatsApp', url: 'https://web.whatsapp.com', icon: 'W', color: '#25d366' },
  { name: 'Facebook', url: 'https://www.facebook.com', icon: 'f', color: '#1877f2' },
  { name: 'Google', url: 'https://www.google.com', icon: 'G', color: '#ea4335' },
  { name: 'Gmail', url: 'https://mail.google.com', icon: 'M', color: '#c5221f' },
  { name: 'Instagram', url: 'https://www.instagram.com', icon: 'I', color: '#e1306c' },
  { name: 'YouTube', url: 'https://www.youtube.com', icon: 'Y', color: '#ff0000' }
];

let config = null;
let activeContainerId = null;
const tabs = new Map();
let activeTabId = null;
let tabSeq = 0;
const closedStack = [];

const $ = (id) => document.getElementById(id);
const urlBar = $('urlbar');

function containerById(id) { return config.containers.find(c => c.id === id); }
function containerPartition(containerId) { return 'persist:container-' + containerId; }
function globalPartition(service) { return 'persist:global-' + service; }
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }

function serviceForUrl(url) {
  try {
    const host = new URL(url).hostname;
    for (const [key, svc] of Object.entries(SERVICES)) {
      if (svc.domains.some(d => host === d || host.endsWith('.' + d))) return key;
    }
  } catch {}
  return null;
}

function partitionFor(containerId, url) {
  const svc = serviceForUrl(url);
  if (svc) {
    const link = (config.links && config.links[svc]) || { mode: 'own' };
    if (link.mode === 'global') return globalPartition(svc);
    if (link.mode && link.mode.indexOf('container:') === 0) return containerPartition(link.mode.slice(10));
  }
  return containerPartition(containerId);
}

async function saveConfig() { await window.isolink.saveConfig(config); }

/* ---------- Session state (restore) ---------- */
let stateTimer = null;
function scheduleStateSave() { clearTimeout(stateTimer); stateTimer = setTimeout(saveStateNow, 400); }
async function saveStateNow() {
  const arr = [...tabs.values()].map(t => ({ containerId: t.containerId, url: t.pendingUrl || t.url || 'about:start', title: t.title || 'New Tab' }));
  const activeIndex = [...tabs.keys()].indexOf(activeTabId);
  try { await window.isolink.saveState({ tabs: arr, activeContainerId, activeIndex }); } catch {}
}

/* ---------- Proxy ---------- */
function proxyRulesFor(c) {
  if (!c || !c.proxy || !c.proxy.type || !c.proxy.host || !c.proxy.port) return null;
  const hp = c.proxy.host + ':' + c.proxy.port;
  if (c.proxy.type === 'http') return 'http=' + hp + ';https=' + hp;
  if (c.proxy.type === 'https') return 'https=' + hp;
  if (c.proxy.type === 'socks5') return 'socks5://' + hp;
  return null;
}
async function applyContainerProxy(c) {
  await window.isolink.setProxy({
    partition: containerPartition(c.id),
    rules: proxyRulesFor(c),
    username: c.proxy && c.proxy.user ? c.proxy.user : null,
    password: c.proxy && c.proxy.pass ? c.proxy.pass : null
  });
}

/* ---------- Containers ---------- */
function renderContainers() {
  const wrap = $('containers');
  wrap.innerHTML = '';
  for (const c of config.containers) {
    const count = [...tabs.values()].filter(t => t.containerId === c.id).length;
    const el = document.createElement('div');
    el.className = 'container-item' + (c.id === activeContainerId ? ' active' : '');
    el.innerHTML = `<span class="dot" style="background:${c.color}"></span>
      <span class="cname">${escapeHtml(c.name)}</span>
      <span class="ccount">${count}</span>
      <button class="cedit" title="Container settings">&#9998;</button>
      <button class="cdel" title="Delete container">&#10005;</button>`;
    el.addEventListener('click', (e) => {
      if (e.target.classList.contains('cedit')) { openContainerModal(c); return; }
      if (e.target.classList.contains('cdel')) { deleteContainer(c); return; }
      switchContainer(c.id);
    });
    wrap.appendChild(el);
  }
}

function switchContainer(id) {
  activeContainerId = id;
  config.lastContainer = id;
  saveConfig();
  const mine = [...tabs.values()].filter(t => t.containerId === id);
  if (mine.length === 0) { createTab(id, 'about:start'); return; }
  activateTab(mine[mine.length - 1].id);
  renderContainers(); renderTabs(); scheduleStateSave();
}

async function deleteContainer(c) {
  if (config.containers.length <= 1) { alert('The last container cannot be deleted.'); return; }
  if (!confirm(`Delete container "${c.name}"? Its tabs will be closed.`)) return;
  for (const t of [...tabs.values()]) if (t.containerId === c.id) closeTab(t.id, true);
  config.containers = config.containers.filter(x => x.id !== c.id);
  for (const key of Object.keys(config.links)) {
    if (config.links[key].mode === 'container:' + c.id) config.links[key] = { mode: 'own' };
  }
  await saveConfig();
  if (activeContainerId === c.id) switchContainer(config.containers[0].id);
  renderContainers(); renderTabs(); scheduleStateSave();
}

/* ---------- Container modal ---------- */
let editingContainer = null;
function fillVpnSelect(selected) {
  const sel = $('containerVpn');
  sel.innerHTML = '<option value="">None</option>';
  for (const p of (config.vpnProfiles || [])) {
    const op = document.createElement('option');
    op.value = p.id; op.textContent = p.name + ' (' + p.type + ')';
    if (p.id === selected) op.selected = true;
    sel.appendChild(op);
  }
}
function openContainerModal(c) {
  editingContainer = c || null;
  $('containerModalTitle').textContent = c ? 'Container Settings' : 'New Container';
  $('containerName').value = c ? c.name : '';
  $('containerColor').value = c ? c.color : '#e17055';
  const px = (c && c.proxy) || {};
  $('proxyType').value = px.type || '';
  $('proxyHost').value = px.host || '';
  $('proxyPort').value = px.port || '';
  $('proxyUser').value = px.user || '';
  $('proxyPass').value = px.pass || '';
  fillVpnSelect(c ? c.vpnProfileId || '' : '');
  $('containerModal').classList.remove('hidden');
}
$('addContainerBtn').addEventListener('click', () => openContainerModal(null));
$('containerCancel').addEventListener('click', () => $('containerModal').classList.add('hidden'));
$('containerSave').addEventListener('click', async () => {
  const name = $('containerName').value.trim() || 'Container';
  const color = $('containerColor').value;
  const proxy = { type: $('proxyType').value, host: $('proxyHost').value.trim(), port: $('proxyPort').value.trim(), user: $('proxyUser').value.trim(), pass: $('proxyPass').value };
  const vpnProfileId = $('containerVpn').value || '';
  let target = editingContainer;
  if (target) { target.name = name; target.color = color; target.proxy = proxy; target.vpnProfileId = vpnProfileId; }
  else { target = { id: 'c' + Date.now().toString(36), name, color, proxy, vpnProfileId }; config.containers.push(target); }
  await saveConfig();
  await applyContainerProxy(target);
  $('containerModal').classList.add('hidden');
  renderContainers(); renderTabs();
  if (!editingContainer) switchContainer(target.id);
});

/* ---------- Tabs ---------- */
function renderTabs() {
  const bar = $('tabbar');
  bar.innerHTML = '';
  for (const t of tabs.values()) {
    if (t.containerId !== activeContainerId) continue;
    const c = containerById(t.containerId);
    const el = document.createElement('div');
    el.className = 'tab' + (t.id === activeTabId ? ' active' : '');
    const icon = t.loading ? '<span class="spinner"></span>'
      : (t.favicon ? `<img class="fav" src="${escapeHtml(t.favicon)}">` : `<span class="tdot" style="background:${c ? c.color : '#888'}"></span>`);
    el.innerHTML = `${icon}<span class="ttitle">${escapeHtml(t.title || 'New Tab')}</span><button class="tclose">&#10005;</button>`;
    el.addEventListener('click', (e) => {
      if (e.target.classList.contains('tclose')) { closeTab(t.id); return; }
      activateTab(t.id);
    });
    bar.appendChild(el);
  }
}

function activateTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  activeTabId = id;
  if (t.containerId !== activeContainerId) { activeContainerId = t.containerId; renderContainers(); }
  for (const other of tabs.values()) {
    const show = other.id === id;
    if (other.view) other.view.classList.toggle('hidden', !show);
    if (other.startEl) other.startEl.classList.toggle('hidden', !show);
  }
  if (t.pendingUrl) { const u = t.pendingUrl; t.pendingUrl = null; navigateTab(t, u); }
  urlBar.value = t.url && t.url !== 'about:start' ? t.url : '';
  renderTabs(); scheduleStateSave();
}

function closeTab(id, silent) {
  const t = tabs.get(id);
  if (!t) return;
  const realUrl = t.pendingUrl || t.url;
  if (!silent && realUrl && realUrl !== 'about:start') closedStack.push({ containerId: t.containerId, url: realUrl });
  if (t.view) t.view.remove();
  if (t.startEl) t.startEl.remove();
  tabs.delete(id);
  if (activeTabId === id) {
    const mine = [...tabs.values()].filter(x => x.containerId === t.containerId);
    if (mine.length) activateTab(mine[mine.length - 1].id);
    else if (!silent) createTab(t.containerId, 'about:start');
  }
  renderContainers(); renderTabs(); scheduleStateSave();
}

async function ensureWebview(t, firstUrl) {
  if (t.view) return t.view;
  t.partition = t.partitionOverride || partitionFor(t.containerId, firstUrl);
  await window.isolink.tunePartition(t.partition);
  const wv = document.createElement('webview');
  wv.setAttribute('partition', t.partition);
  wv.setAttribute('allowpopups', '');
  wv.className = 'hidden';
  $('views').appendChild(wv);
  t.view = wv;
  wv.addEventListener('dom-ready', () => { try { window.isolink.registerGuest(wv.getWebContentsId(), t.partition); } catch {} });
  wv.addEventListener('page-title-updated', (e) => { t.title = e.title; renderTabs(); scheduleStateSave(); });
  wv.addEventListener('page-favicon-updated', (e) => { if (e.favicons && e.favicons[0]) { t.favicon = e.favicons[0]; renderTabs(); } });
  wv.addEventListener('did-start-loading', () => { t.loading = true; renderTabs(); });
  wv.addEventListener('did-stop-loading', () => { t.loading = false; renderTabs(); });
  wv.addEventListener('did-navigate', (e) => { t.url = e.url; if (t.id === activeTabId) urlBar.value = e.url; scheduleStateSave(); });
  wv.addEventListener('did-navigate-in-page', (e) => { t.url = e.url; if (t.id === activeTabId) urlBar.value = e.url; scheduleStateSave(); });
  if (t.startEl) { t.startEl.remove(); t.startEl = null; }
  return wv;
}

async function navigateTab(t, url) {
  const wv = await ensureWebview(t, url);
  wv.src = url;
  t.url = url;
  activateTab(t.id);
}

function showStartPage(t) {
  const el = document.createElement('div');
  el.className = 'startpage';
  const c = containerById(t.containerId);
  el.innerHTML = `<h2>${escapeHtml(c ? c.name : '')}</h2>
    <div class="sub">Open a service in this container.</div>
    <div class="quick-grid"></div>`;
  const grid = el.querySelector('.quick-grid');
  for (const q of QUICK) {
    const b = document.createElement('button');
    b.className = 'quick';
    b.innerHTML = `<span class="qicon" style="background:${q.color}">${q.icon}</span><span class="qname">${q.name}</span>`;
    b.addEventListener('click', () => navigateTab(t, q.url));
    grid.appendChild(b);
  }
  $('views').appendChild(el);
  t.startEl = el;
}

async function createTab(containerId, url, partitionOverride, opts) {
  opts = opts || {};
  const id = 'tab-' + (++tabSeq);
  const t = { id, containerId, url: url || 'about:start', title: opts.title || 'New Tab', view: null, startEl: null, partition: null, partitionOverride: partitionOverride || null, pendingUrl: null, favicon: null, loading: false };
  tabs.set(id, t);
  if (!url || url === 'about:start') { showStartPage(t); if (!opts.lazy) activateTab(id); }
  else if (opts.lazy) { t.pendingUrl = url; if (opts.activate) activateTab(id); }
  else { await navigateTab(t, url); }
  renderContainers(); renderTabs(); scheduleStateSave();
  return t;
}

/* ---------- Toolbar ---------- */
function activeWebview() { const t = tabs.get(activeTabId); return t ? t.view : null; }
$('backBtn').addEventListener('click', () => { const w = activeWebview(); if (w && w.canGoBack()) w.goBack(); });
$('fwdBtn').addEventListener('click', () => { const w = activeWebview(); if (w && w.canGoForward()) w.goForward(); });
$('reloadBtn').addEventListener('click', () => { const w = activeWebview(); if (w) w.reload(); });
$('homeBtn').addEventListener('click', () => { const t = tabs.get(activeTabId); if (t) { const cid = t.containerId; closeTab(t.id, true); createTab(cid, 'about:start'); } });
$('newTabBtn').addEventListener('click', () => createTab(activeContainerId, 'about:start'));
urlBar.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  let v = urlBar.value.trim();
  if (!v) return;
  if (!/^https?:\/\//i.test(v)) {
    if (v.indexOf('.') > 0 && v.indexOf(' ') === -1) v = 'https://' + v;
    else v = 'https://www.google.com/search?q=' + encodeURIComponent(v);
  }
  const t = tabs.get(activeTabId);
  if (t) navigateTab(t, v);
});
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 't') { e.preventDefault(); const last = closedStack.pop(); if (last) createTab(last.containerId, last.url); return; }
  if (e.ctrlKey && e.key.toLowerCase() === 't') { e.preventDefault(); createTab(activeContainerId, 'about:start'); }
  if (e.ctrlKey && e.key.toLowerCase() === 'w') { e.preventDefault(); if (activeTabId) closeTab(activeTabId); }
});

/* ---------- Settings view ---------- */
function buildLinkRows() {
  const rows = $('linkRows');
  rows.innerHTML = '';
  for (const [key, svc] of Object.entries(SERVICES)) {
    const row = document.createElement('label');
    const sel = document.createElement('select');
    sel.id = 'link-' + key;
    const cur = (config.links[key] || { mode: 'own' }).mode;
    const opts = [{ v: 'own', t: 'Own — separate account per container' }, { v: 'global', t: 'Shared — one account for all containers' }]
      .concat(config.containers.map(c => ({ v: 'container:' + c.id, t: 'Linked — ' + c.name })));
    for (const o of opts) {
      const op = document.createElement('option');
      op.value = o.v; op.textContent = o.t;
      if (o.v === cur) op.selected = true;
      sel.appendChild(op);
    }
    row.innerHTML = `<span>${svc.label}</span>`;
    row.appendChild(sel);
    rows.appendChild(row);
  }
}
$('linksSave').addEventListener('click', async () => {
  for (const key of Object.keys(SERVICES)) config.links[key] = { mode: $('link-' + key).value };
  await saveConfig();
  alert('Saved. New settings apply to tabs opened from now on.');
});

function extPartitionsForScope(scope) {
  if (scope === 'all') {
    const parts = config.containers.map(c => containerPartition(c.id));
    for (const key of Object.keys(SERVICES)) parts.push(globalPartition(key));
    return parts;
  }
  return [containerPartition(scope)];
}
function renderExtList() {
  const wrap = $('extList');
  wrap.innerHTML = '';
  const psono = document.createElement('div');
  psono.className = 'list-row';
  psono.innerHTML = `<div class="row-main"><div class="row-name">Psono Password Manager <span class="badge">Built-in</span></div><div class="row-sub">All containers</div></div>`;
  wrap.appendChild(psono);
  const list = config.extensions || [];
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'row-empty';
    empty.textContent = 'No other extensions added yet.';
    wrap.appendChild(empty);
    return;
  }
  for (const ext of list) {
    const row = document.createElement('div');
    row.className = 'list-row';
    const scopeLabel = ext.scope === 'all' ? 'All containers' : (containerById(ext.scope) ? containerById(ext.scope).name : ext.scope);
    row.innerHTML = `<div class="row-main"><div class="row-name">${escapeHtml(ext.name)}</div><div class="row-sub">${escapeHtml(scopeLabel)}</div></div>`;
    const btn = document.createElement('button');
    btn.textContent = 'Remove';
    btn.addEventListener('click', async () => {
      for (const p of extPartitionsForScope(ext.scope)) await window.isolink.removeExtension({ partition: p, id: ext.id });
      config.extensions = config.extensions.filter(x => x !== ext);
      await saveConfig();
      renderExtList();
    });
    row.appendChild(btn);
    wrap.appendChild(row);
  }
}
function fillExtScope() {
  const sel = $('extScope');
  sel.innerHTML = '<option value="all">All containers</option>';
  for (const c of config.containers) {
    const op = document.createElement('option');
    op.value = c.id; op.textContent = c.name;
    sel.appendChild(op);
  }
}
$('extAdd').addEventListener('click', async () => {
  const folder = await window.isolink.pickFolder();
  if (!folder) return;
  const scope = $('extScope').value;
  let first = null;
  for (const p of extPartitionsForScope(scope)) {
    try { const r = await window.isolink.loadExtension({ partition: p, extPath: folder }); if (!first) first = r; } catch (err) {}
  }
  if (!first) { alert('Could not load this extension. The folder must contain a manifest.json (unpacked extension).'); return; }
  config.extensions = config.extensions || [];
  config.extensions.push({ path: folder, name: first.name + (first.version ? ' v' + first.version : ''), id: first.id, scope });
  await saveConfig();
  renderExtList();
});
async function loadSavedExtensions() {
  for (const ext of (config.extensions || [])) {
    for (const p of extPartitionsForScope(ext.scope)) {
      try { await window.isolink.loadExtension({ partition: p, extPath: ext.path }); } catch {}
    }
  }
}

/* ---------- VPN panel ---------- */
function renderVpnList(connectedIds) {
  const wrap = $('vpnList');
  wrap.innerHTML = '';
  const list = config.vpnProfiles || [];
  if (!list.length) { wrap.innerHTML = '<div class="row-empty">No VPN profiles imported yet.</div>'; return; }
  for (const p of list) {
    const row = document.createElement('div');
    row.className = 'list-row';
    const assigned = config.containers.filter(c => c.vpnProfileId === p.id).map(c => c.name).join(', ');
    const isOn = connectedIds && connectedIds.indexOf(p.id) >= 0;
    row.innerHTML = `<div class="row-main"><div class="row-name">${escapeHtml(p.name)} <span class="badge">${p.type}</span>${isOn ? ' <span class="badge on">connected</span>' : ''}</div><div class="row-sub">${assigned ? 'Containers: ' + escapeHtml(assigned) : 'Not linked to a container'}</div></div>`;
    const cBtn = document.createElement('button');
    cBtn.textContent = isOn ? 'Disconnect' : 'Connect';
    cBtn.addEventListener('click', async () => {
      if (isOn) { await window.isolink.disconnectVpn(p.id); }
      else { const r = await window.isolink.connectVpn(p); alert(r.ok ? (r.note || 'Connected.') : r.error); }
      renderVpnList(await window.isolink.vpnStatus());
    });
    const dBtn = document.createElement('button');
    dBtn.textContent = 'Delete';
    dBtn.addEventListener('click', async () => {
      await window.isolink.disconnectVpn(p.id);
      config.vpnProfiles = config.vpnProfiles.filter(x => x.id !== p.id);
      for (const c of config.containers) if (c.vpnProfileId === p.id) c.vpnProfileId = '';
      await saveConfig();
      renderVpnList(await window.isolink.vpnStatus());
    });
    row.appendChild(cBtn); row.appendChild(dBtn);
    wrap.appendChild(row);
  }
}
$('vpnImport').addEventListener('click', async () => {
  const file = await window.isolink.pickVpnFile();
  if (!file) return;
  const profile = await window.isolink.importVpn(file);
  config.vpnProfiles = config.vpnProfiles || [];
  config.vpnProfiles.push(profile);
  await saveConfig();
  renderVpnList(await window.isolink.vpnStatus());
  alert('Imported: ' + profile.name + ' (' + profile.type + '). Link it to a container from the container settings, or connect it here.');
});

/* ---------- Settings open/close + panel switching ---------- */
async function openSettings() {
  buildLinkRows();
  fillExtScope();
  renderExtList();
  renderVpnList(await window.isolink.vpnStatus());
  $('settingsView').classList.remove('hidden');
}
$('settingsBtn').addEventListener('click', openSettings);
$('settingsClose').addEventListener('click', () => $('settingsView').classList.add('hidden'));
document.querySelectorAll('.snav[data-panel]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.snav[data-panel]').forEach(b => b.classList.toggle('active', b === btn));
    for (const p of ['links', 'extensions', 'vpn', 'about']) $('panel-' + p).classList.toggle('hidden', p !== btn.dataset.panel);
  });
});

/* ---------- Popup windows from pages ---------- */
window.isolink.onNewTab(({ url, partition }) => {
  let targetContainer = activeContainerId;
  if (partition && partition.indexOf('persist:container-') === 0) {
    const cid = partition.slice('persist:container-'.length);
    if (containerById(cid)) targetContainer = cid;
  }
  if (targetContainer !== activeContainerId) { activeContainerId = targetContainer; renderContainers(); }
  createTab(targetContainer, url, partition);
});

/* ---------- Boot ---------- */
(async function boot() {
  config = await window.isolink.getConfig();
  activeContainerId = containerById(config.lastContainer) ? config.lastContainer : config.containers[0].id;
  for (const c of config.containers) { try { await applyContainerProxy(c); } catch {} }
  loadSavedExtensions();
  renderContainers();
  let restored = false;
  try {
    const state = await window.isolink.getState();
    if (state && state.tabs && state.tabs.length) {
      if (state.activeContainerId && containerById(state.activeContainerId)) activeContainerId = state.activeContainerId;
      const created = [];
      for (const st of state.tabs) {
        if (!containerById(st.containerId)) continue;
        created.push(await createTab(st.containerId, st.url, null, { lazy: true, title: st.title }));
      }
      if (created.length) {
        restored = true;
        const idx = (typeof state.activeIndex === 'number' && created[state.activeIndex]) ? state.activeIndex : created.length - 1;
        activateTab(created[idx].id);
      }
    }
  } catch {}
  if (!restored) createTab(activeContainerId, 'about:start');
  renderContainers(); renderTabs();
})();
