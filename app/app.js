// MeshChat: a calmer web interface for a MeshCore radio, on top of the MeshChat server's REST API and WebSocket.
// Read-only in this version: it never sends messages or touches the radio. Plain JavaScript, no build step.
(() => {
'use strict';
// config.js holds only where the back end is and how the page behaves. Your own settings are kept on the server
// (Settings, Personal); values an older config.js still holds are copied there once.
const FILE = window.MESHCHAT || {};
const C = Object.assign({ api: `${location.protocol}//${location.hostname}:8000`, markRead: true, pageSize: 60 }, FILE,
  { repeaterKey: '', roofName: '', sendEnabled: false, dmHideDays: 3, mentionTerms: [], mentionIgnore: [], mentionDays: 7 });
// Small memory for sidebar choices (hidden channels, folds, dismissed mentions, saved links). It lives in the browser and is also copied to
// the MeshChat back end (/api/prefs), so every browser and device sees the same choices. Without the server copy it still works per browser.
const SYNCED = ['hidden-channels', 'fold', 'mentions-dismissed', 'mentions-seen', 'links', 'info-off', 'mentions-read', 'nodes-view'];
const prefs = {};
let putTimer = null;
const store = {
  get(k, d) { try { const v = localStorage.getItem(`meshchat-${k}`); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) {
    try { localStorage.setItem(`meshchat-${k}`, JSON.stringify(v)); } catch (e) { /* storage blocked */ }
    if (SYNCED.includes(k)) { prefs[k] = v; clearTimeout(putTimer); putTimer = setTimeout(putPrefs, 700); }
  }
};
function putPrefs() { clearTimeout(putTimer); putTimer = null; meshFetch(`${C.api}/api/prefs`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(prefs), keepalive: true }).catch(() => {}); }
// a change made just before the tab closes or goes to the background is saved right away instead of waiting for the timer
window.addEventListener('pagehide', () => { if (putTimer) putPrefs(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && putTimer) putPrefs(); });
async function loadPrefs() {
  SYNCED.forEach((k) => { const v = store.get(k, undefined); if (v !== undefined) prefs[k] = v; });   // what this browser already has
  try {
    let remote = await (await meshFetch(`${C.api}/api/prefs`, { cache: 'no-store' })).json();
    if (!Object.keys(remote).length) {   // nothing on the back end yet: take over the old nginx file once, if it is still there
      try { const old = await fetch('state/prefs.json', { cache: 'no-store' }); if (old.ok) remote = await old.json(); } catch (e) { /* no old file */ }
    }
    SYNCED.forEach((k) => { if (remote[k] !== undefined) { prefs[k] = remote[k]; try { localStorage.setItem(`meshchat-${k}`, JSON.stringify(remote[k])); } catch (e) { /* blocked */ } } });
  } catch (e) { return; }                        // back end not reachable: keep going with this browser's own values
  putPrefs();                                     // first run: copies this browser's existing choices up to the server
  Object.assign(S, { hiddenCh: new Set(store.get('hidden-channels', [])), fold: store.get('fold', {}), dismissed: new Set(store.get('mentions-dismissed', [])), mentionsSeen: store.get('mentions-seen', 0), mread: new Set(store.get('mentions-read', [])), links: store.get('links', {}) });
}
const TYPE = { 1: 'Contact', 2: 'Repeater', 3: 'Room', 4: 'Sensor' };
const COLORS = ['#7fdcff', '#ffb36b', '#a9e6a1', '#e6a9f0', '#ffd166', '#9fb5ff', '#f29f9f'];
const S = { creds: {}, live: {}, repTab: 'readings', mread: new Set(store.get('mentions-read', [])), confirmHide: null, dismissed: new Set(store.get('mentions-dismissed', [])), showDismissed: false, mentions: [], mentionsSeen: store.get('mentions-seen', 0), links: store.get('links', {}), heard: store.get('heard', {}), chInfo: null, channels: [], contacts: [], unreads: { counts: {}, mentions: {}, last_message_times: {} }, health: null, radio: null, settings: {},
  q: '', hiddenCh: new Set(store.get('hidden-channels', [])), olderShown: 0, allReps: false, fold: store.get('fold', {}), msgs: [], hasMore: false, openToken: 0, nodeSel: null, range: '7d', ws: null, wsDown: false, hist: {}, bulk: null, toolRes: {}, radioKeys: null, radioReadAt: 0, nodeQ: '', nodeLimit: 100, nodesTop: null };

// ---------- helpers ----------
function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const hm = (ts) => { const d = new Date(ts * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dateShort = (ts) => { const d = new Date(ts * 1000); return `${d.toLocaleString(undefined, { month: 'short' })} ${d.getDate()}`; };
function ago(ts) {
  if (!ts) return 'never';
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 90) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}
function dayLabel(ts) {
  const d = new Date(ts * 1000), t = new Date(), y = new Date(Date.now() - 86400000);
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, t)) return 'TODAY'; if (same(d, y)) return 'YESTERDAY';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
}
const dayKey = (ts) => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
const colorFor = (s) => { let h = 0; for (const ch of String(s || '?')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; };
const initial = (s) => (String(s || '?').replace(/^[^A-Za-z0-9]+/, '')[0] || '?').toUpperCase();
const short = (k) => (k ? `${k.slice(0, 8)}…` : '');
const dur = (sec) => { const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600); return d ? `${d} d ${h} h` : `${h} h ${Math.floor((sec % 3600) / 60)} min`; };
const num = (n) => (n == null ? '-' : Number(n).toLocaleString('en-US'));

async function post(path, body) {
  const r = await meshFetch(C.api + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  if (!r.ok) { let why = ''; try { const j = await r.json(); why = typeof j.detail === 'string' ? j.detail : ''; } catch (e) { /* no detail */ } throw new Error(why || `the server answered ${r.status}`); }
  return r.json();
}
async function del(path) {
  const r = await meshFetch(C.api + path, { method: 'DELETE' });
  if (!r.ok) { let why = ''; try { const j = await r.json(); why = typeof j.detail === 'string' ? j.detail : ''; } catch (e) { /* no detail */ } throw new Error(why || `the server answered ${r.status}`); }
  return r.json();
}
async function get(path) {
  const r = await meshFetch(C.api + path, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}
function markRead(kind, key) {   // only shared read state on the server, no radio traffic
  if (!C.markRead) return;
  meshFetch(`${C.api}/api/${kind === 'channel' ? 'channels' : 'contacts'}/${encodeURIComponent(key)}/mark-read`, { method: 'POST' }).catch(() => {});
  delete S.unreads.counts[`${kind === 'channel' ? 'channel' : 'contact'}-${key}`];
}
const uKind = (kind) => (kind === 'channel' ? 'channel' : 'contact');
const unread = (kind, key) => S.unreads.counts[`${uKind(kind)}-${key}`] || 0;
const lastTime = (kind, key) => S.unreads.last_message_times[`${uKind(kind)}-${key}`] || 0;
const contactByKey = (k) => S.contacts.find((c) => c.public_key === k);
const roof = () => contactByKey(C.repeaterKey) || (C.roofName && S.contacts.find((c) => c.name === C.roofName && c.type === 2)) ||
  contactByKey((S.settings.tracked_telemetry_repeaters || [])[0]) || null;

// ---------- personal settings (kept on the server) ----------
const fileList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []);
// what an older config.js holds, in the server's words
const fileValues = () => ({ repeater_name: typeof FILE.roofName === 'string' ? FILE.roofName : '', mention_terms: fileList(FILE.mentionTerms), mention_ignore: fileList(FILE.mentionIgnore),
  mention_days: Number(FILE.mentionDays) || 7, dm_hide_days: Number(FILE.dmHideDays) || 3, send_enabled: FILE.sendEnabled !== false });
const fileHasOwn = (v) => !!(v.repeater_name || v.mention_terms.length || v.mention_ignore.length || v.mention_days !== 7 || v.dm_hide_days !== 3 || !v.send_enabled);
function setPersonal(p) {
  Object.assign(C, { repeaterKey: p.repeater_key || '', roofName: p.roofName || '', mentionTerms: p.mention_terms, mentionIgnore: p.mention_ignore, mentionDays: p.mention_days, dmHideDays: p.dm_hide_days, sendEnabled: p.send_enabled });
}
async function loadPersonal() {
  const file = fileValues();
  try {
    let p = await get('/api/personal');
    if (!p.saved && fileHasOwn(file)) p = await post('/api/personal/import', file);
    setPersonal(p);
  } catch (e) {
    if (!/HTTP 404/.test(e.message)) throw e;
    setPersonal(Object.assign({ roofName: file.repeater_name }, file));   // an older back end keeps nothing: use the file
  }
}
// saved here or in another window: use the new values without a reload
function applyPersonal(p) {
  const words = JSON.stringify([C.mentionTerms, C.mentionIgnore]), sending = C.sendEnabled;
  setPersonal(p);
  if (words !== JSON.stringify([C.mentionTerms, C.mentionIgnore])) { S.mentions = []; loadMentions().then(() => { seeMentions(); renderLists(); if (route().kind === 'mentions') renderMentions(); }); }
  renderLists();
  const r = route();
  if (sending !== C.sendEnabled && (r.kind === 'channel' || r.kind === 'dm') && r.key) render();
}
// one word for the radio's state, with the colour it is shown in
function radioWord(h) {
  if (!h) return ['Connecting', ''];
  if (h.radio_state === 'not_set_up') return ['No radio set up', 'bad'];
  if (h.radio_state === 'different_radio') return ['Different radio', 'bad'];
  if (!h.radio_connected) return ['Radio offline', 'bad'];
  return S.wsDown ? ['Reconnecting', 'bad'] : ['Connected', 'good'];
}

function route() {
  const [kind, key, sub] = location.hash.replace(/^#\/?/, '').split('/');
  return { kind: kind || '', key: key ? decodeURIComponent(key) : null, sub: sub || '' };   // sub: 'info', a channel's details on a phone
}
const go = (hash) => { location.hash = hash; };
// the phone layout (phone.js): PH is set in start(), and nothing of it runs on a desktop
let PH = null;
function onPhone() { return !!PH && PH.on(); }

// ---------- shell ----------
function buildShell() {
  const side = $('side');
  side.textContent = '';
  side.append(
    el('div', { class: 'brand' },
      el('svg', { 'aria-hidden': 'true', width: 26, height: 26 }), el('b', { text: 'MeshChat' }), el('button', { id: 'bell', class: 'bell-btn', type: 'button', 'aria-label': 'Mention alerts', onclick: alertsDialog }),
      el('span', { id: 'connText', class: 'conn-text' }), el('span', { id: 'conn', class: 'dot', role: 'img', 'aria-label': 'Radio status' })),
    el('div', { id: 'radioLine', class: 'radio-line' }),
    el('input', { id: 'q', class: 'search', type: 'search', placeholder: 'Search channels and nodes', 'aria-label': 'Search channels and nodes',
      oninput: (e) => { S.q = e.target.value.trim().toLowerCase(); renderLists(); if (route().kind === 'nodes') renderNodes(); } }),
    el('div', { id: 'lists' }),
    el('div', { class: 'grow' }),
    el('nav', { class: 'nav', id: 'nav' }));
  // inline brand icon (kept out of el() so the SVG namespace is right)
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('width', '26'); icon.setAttribute('height', '26'); icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', '#7fdcff'); icon.setAttribute('stroke-width', '1.7'); icon.setAttribute('stroke-linecap', 'round'); icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = '<circle cx="12" cy="12" r="2"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 4.9a10 10 0 0 1 0 14.2"/>';
  side.querySelector('.brand svg').replaceWith(icon);
  drawBell();
}

function renderStatus() {
  if (onPhone()) PH.status();
  const h = S.health, dot = $('conn'); if (!dot) return;
  const ok = !!(h && h.radio_connected) && !S.wsDown;
  dot.className = `dot ${h ? (ok ? 'good' : 'bad') : ''}`;
  const ct = $('connText'), state = radioWord(h);
  ct.textContent = state[0]; ct.className = `conn-text ${state[1]}`;
  dot.setAttribute('aria-label', h ? (h.radio_connected ? 'Radio connected' : 'Radio not connected') : 'Radio status unknown');
  const r = h && h.radio_stats, parts = [];
  if (S.radio && S.radio.name) parts.push(S.radio.name);
  if (r && r.battery_mv) parts.push(`${(r.battery_mv / 1000).toFixed(2)} V`);
  const line = $('radioLine'); line.textContent = '';
  if (!h) { line.textContent = 'Connecting…'; return; }
  if (h.radio_state === 'not_set_up' || h.radio_state === 'different_radio') { line.append(el('a', { href: '#/settings/connection', text: h.radio_state === 'not_set_up' ? 'Set up a radio' : 'See Settings, Connection' })); return; }
  if (!h.radio_connected) { line.textContent = 'Radio not connected'; return; }
  line.append(el('span', { text: parts.join(' \u00b7 ') }));
  if (r && (r.last_rssi != null || r.last_snr != null)) { const n = sigNode(r.last_snr, r.last_rssi, false); n.classList.add('nodot'); line.append(el('span', { class: 'rl-right' }, 'Signal', n)); }
}

function rowEl(o) {
  const a = el('a', { class: `row${o.on ? ' on' : ''}${o.unread ? ' unread' : ''}${o.dim ? ' dim' : ''}${o.alert ? ' alert' : ''}${o.muted ? ' muted' : ''}`, href: o.href },
    o.av ? el('span', { class: 'av', style: `background:${o.av}`, 'aria-hidden': 'true', text: o.ini }) : null,
    el('span', { class: 'name', text: o.name }), o.muted ? el('span', { class: 'mute-ico', title: 'Muted', 'aria-label': 'Muted', text: 'muted' }) : null, o.time ? el('span', { class: 't', text: o.time }) : null,
    o.unread ? el('span', { class: 'pill', text: o.unread > 99 ? '99+' : o.unread }) : null,
    // always there, empty or not, and last: the stars form one column and the times end at the same place
    el('span', o.fav ? { class: 'fav-star', title: 'Favorite', 'aria-label': 'Favorite', text: '\u2605' } : { class: 'fav-star', 'aria-hidden': 'true' }));
  if (o.menu) {   // right-click, or the ... button on hover, opens a small menu
    const more = el('button', { class: 'more-btn', type: 'button', 'aria-label': `More actions for ${o.name}`, 'aria-haspopup': 'menu', text: '\u22EF',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); const r = more.getBoundingClientRect(); openCtx(r.right, r.bottom + 4, o.menu); } });
    const wrap = el('div', { class: 'rw' }, a, more);
    wrap.addEventListener('contextmenu', (e) => { e.preventDefault(); openCtx(e.clientX, e.clientY, o.menu); });
    return wrap;
  }
  if (!o.action) return a;
  const btn = el('button', { class: `hide-btn${o.action.always ? ' always' : ''}`, type: 'button', title: o.action.title, 'aria-label': o.action.title, text: o.action.text,
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); o.action.run(); } });
  return el('div', { class: 'rw' }, a, btn);
}
// small context menu: "Hide channel", then a Yes / No right in the menu
let ctxAnchor = null;   // the button that opened the menu, when there is one: clicking it again closes the menu
function closeCtx() { const m = document.getElementById('ctx'); if (m) m.remove(); const sc = document.getElementById('ctxScrim'); if (sc) sc.remove(); if (ctxAnchor) ctxAnchor.setAttribute('aria-expanded', 'false'); ctxAnchor = null; document.removeEventListener('mousedown', ctxOutside, true); document.removeEventListener('keydown', ctxKey, true); window.removeEventListener('scroll', ctxScroll, true); }
const ctxOutside = (e) => { const m = document.getElementById('ctx'); if (m && !m.contains(e.target) && !(ctxAnchor && ctxAnchor.contains(e.target))) closeCtx(); };
const ctxScroll = (e) => { const m = document.getElementById('ctx'); if (m && !m.contains(e.target)) closeCtx(); };   // a long menu may scroll
const ctxKey = (e) => { if (e.key === 'Escape') { const a = ctxAnchor; closeCtx(); if (a && a.isConnected) a.focus(); } };
function openCtx(x, y, menu) {
  closeCtx();
  const sheet = onPhone();   // on a phone the menu is a sheet from the bottom, with a backdrop to tap away
  const m = el('div', { id: 'ctx', class: `ctx${sheet ? ' sheet' : ''}`, role: 'menu' });
  const place = () => {
    if (sheet) return;
    m.style.left = '0px'; m.style.top = '0px';   // measure with the whole window free, or a menu near the edge comes out squeezed
    const w = m.offsetWidth, h = m.offsetHeight, left = menu.alignRight ? x - w : x;
    m.style.left = `${Math.max(8, Math.min(left, window.innerWidth - w - 8))}px`; m.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`;
  };
  const showMain = () => {
    m.textContent = '';
    if (sheet && menu.name) m.append(el('div', { class: 'ctx-title', role: 'presentation', text: menu.name }));
    if (menu.text) m.append(el('div', { class: 'ctx-text', text: menu.text }));
    (menu.items || []).forEach((it) => { const n = it.head ? el('div', { class: `ctx-head${it.sep ? ' sep' : ''}`, role: 'presentation', text: it.head })
      : el('button', { class: `ctx-item${it.danger ? ' danger' : ''}${it.sep ? ' sep' : ''}`, role: it.checked === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': it.checked === undefined ? null : String(it.checked), type: 'button', text: it.text, onclick: () => { if (it.ask) showAsk(it); else { closeCtx(); it.run(); } } }); if (it.scope !== undefined && !it.head) n.prepend(scopeMark(it.scope)); m.append(n); });
    if (sheet) m.append(el('button', { class: 'ctx-item ctx-cancel', role: 'menuitem', type: 'button', text: menu.items && menu.items.length ? 'Cancel' : 'Close', onclick: closeCtx }));
    const f = m.querySelector('button'); f && f.focus();
  };
  const showAsk = (it) => {
    m.textContent = '';
    m.append(el('div', { class: 'ctx-ask' }, el('span', { text: it.ask }),
      el('div', { class: 'ctx-btns' }, el('button', { class: 'btn yes', type: 'button', text: it.yes, onclick: () => { closeCtx(); it.run(); } }), el('button', { class: 'btn no', type: 'button', text: 'No', onclick: closeCtx }))));
    place();
    const no = m.querySelector('.no'); no && no.focus();
  };
  if (sheet) document.body.append(el('div', { id: 'ctxScrim', class: 'ctx-scrim', onclick: closeCtx }));
  document.body.append(m); if (menu.confirm) showAsk(menu.confirm); else { showMain(); place(); }
  ctxAnchor = menu.anchor || null; if (ctxAnchor) ctxAnchor.setAttribute('aria-expanded', 'true');
  document.addEventListener('keydown', ctxKey, true);
  if (!sheet) { document.addEventListener('mousedown', ctxOutside, true); window.addEventListener('scroll', ctxScroll, true); }
}
// favorites sit at the top of the channel list and in the Favorites filter on Nodes
async function toggleFavorite(type, id) {
  try {
    const r = await post('/api/settings/favorites/toggle', { type, id });
    const list = type === 'channel' ? S.channels : S.contacts, item = list.find((x) => (type === 'channel' ? x.key : x.public_key) === id);
    if (item) item.favorite = r.favorite;
    renderLists(); toast(r.favorite ? 'Added to favorites' : 'Removed from favorites');
  } catch (e) { toast(`Could not change the favorite: ${e.message}`, true); }
}
// mute: a muted channel keeps its messages but shows no unread count and makes no mention alert
async function toggleMute(c) {
  try {
    const r = await post('/api/settings/muted-channels/toggle', { key: c.key });
    c.muted = r.muted; renderLists(); toast(r.muted ? `${c.name} muted` : `${c.name} unmuted`);
  } catch (e) { toast(`Could not change mute: ${e.message}`, true); }
}
// block: hides a sender (by name or public key) in the back end's message lists, search and unread counts; live messages are filtered here too
const blockedKeys = () => (S.settings.blocked_keys || []).map((k) => k.toLowerCase());
const blockedNames = () => S.settings.blocked_names || [];
const isBlocked = (m) => !m.outgoing && ((m.sender_key && blockedKeys().includes(m.sender_key.toLowerCase())) || (m.sender_name && blockedNames().includes(m.sender_name)));
async function toggleBlock(what, value) {
  try {
    const st = await post(`/api/settings/blocked-${what}s/toggle`, what === 'key' ? { key: value } : { name: value });
    S.settings.blocked_keys = st.blocked_keys; S.settings.blocked_names = st.blocked_names;
    const was = (what === 'key' ? blockedKeys().includes(value.toLowerCase()) : blockedNames().includes(value));
    toast(was ? `Blocked ${what === 'key' ? short(value) : value}` : `Unblocked ${what === 'key' ? short(value) : value}`);
    S.msgs = S.msgs.filter((m) => !isBlocked(m)); S.mentions = S.mentions.filter((m) => !isBlocked(m));
    const r = route();
    if (r.kind === 'channel' || r.kind === 'dm') { if ($('msgs')) renderMsgs(r.kind, false); } else if (r.kind === 'mentions') renderMentions();
    renderLists(); if (onPhone()) PH.blockChanged();
  } catch (e) { toast(`Could not change the block list: ${e.message}`, true); }
}
// every block goes through this question first
function confirmBlock(what, value, sender) {
  const byName = what === 'name';
  const body = el('div', { class: 'dlg-body' }, kv(byName ? 'Name' : 'Sender', byName ? value : sender),
    byName ? null : el('div', {}, el('div', { class: 'lbl', text: 'PUBLIC KEY' }), el('div', { style: 'font-family:ui-monospace,Menlo,monospace;font-size:12px;word-break:break-all', text: value })),
    el('div', { class: 'note', text: `${byName ? 'Everyone who uses this name is hidden' : 'This sender is hidden'}: their messages disappear from conversations and unread counts. You can unblock in Settings, on the Radio tab.` }));
  openDialog(byName ? 'Block this name?' : 'Block this key?', body, 'Block', async (close) => {
    close();
    const already = byName ? blockedNames().includes(value) : blockedKeys().includes(value.toLowerCase());   // the call toggles, so never repeat it
    if (!already) await toggleBlock(what, value);
  }, 'Cancel', true);
}
function senderMenu(ev, m, name) {
  const items = [];
  // block only: unblocking is done in Settings, Radio tab
  const nm = m.sender_name || name;
  if (nm && !blockedNames().includes(nm)) items.push({ text: `Block the name ${nm}\u2026`, run: () => confirmBlock('name', nm) });
  if (m.sender_key && !blockedKeys().includes(m.sender_key.toLowerCase())) items.push({ text: `Block key ${short(m.sender_key)}`, run: () => confirmBlock('key', m.sender_key, name) });
  if (items.length) { ev.preventDefault(); openCtx(ev.clientX, ev.clientY, { name, items }); }
}
function setHidden(key, hide) {
  if (hide) S.hiddenCh.add(key); else S.hiddenCh.delete(key);
  store.set('hidden-channels', [...S.hiddenCh]);
  renderLists();
}
// ---------- adding and removing channels and contacts ----------
let toastTimer = null;
function toast(msg, bad) {
  const old = document.getElementById('toast'); if (old) old.remove();
  const t = el('div', { id: 'toast', class: `toast${bad ? ' bad' : ''}`, role: 'status', text: msg });
  document.body.append(t); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 5000);
}
// a small centred dialog; fields go in `body`, onSubmit may throw an Error whose message is shown in the dialog
// `danger`: the action button is red and Cancel has the focus, so Enter does not do the harmful thing
function openDialog(title, body, submitText, onSubmit, cancelText, danger) {
  const prev = document.activeElement;
  const err = el('div', { class: 'dlg-err', role: 'alert' });
  const submit = el('button', { class: `btn ${danger ? 'danger-outline' : 'primary'}`, type: 'submit', text: submitText });
  const cancel = el('button', { class: 'btn', type: 'button', text: cancelText || 'Cancel', onclick: () => close() });
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); if (prev && prev.focus) prev.focus(); };
  const form = el('form', { class: 'dlg-form', novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; submit.disabled = true;
    try { await onSubmit(close); } catch (x) { err.textContent = x.message || String(x); submit.disabled = false; }
  } }, body, err, el('div', { class: 'dlg-btns' }, cancel, submit));
  const back = el('div', { class: 'dlg-back', onmousedown: (e) => { if (e.target === back) close(); } },
    el('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, el('h2', { text: title }), form));
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  document.body.append(back);
  const first = danger ? cancel : onPhone() ? null : form.querySelector('input'); first && first.focus();   // a phone's keyboard waits for a tap on a field
  return close;
}
const field = (label, input, hint) => el('label', { class: 'fld' }, el('span', { class: 'lbl', text: label }), input, hint ? el('span', { class: 'hint', text: hint }) : null);
function upsert(list, item, k) { const i = list.findIndex((x) => x[k] === item[k]); if (i >= 0) list[i] = item; else list.push(item); }

// MeshCore share links (docs.meshcore.io/qr_codes): meshcore://channel/add?name=&secret= and meshcore://contact/add?name=&public_key=&type=
function parseMeshLink(text) {
  const m = String(text || '').trim().match(/^meshcore:\/\/(channel|contact)\/add\?(.+)$/i);
  if (!m) return null;
  const q = new URLSearchParams(m[2]);
  if (m[1].toLowerCase() === 'channel') return { kind: 'channel', name: (q.get('name') || '').trim(), key: (q.get('secret') || '').trim() };
  return { kind: 'contact', name: (q.get('name') || '').trim(), key: (q.get('public_key') || '').trim(), type: Number(q.get('type') || 1) };
}
const channelLink = (c) => `meshcore://channel/add?name=${encodeURIComponent(c.name)}&secret=${c.key.toLowerCase()}`;
function copyText(text, input) {
  try { if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text); return true; } } catch (e) { /* fall through */ }
  try { input.focus(); input.select(); return document.execCommand('copy'); } catch (e) { return false; }
}
function shareChannelDialog(c) {
  const link = channelLink(c);
  const input = el('input', { type: 'text', readonly: true, value: link, 'aria-label': 'Invite link', onfocus: (e) => e.target.select() });
  const body = el('div', { class: 'dlg-body' },
    field('Invite link', input, c.is_hashtag
      ? `${c.name} is a public hashtag channel: anyone can join it just by typing its name.`
      : 'Anyone who gets this link can read and post in the channel. Send it only to people you want in.'),
    el('div', { class: 'hint', text: 'They paste it into Add a channel here, or open it in the MeshCore app.' }));
  openDialog(`Invite to ${c.name}`, body, 'Copy link', async (close) => {
    if (copyText(link, input)) { close(); toast('Invite link copied'); } else { input.focus(); input.select(); throw new Error('Could not copy by itself. The link is selected: press Ctrl+C (Cmd+C on a Mac).'); }
  }, 'Close');
  setTimeout(() => input.select(), 30);
}

function addChannelDialog() {
  let mode = 'hashtag';
  const name = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'weather', 'aria-label': 'Channel name', maxlength: 31 });
  const key = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: '32 hex characters', 'aria-label': 'Channel key', maxlength: 32 });
  const gen = el('button', { class: 'btn small', type: 'button', text: 'Make a random key', onclick: () => { key.value = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase(); } });
  const hint = el('div', { class: 'hint' });
  const link = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'meshcore://channel/add?name=…', 'aria-label': 'Paste an invite link' });
  const linkNote = el('span', { class: 'hint' });
  const applyLink = (v) => {
    const p = parseMeshLink(v); linkNote.className = 'hint'; if (!p) { linkNote.textContent = v.trim() ? 'That is not a MeshCore invite link.' : ''; return false; }
    if (p.kind !== 'channel') { linkNote.textContent = 'That is a contact link. Use Add a contact for it.'; linkNote.className = 'hint bad'; return false; }
    if (p.name.startsWith('#')) { mode = 'hashtag'; name.value = p.name.slice(1); key.value = ''; } else { mode = 'private'; name.value = p.name; key.value = p.key.toUpperCase(); }
    link.value = ''; linkNote.textContent = `Filled in from the link: ${p.name}. Check it and click Add channel.`; draw(); return true;
  };
  link.addEventListener('input', () => applyLink(link.value));
  const keyRow = el('div', { class: 'fld' }, el('span', { class: 'lbl', text: 'Key' }), el('div', { class: 'row-inline' }, key, gen), el('span', { class: 'hint', text: 'Everyone who should read the channel needs the same key.' }));
  const seg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Channel type' });
  const modes = [['hashtag', 'Public hashtag'], ['private', 'Private (with a key)']];
  const draw = () => {
    seg.textContent = '';
    modes.forEach(([k, l]) => seg.append(el('button', { class: k === mode ? 'on' : '', type: 'button', role: 'radio', 'aria-checked': String(k === mode), text: l, onclick: () => { mode = k; draw(); } })));
    keyRow.style.display = mode === 'private' ? '' : 'none';
    name.placeholder = mode === 'hashtag' ? 'weather' : 'Family';
    const n = name.value.trim().replace(/^#+/, '').toLowerCase();
    hint.textContent = mode === 'hashtag'
      ? `Joins #${n || 'name'}. Anyone who types the same name is in the same channel, so do not use it for anything private.`
      : 'A private channel is only readable with its key.';
  };
  name.addEventListener('input', () => { if (/^meshcore:/i.test(name.value) && applyLink(name.value)) return; draw(); });
  key.addEventListener('input', () => { if (/^meshcore:/i.test(key.value)) { const v = key.value; key.value = ''; applyLink(v); } });
  const body = el('div', { class: 'dlg-body' }, field('Paste an invite link', link), linkNote, seg, field('Name', name), hint, keyRow);
  draw();
  openDialog('Add a channel', body, 'Add channel', async (close) => {
    let nm = name.value.trim(), req;
    if (mode === 'hashtag') {
      nm = nm.replace(/^#+/, '').toLowerCase();
      if (!/^[a-z0-9-]{1,30}$/.test(nm)) throw new Error('Use letters, numbers and dashes only, with no spaces.');
      req = { name: `#${nm}` };
    } else {
      if (!nm || nm.startsWith('#')) throw new Error('Give the channel a name that does not start with #.');
      if (!/^[0-9a-fA-F]{32}$/.test(key.value.trim())) throw new Error('The key must be exactly 32 hex characters (0-9, A-F).');
      req = { name: nm, key: key.value.trim().toUpperCase() };
    }
    const ch = await post('/api/channels', req);
    upsert(S.channels, ch, 'key');
    if (S.hiddenCh.has(ch.key)) setHidden(ch.key, false);
    close(); renderLists(); go(`#/channel/${ch.key}`);
    toast(`Channel ${ch.name} added`);
  });
}

function addContactDialog(pre) {
  pre = pre || {};
  const key = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: '64 hex characters', 'aria-label': 'Public key', value: pre.key || '' });
  const name = el('input', { type: 'text', autocomplete: 'off', placeholder: 'Optional, shown in the lists', 'aria-label': 'Name', maxlength: 32, value: pre.name || '' });
  const type = el('select', { 'aria-label': 'Type' }, el('option', { value: '1', text: 'Person' }), el('option', { value: '2', text: 'Repeater' }), el('option', { value: '3', text: 'Room' }));
  const hist = el('input', { type: 'checkbox', checked: true });
  if (pre.type) type.value = String(pre.type);
  const access = el('select', { 'aria-label': 'Access' }, el('option', { value: 'none', text: 'Just watching (no login)' }), el('option', { value: 'guest', text: 'Guest login' }), el('option', { value: 'admin', text: 'Admin login (my repeater)' }));
  const pw = el('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Password', 'aria-label': 'Repeater password' });
  const accHint = el('span', { class: 'hint' });
  const accessBox = el('div', { class: 'dlg-body' }, field('Access', access, ''), field('Password', pw, ''), accHint);
  const drawAccess = () => {
    accessBox.style.display = type.value === '2' ? '' : 'none';
    pw.parentNode.style.display = access.value === 'none' ? 'none' : '';
    accHint.textContent = access.value === 'admin' ? 'The admin password of the repeater. It is kept on the back end only and is never shown again.'
      : access.value === 'guest' ? 'The guest password, or leave it blank if the repeater has none. Guests can read status and telemetry but cannot change anything.' : 'No password is stored; you only see what any listener can.';
  };
  type.addEventListener('change', drawAccess); access.addEventListener('change', drawAccess);
  // repeaters your radio already hears close by (adverts seen within N hops), so your own local repeater is one click
  let nearby = null;
  if (pre.type === 2) {
    const hops = el('select', { 'aria-label': 'How far away' }, [['0', 'directly'], ['1', 'within 1 hop'], ['2', 'within 2 hops'], ['3', 'within 3 hops']].map(([v, l]) => el('option', { value: v, text: l, selected: v === '1' })));
    const list = el('div', { class: 'nearlist', role: 'listbox', 'aria-label': 'Nearby repeaters' });
    let chosen = null;
    const pick = (r) => { chosen = r.public_key; key.value = r.public_key; name.value = r.name || ''; type.value = '2'; if (r.saved_login && r.saved_login !== 'none') access.value = r.saved_login; drawAccess(); load.draw(); };
    const load = { items: [], draw() {
      list.textContent = '';
      if (load.err) { list.append(el('div', { class: 'note', text: load.err })); return; }
      if (!load.items) { list.append(el('div', { class: 'note', text: 'Looking\u2026' })); return; }
      if (!load.items.length) { list.append(el('div', { class: 'note', text: `No repeater heard ${hops.value === '0' ? 'directly' : `within ${hops.value} hop${hops.value === '1' ? '' : 's'}`} in the last 30 days.` })); return; }
      load.items.forEach((r) => list.append(el('button', { class: `near${chosen === r.public_key ? ' on' : ''}`, type: 'button', role: 'option', 'aria-selected': String(chosen === r.public_key), onclick: () => pick(r) },
        el('span', { class: 'nm', text: r.name || short(r.public_key) }),
        el('span', { class: `chip${r.hops === 0 ? ' ok' : ''}`, text: r.hops === 0 ? 'direct' : `${r.hops} hop${r.hops === 1 ? '' : 's'}` }),
        r.saved_login && r.saved_login !== 'none' ? el('span', { class: 'chip', text: `${r.saved_login} login saved` }) : null,
        el('span', { class: 't', text: r.last_heard ? ago(r.last_heard).replace(' ago', '') : '' }))));
    } };
    const refresh = async () => {
      load.items = null; load.err = null; load.draw();
      try { load.items = await get(`/api/contacts/nearby-repeaters?max_hops=${hops.value}&days=30`); } catch (e) { load.err = 'Could not load the nearby list from the back end. You can still paste a key below.'; }
      load.draw();
    };
    hops.addEventListener('change', refresh);
    nearby = el('div', { class: 'fld' }, el('div', { class: 'near-head' }, el('span', { class: 'lbl', text: 'Repeaters your radio hears' }), hops), list,
      el('span', { class: 'hint', text: 'Click one to fill in the form below. A repeater heard directly is usually one you manage yourself.' }));
    setTimeout(refresh, 0);
  }
  const link = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'meshcore://contact/add?name=…', 'aria-label': 'Paste a contact link' });
  const linkNote = el('span', { class: 'hint' });
  const applyLink = (v) => {
    const p = parseMeshLink(v); linkNote.className = 'hint'; if (!p) { linkNote.textContent = v.trim() ? 'That is not a MeshCore contact link.' : ''; return false; }
    if (p.kind !== 'contact') { linkNote.textContent = 'That is a channel link. Use Add a channel for it.'; linkNote.className = 'hint bad'; return false; }
    if (![1, 2, 3].includes(p.type)) { linkNote.textContent = 'Sensors cannot be added here yet.'; linkNote.className = 'hint bad'; return false; }
    key.value = p.key.toLowerCase(); if (p.name) name.value = p.name; type.value = String(p.type); drawAccess();
    link.value = ''; linkNote.textContent = `Filled in from the link${p.name ? `: ${p.name}` : ''}. Check it and click Add contact.`; return true;
  };
  link.addEventListener('input', () => applyLink(link.value));
  key.addEventListener('input', () => { if (/^meshcore:/i.test(key.value)) { const v = key.value; key.value = ''; applyLink(v); } });
  const body = el('div', { class: 'dlg-body' },
    nearby,
    field('Paste a contact link', link), linkNote,
    field('Public key', key, 'Paste the 64-character key of the person or node.'), field('Name', name), field('Type', type), accessBox,
    el('label', { class: 'chk' }, hist, el('span', { text: 'Look through earlier traffic for messages from this key' })));
  drawAccess();
  openDialog(pre.type === 2 ? 'Add a repeater' : 'Add a contact', body, pre.type === 2 ? 'Add repeater' : 'Add contact', async (close) => {
    const k = key.value.replace(/[\s:]/g, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(k)) throw new Error('The public key must be exactly 64 hex characters (0-9, a-f).');
    const c = await post('/api/contacts', { public_key: k, name: name.value.trim() || null, type: Number(type.value), try_historical: hist.checked });
    upsert(S.contacts, c, 'public_key');
    let note = '';
    if (c.type === 2 && access.value !== 'none') {
      if (access.value === 'admin' && !pw.value) { /* the contact exists now; ask for the password again */ close(); renderLists(); go(`#/repeater/${c.public_key}`); toast(`Repeater added, but no password was entered. Use Set login in ${onPhone() ? 'its \u22EF menu' : 'the \u22EF menu of its details panel'}.`, true); return; }
      try { await saveCreds(c.public_key, access.value, pw.value); note = ` with a ${access.value} login`; } catch (e) { note = ` (login not saved: ${e.message})`; }
    }
    close(); renderLists();
    if (c.type === 2) go(`#/repeater/${c.public_key}`); else if (c.type === 1) go(`#/dm/${c.public_key}`); else { S.nodeSel = c.public_key; if (narrow.matches) go(`#/nodes/${c.public_key}`); else if (location.hash === '#/nodes') render(); else go('#/nodes'); }
    toast(`${c.name || short(c.public_key)} added${note}`);
  });
}

// ---------- saved repeater logins (the back end keeps the password; it is never sent back) ----------
async function putJson(path, body, method) {
  const r = await meshFetch(C.api + path, { method: method || 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { let why = ''; try { const j = await r.json(); why = typeof j.detail === 'string' ? j.detail : ''; } catch (e) { /* no detail */ } throw new Error(why || `the server answered ${r.status}`); }
  return r.json();
}
async function saveCreds(key, role, password) { await putJson(`/api/contacts/${encodeURIComponent(key)}/repeater/credentials`, { role, password }); S.creds[key] = role; }
async function loginSaved(key) {
  const r = await post(`/api/contacts/${encodeURIComponent(key)}/repeater/login`, { use_saved: true });
  return r;
}
async function loginNow(key, btn) {
  const c = contactByKey(key), nm = (c && c.name) || short(key);
  if (btn) { btn.disabled = true; btn.textContent = 'Logging in…'; }
  try { const r = await loginSaved(key); toast(r.authenticated ? `Logged in to ${nm} as ${S.creds[key] || 'guest'}` : `${nm} did not accept the login. Check the password.`, !r.authenticated); }
  catch (e) { toast(`Login to ${nm} failed: ${e.message}`, true); }
  if (btn) { btn.disabled = false; btn.textContent = 'Log in now'; }
}
// a password input with an eye button beside it: hidden until you ask to see it
function withEye(input) {
  const eye = el('button', { class: 'btn eye', type: 'button' });
  const draw = (show) => {
    input.type = show ? 'text' : 'password';
    eye.setAttribute('aria-pressed', String(show)); eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); eye.title = show ? 'Hide password' : 'Show password';
    eye.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>${show ? '<path d="M4 4l16 16"/>' : ''}</svg>`;
  };
  eye.addEventListener('click', () => { draw(input.type === 'password'); input.focus(); });
  draw(false);
  return el('div', { class: 'row-inline' }, input, eye);
}
function setLoginDialog(key) {
  const c = contactByKey(key), nm = (c && c.name) || short(key);
  const role = el('select', { 'aria-label': 'Access' }, el('option', { value: 'admin', text: 'Admin (my repeater)' }), el('option', { value: 'guest', text: 'Guest' }));
  if (S.creds[key]) role.value = S.creds[key];
  const pw = el('input', { type: 'password', autocomplete: 'new-password', autocapitalize: 'none', spellcheck: 'false', placeholder: 'Password', 'aria-label': 'Repeater password', maxlength: 64 });
  const hint = el('span', { class: 'hint' });
  const draw = () => { hint.textContent = role.value === 'admin' ? 'The admin password. It is kept on the back end only and is never shown again.' : 'The guest password, or blank if the repeater has none. Guests can read status and telemetry only.'; };
  role.addEventListener('change', draw); draw();
  openDialog(`Login for ${nm}`, el('div', { class: 'dlg-body' }, field('Access', role), field('Password', withEye(pw), ''), hint), 'Save and log in', async (close) => {
    if (role.value === 'admin' && !pw.value) throw new Error('Enter the admin password.');
    // log in with what was typed first, and keep it only when the repeater accepts it
    let r;
    try { r = await post(`/api/contacts/${encodeURIComponent(key)}/repeater/login`, { password: pw.value }); }
    catch (e) { throw new Error(`Could not log in: ${e.message}. Nothing was saved.`); }
    if (!r.authenticated) throw new Error(r.status === 'timeout' ? 'No answer from the repeater (wrong password, or out of range). Nothing was saved.' : 'The repeater did not accept this password. Nothing was saved.');
    await saveCreds(key, role.value, pw.value);
    close(); renderLists(); if (route().kind === 'nodes') renderNodes(); else if (route().kind === 'repeater') openRepeater(key);
    toast(`Logged in as ${role.value}. Login saved.`);
  });
}
const LOCK_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const ROLE_NAME = { admin: 'Admin', guest: 'Guest' };
// the small mark in the panel header that a login is saved for this repeater
function loginBadge(c) {
  const role = c.type === 2 && S.creds[c.public_key];
  if (!role) return null;
  const b = el('span', { class: 'lock on', title: 'Saved login' });
  b.innerHTML = LOCK_ICON; b.append(ROLE_NAME[role] || role);
  return b;
}
async function forgetLogin(key) {
  try { await del(`/api/contacts/${encodeURIComponent(key)}/repeater/credentials`); delete S.creds[key]; renderLists(); if (route().kind === 'nodes') renderNodes(); else openRepeater(key); toast('Saved login removed'); }
  catch (e) { toast(`Could not remove it: ${e.message}`, true); }
}
// the menu in the panel header: the saved login and its actions (repeaters), then removing the node, which always asks first
function nodeMenuItems(c) {
  const key = c.public_key, role = S.creds[key], items = [];
  if (c.type === 2) {
    items.push({ head: `Saved login: ${ROLE_NAME[role] || 'None'}` });
    if (role) items.push({ text: 'Log in now', run: () => { toast('Logging in\u2026'); loginNow(key); } });
    items.push({ text: role ? 'Change login\u2026' : 'Set login\u2026', run: () => setLoginDialog(key) });
    if (role) items.push({ text: 'Forget saved login', ask: 'Remove the saved password?', yes: 'Yes, forget it', run: () => forgetLogin(key) });
  }
  items.push({ text: 'Remove contact', danger: true, sep: c.type === 2, ask: `Remove ${c.name || short(key)}? It also leaves the radio, and stays removed until you add it again.`, yes: 'Yes, remove', run: () => deleteContact(c) });
  return items;
}
function nodeMenuBtn(c) {
  const b = el('button', { class: 'btn icon-btn panel-menu', type: 'button', 'aria-label': `Actions for ${c.name || short(c.public_key)}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', text: '\u22EF',
    onclick: () => { if (ctxAnchor === b) { closeCtx(); return; } const r = b.getBoundingClientRect(); openCtx(r.right, r.bottom + 4, { anchor: b, alignRight: true, items: nodeMenuItems(c) }); } });
  return b;
}

async function deleteChannel(c) {
  try {
    await del(`/api/channels/${encodeURIComponent(c.key)}`);
    S.channels = S.channels.filter((x) => x.key !== c.key);
    if (route().kind === 'channel' && route().key === c.key) go(onPhone() ? '#/chats' : '#/');
    renderLists(); toast(`Channel ${c.name} deleted`);
  } catch (e) { toast(`Could not delete ${c.name}: ${e.message}`, true); }
}
async function deleteContact(c) {
  const nm = c.name || short(c.public_key);
  try {
    await del(`/api/contacts/${encodeURIComponent(c.public_key)}`);
    S.contacts = S.contacts.filter((x) => x.public_key !== c.public_key);
    if (S.nodeSel === c.public_key) S.nodeSel = null;
    const r = route(); if (['dm', 'repeater', 'nodes'].includes(r.kind) && r.key === c.public_key) { if (onPhone()) PH.leave(c.public_key); else go('#/nodes'); }
    renderLists(); if (route().kind === 'nodes') renderNodes(); toast(`${nm} removed`);
  } catch (e) { toast(`Could not remove ${nm}: ${e.message}`, true); }
}
async function bulkDelete(keys) {
  try {
    const r = await post('/api/contacts/bulk-delete', { public_keys: keys });
    const gone = new Set(keys);
    S.contacts = S.contacts.filter((x) => !gone.has(x.public_key));
    if (gone.has(S.nodeSel)) S.nodeSel = null;
    S.bulk = null; renderLists(); renderNodes(); toast(`${r.deleted} contact${r.deleted === 1 ? '' : 's'} removed`);
  } catch (e) { toast(`Could not remove the contacts: ${e.message}`, true); }
}
// ---------- contact tools: route, path discovery, routing override, trace, contact link ----------
const contactLink = (c) => `meshcore://contact/add?name=${encodeURIComponent(c.name || '')}&public_key=${c.public_key.toLowerCase()}&type=${c.type || 1}`;
function hops(path, mode) {   // hex path -> hop ids, 1 to 3 bytes each
  const w = ((mode == null || mode < 0 ? 0 : mode) + 1) * 2, out = [];
  for (let i = 0; i < (path || '').length; i += w) out.push(path.slice(i, i + w));
  return out;
}
function routeDetail(c) {
  const r = c.effective_route, src = { override: 'set by you', direct: 'learned', flood: 'default' }[c.effective_route_source] || '';
  if (!r || r.path_len == null || r.path_len < 0) return [kv('Route', 'flood'), kv('Route source', src)];
  const h = hops(r.path, r.path_hash_mode);
  return [kv('Route', routeText(c)), h.length ? kv('Hops', h.join(' \u2192 ')) : null, kv('Route source', src)];
}
// tool results are kept per contact, so a live update that redraws the panel does not wipe them
function drawToolOut(out, res) {
  out.textContent = '';
  if (!res) { out.className = 'note'; return; }
  out.className = res.bad ? 'note bad' : res.busy ? 'note' : 'tool-out';
  out.append(...res.lines.map((l) => (Array.isArray(l) ? kv(l[0], l[1]) : el('div', { class: res.bad || res.busy ? '' : 'note', text: l }))));
}
async function runTool(c, out, label, path, show) {
  const key = c.public_key;
  S.toolRes[key] = { busy: true, lines: [`${label}\u2026 this can take up to 15 seconds.`] }; drawToolOut(out, S.toolRes[key]);
  try { const r = await post(`/api/contacts/${encodeURIComponent(key)}/${path}`); S.toolRes[key] = { lines: show(r) }; }
  catch (e) { S.toolRes[key] = { bad: true, lines: [`${label} failed: ${e.message}`] }; }
  const live = document.querySelector(`[data-tool-out="${key}"]`); if (live) drawToolOut(live, S.toolRes[key]);
}
function routingDialog(c) {
  const cur = c.route_override_len == null ? 'auto' : c.route_override_len === -1 ? 'flood' : c.route_override_len === 0 ? 'direct' : 'hops';
  const sel = el('select', { 'aria-label': 'Routing' }, [['auto', 'Automatic (no override)'], ['flood', 'Always flood'], ['direct', 'Always direct'], ['hops', 'Fixed hops']].map(([v, l]) => el('option', { value: v, text: l, selected: v === cur })));
  const hopsIn = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'a1,b2,c3', value: cur === 'hops' ? hops(c.route_override_path, c.route_override_hash_mode).join(',') : '', 'aria-label': 'Hop ids' });
  const hopsFld = field('Hops', hopsIn, 'Repeater ids in order, comma separated, all the same length: 1, 2 or 3 bytes (2, 4 or 6 hex characters).');
  const sync = () => { hopsFld.style.display = sel.value === 'hops' ? '' : 'none'; }; sel.addEventListener('change', sync); sync();
  openDialog(`Routing for ${c.name || short(c.public_key)}`, el('div', { class: 'dlg-body' }, field('Route to this contact', sel), hopsFld), 'Save', async (close) => {
    const route = { auto: '', flood: '-1', direct: '0', hops: hopsIn.value.replace(/\s+/g, '') }[sel.value];
    if (sel.value === 'hops' && !route) throw new Error('Enter at least one hop.');
    await post(`/api/contacts/${encodeURIComponent(c.public_key)}/routing-override`, { route });
    close(); toast('Routing saved');
  });
}
const discoverTool = (c, out) => runTool(c, out, 'Path discovery', 'path-discovery', (r) => [['Out', r.forward_path.path_len ? hops(r.forward_path.path, r.forward_path.path_hash_mode).join(' \u2192 ') : 'direct'], ['Back', r.return_path.path_len ? hops(r.return_path.path, r.return_path.path_hash_mode).join(' \u2192 ') : 'direct'], 'The learned route is saved on the contact.']);
const traceTool = (c, out) => runTool(c, out, 'Trace', 'trace', (r) => [['Heard us at', r.remote_snr == null ? '-' : `${r.remote_snr} dB`], ['We heard it at', r.local_snr == null ? '-' : `${r.local_snr} dB`], ['Hops', String(r.path_len)]]);
// `link` is a hidden field that is shown, selected, when the browser will not copy by itself
function copyContact(c, link) {
  if (copyText(contactLink(c), link)) toast('Contact link copied'); else { link.style.display = ''; link.focus(); link.select(); toast(onPhone() ? 'The link is selected: copy it from there' : 'Press Cmd+C / Ctrl+C to copy the selected link'); }
}
function contactTools(c) {
  const out = el('div', { class: 'note', 'aria-live': 'polite', 'data-tool-out': c.public_key }); drawToolOut(out, S.toolRes[c.public_key]);
  const btn = (text, run) => el('button', { class: 'btn', type: 'button', text, onclick: run });
  const link = el('input', { type: 'text', readonly: true, value: contactLink(c) });
  return el('div', { style: 'display:flex;flex-direction:column;gap:8px' }, el('div', { class: 'lbl', text: 'ROUTE TOOLS' }),
    el('div', { class: 'tool-btns' },
      btn('Discover path', () => discoverTool(c, out)),
      btn('Trace', () => traceTool(c, out)),
      btn('Routing\u2026', () => routingDialog(c)),
      btn('Copy contact link', () => copyContact(c, link))),
    out, Object.assign(link, { style: 'display:none' }));
}
// a button that turns into a Yes / No question in place
function confirmBtn(label, ask, yes, run) {
  const box = el('div', { class: 'confirm' });
  const show = () => { box.textContent = ''; box.append(el('button', { class: 'btn danger-outline', type: 'button', text: label, onclick: askIt })); };
  const askIt = () => { box.textContent = ''; box.append(el('span', { text: ask }), el('div', { class: 'ctx-btns' }, el('button', { class: 'btn yes', type: 'button', text: yes, onclick: run }), el('button', { class: 'btn no', type: 'button', text: 'No', onclick: show }))); box.querySelector('.no').focus(); };
  show(); return box;
}
const DM_STEP = 20, REPEATERS_FIRST = 5;
// repeaters and rooms with a saved login, plus the roof repeater
function myRepeaters(rf) {
  const rank = (c) => [c === rf ? 0 : 1, c.favorite ? 0 : 1, -(c.last_seen || 0)];
  return [rf, ...S.contacts.filter((c) => S.creds[c.public_key] && (!rf || c.public_key !== rf.public_key))].filter(Boolean)
    .sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
}
// channels: favorites first, then newest activity; hidden ones are listed in Settings (the open one and search hits stay visible).
// direct messages: favorites and the last few days (C.dmHideDays); older ones come 20 at a time, search finds them all
function chatLists(q) {
  const r = route(), match = (n) => !q || String(n || '').toLowerCase().includes(q);
  const all = S.channels.filter((c) => match(c.name)).sort((a, b) => (b.favorite - a.favorite) || (lastTime('channel', b.key) - lastTime('channel', a.key)));
  const openCh = (c) => r.kind === 'channel' && r.key === c.key;
  const shown = all.filter((c) => !S.hiddenCh.has(c.key) || openCh(c)), hidden = all.filter((c) => S.hiddenCh.has(c.key));
  const dmAll = S.contacts.filter((c) => (lastTime('dm', c.public_key) || (r.kind === 'dm' && r.key === c.public_key)) && match(c.name)).sort((a, b) => lastTime('dm', b.public_key) - lastTime('dm', a.public_key));
  const cutoff = Date.now() / 1000 - C.dmHideDays * 86400;
  const recent = dmAll.filter((c) => c.favorite || lastTime('dm', c.public_key) >= cutoff || unread('dm', c.public_key) || (r.kind === 'dm' && r.key === c.public_key));
  return { shown, hidden, openCh, recent, old: dmAll.filter((c) => !recent.includes(c)) };
}
const channelMenuItems = (c) => [{ text: c.favorite ? 'Remove from favorites' : 'Add to favorites', run: () => toggleFavorite('channel', c.key) }, { text: c.muted ? 'Unmute channel' : 'Mute channel', run: () => toggleMute(c) },
  { id: 'hide', text: 'Hide channel', ask: `Hide ${c.name}?`, yes: 'Yes, hide it', run: () => setHidden(c.key, true) },
  { text: 'Invite link…', run: () => shareChannelDialog(c) },
  ...(c.name === 'Public' ? [] : [{ text: 'Delete channel', danger: true, ask: `Delete ${c.name}?`, yes: 'Yes, delete it', run: () => deleteChannel(c) }])];
const dmMenuItems = (c) => [{ text: c.favorite ? 'Remove from favorites' : 'Add to favorites', run: () => toggleFavorite('contact', c.public_key) }, { text: 'Remove contact', danger: true, ask: `Remove ${c.name || short(c.public_key)}? It also leaves the radio, and stays removed until you add it again.`, yes: 'Yes, remove', run: () => deleteContact(c) }];
function renderLists() {
  const box = $('lists'); if (!box) return;
  updateTitle(); iconBadge();
  if (onPhone()) { PH.renderLists(box); return; }
  const r = route(), q = S.q, match = (n) => !q || String(n || '').toLowerCase().includes(q);
  const fold = S.fold;
  const section = (key, title, count, add) => {
    const b = el('button', { class: 'sec fold', type: 'button', 'aria-expanded': String(!fold[key]),
      onclick: () => { fold[key] = !fold[key]; store.set('fold', fold); renderLists(); } },
      el('span', { class: 'chev', 'aria-hidden': 'true', text: fold[key] ? '▸' : '▾' }), el('span', { text: title }), count != null ? el('span', { class: 'cnt', text: String(count) }) : null);
    return add ? el('div', { class: 'sec-row' }, b, el('button', { class: 'add-btn', type: 'button', title: add.title, 'aria-label': add.title, text: '+', onclick: add.run })) : b;
  };
  box.textContent = '';

  const { shown, hidden, openCh, recent, old } = chatLists(q);
  const mu = mentionsUnread(), ma = activeMentions().length;   // red only for mentions you have not looked at yet; opening the page clears it
  box.append(rowEl({ href: '#/mentions', name: '@Mentions', on: r.kind === 'mentions', unread: mu, alert: mu > 0, time: mu || !ma ? '' : String(ma) }));
  box.append(section('ch', 'CHANNELS', shown.length, { title: 'Add a channel', run: addChannelDialog }));
  if (!fold.ch) {
    shown.forEach((c) => box.append(rowEl({ href: `#/channel/${c.key}`, name: c.name, on: openCh(c), unread: c.muted ? 0 : unread('channel', c.key),
      time: lastTime('channel', c.key) ? ago(lastTime('channel', c.key)).replace(' ago', '') : '',
      fav: c.favorite, muted: c.muted,
      menu: { name: c.name, items: channelMenuItems(c) } })));
    if (!shown.length && !(q && hidden.length)) box.append(el('div', { class: 'note', style: 'padding:4px 10px', text: q ? 'No channel matches' : 'All channels are hidden (see Settings)' }));
    if (q) hidden.forEach((c) => box.append(rowEl({ href: `#/channel/${c.key}`, name: c.name, dim: true, on: openCh(c), unread: unread('channel', c.key),
      action: { title: `Show ${c.name} in the list again`, text: 'Show', always: true, run: () => setHidden(c.key, false) } })));
  }

  const dmRow = (c, dim) => rowEl({ href: `#/dm/${c.public_key}`, name: c.name || short(c.public_key), av: colorFor(c.name), ini: initial(c.name), dim,
    on: r.kind === 'dm' && r.key === c.public_key, unread: unread('dm', c.public_key), time: lastTime('dm', c.public_key) ? ago(lastTime('dm', c.public_key)).replace(' ago', '') : 'new',
    fav: c.favorite,
    menu: { name: c.name || short(c.public_key), items: dmMenuItems(c) } });
  box.append(section('dm', 'DIRECT MESSAGES', recent.length, { title: 'Add a contact', run: () => addContactDialog() }));
  if (!fold.dm) {
    recent.forEach((c) => box.append(dmRow(c, false)));
    if (!recent.length && !q) box.append(el('div', { class: 'note', style: 'padding:4px 10px', text: `Nothing in the last ${C.dmHideDays} days` }));
    if (old.length) {
      if (q) old.forEach((c) => box.append(dmRow(c, true)));
      else {
        const open = Math.min(S.olderShown, old.length), left = old.length - open, next = Math.min(DM_STEP, left);
        old.slice(0, open).forEach((c) => box.append(dmRow(c, true)));
        const older = (text, run) => el('button', { class: 'more', type: 'button', text, onclick: () => { run(); renderLists(); } });
        if (left) box.append(older(next < left ? `Show ${next}${open ? ' more' : ''} of ${left} older conversations` : `Show ${left}${open ? ' more' : ''} older conversation${left === 1 ? '' : 's'}`, () => { S.olderShown = open + DM_STEP; }));
        if (open) box.append(older('Hide older conversations', () => { S.olderShown = 0; }));
      }
    }
  }

  // my repeaters: the roof one, then favorites, then the most recently heard; a few at first
  const rf = roof(), mine = myRepeaters(rf);
  box.append(section('rp', 'MY REPEATERS', mine.length, { title: 'Add a repeater', run: () => addContactDialog({ type: 2 }) }));
  if (!fold.rp) {
    const found = mine.filter((c) => match(c.name));
    const first = S.allReps || q ? found : found.filter((c, i) => i < REPEATERS_FIRST || (['repeater', 'roof'].includes(r.kind) && c.public_key === (r.key || (rf && rf.public_key))));
    first.forEach((c) => box.append(rowEl({ href: rf && c.public_key === rf.public_key ? '#/roof' : `#/repeater/${c.public_key}`, name: c.name || short(c.public_key),
      on: r.kind === 'repeater' && r.key === c.public_key || (rf && c.public_key === rf.public_key && r.kind === 'roof'),
      time: rf && c.public_key === rf.public_key && S.roofLast && S.roofLast.battery ? `${S.roofLast.battery.toFixed(2)} V` : (S.creds[c.public_key] === 'admin' ? '\uD83D\uDD12' : S.creds[c.public_key] || '') })));
    if (!mine.length) box.append(el('div', { class: 'note', style: 'padding:4px 10px', text: 'Add a repeater with the + button' }));
    if (!q && mine.length > REPEATERS_FIRST) box.append(el('button', { class: 'more', type: 'button', text: S.allReps ? 'Show fewer' : `Show all ${mine.length}`, onclick: () => { S.allReps = !S.allReps; renderLists(); } }));
  }
  const nav = $('nav'); nav.textContent = '';
  const nodes = S.contacts.length, reps = S.contacts.filter((c) => c.type === 2).length;
  nav.append(el('a', { class: `row${r.kind === 'nodes' ? ' on' : ''}`, href: '#/nodes' }, el('span', { class: 'name', text: 'Nodes' }), el('span', { class: 't', text: `${reps} repeaters · ${nodes - reps} others` })));
  nav.append(el('a', { class: `row${r.kind === 'settings' ? ' on' : ''}`, href: '#/settings' }, el('span', { class: 'name', text: 'Settings' })));
}

function head(title, sub, ...extra) {
  if (onPhone()) return PH.head(title, sub, extra);
  return el('div', { class: 'head' },
    el('button', { class: 'btn menu-btn', 'aria-label': 'Menu', text: '☰', onclick: () => document.body.classList.toggle('menu') }),
    el('div', { class: 'grow', style: 'min-width:0' }, typeof title === 'string' ? el('h1', { text: title }) : title, sub ? (typeof sub === 'string' ? el('div', { class: 'sub', text: sub }) : sub) : null), ...extra,
    infoToggleBtn());
}
// a panel-right icon: the right strip is filled while the panel is shown, an outline when it is folded away
function infoToggleBtn() {
  const b = el('button', { class: 'btn icon-btn info-toggle', type: 'button', onclick: toggleInfo });
  b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/><rect class="strip" x="15" y="4" width="6" height="16" rx="0" fill="currentColor" stroke="none"/></svg>';
  return b;
}
// the right-hand details panel can be folded away; the choice is remembered (and shared like the other settings)
function applyInfo() {
  const off = !!store.get('info-off', false);
  document.body.classList.toggle('info-off', off);
  document.querySelectorAll('.info-toggle').forEach((b) => { const t = off ? 'Show details' : 'Hide details'; b.setAttribute('aria-label', t); b.setAttribute('data-tip', t); b.setAttribute('aria-expanded', String(!off)); b.classList.toggle('off', off); });
}
function toggleInfo() { store.set('info-off', !store.get('info-off', false)); applyInfo(); }
function setMain(...nodes) { const m = $('main'); m.textContent = ''; m.append(...nodes.filter(Boolean)); document.body.classList.remove('menu'); applyInfo(); }
// a phone has no side panel: what would go there is drawn only on a details screen (#detail)
function setInfo(...nodes) { const i = onPhone() ? $('detail') : $('info'); if (!i) return; const top = onPhone() ? i.scrollTop : 0; i.textContent = ''; i.append(...nodes.filter(Boolean)); if (top) i.scrollTop = top; }
// Signal in plain words. SNR (how far the signal stands above the noise) is the better guide for LoRa; with only a dBm reading, strength is used.
const TONES = { Excellent: 'var(--tone-best, #7ff0b0)', Good: 'var(--tone-good, #c8f07f)', Fair: 'var(--tone-fair, #ffb36b)', Weak: 'var(--tone-weak, #ff7b7b)' };
function sigRate(snr, rssi) {
  if (snr != null) return snr >= 10 ? 'Excellent' : snr >= 5 ? 'Good' : snr >= 0 ? 'Fair' : 'Weak';
  if (rssi != null) return rssi >= -80 ? 'Excellent' : rssi >= -95 ? 'Good' : rssi >= -108 ? 'Fair' : 'Weak';
  return null;
}
const tipLines = (snr, rssi) => [snr != null ? `SNR ${snr} dB` : '', rssi != null ? `${rssi} dBm` : ''].filter(Boolean).join('  \u00b7  ');
const sigTip = (snr, rssi) => [snr != null ? `SNR ${snr} dB (signal above the noise; 10 and up is excellent, 5 to 10 good, 0 to 5 fair, below 0 weak)` : '', rssi != null ? `${rssi} dBm (raw strength; closer to 0 is stronger)` : ''].filter(Boolean).join('\n');
// a coloured dot and word; the numbers are in the tooltip
function sigNode(snr, rssi, withNumbers) {
  const w = sigRate(snr, rssi); if (!w) return el('span', { text: '-' });
  return el('span', { class: 'sig', title: sigTip(snr, rssi), style: `color:${TONES[w]}` }, el('i', { style: `background:${TONES[w]}` }), el('b', { text: w }),
    withNumbers ? el('small', { text: [snr != null ? `SNR ${snr}` : '', rssi != null ? `${rssi} dBm` : ''].filter(Boolean).join(', ') }) : null);
}
const kvn = (k, node) => el('div', { class: 'kv' }, el('span', { text: k }), node);
const kv = (k, v) => el('div', { class: 'kv' }, el('span', { text: k }), el('span', { text: v }));

// ---------- chat ----------
function chip(text, cls) { return el('span', { class: `chip${cls ? ` ${cls}` : ''}`, text }); }
// Delivery status for a message you sent: a Sent chip, green with a check mark once a repeat was heard; the tooltip lists the repeaters that passed it on (the back end records every repeat the radio hears).
function hopName(pathHex, pathLen) {
  if (!pathHex || !pathLen) return null;
  const size = pathHex.length / 2 / pathLen, first = pathHex.slice(0, size * 2).toLowerCase();
  const hit = S.contacts.filter((c) => c.public_key.toLowerCase().startsWith(first) && c.type === 2);
  return hit.length === 1 ? hit[0].name : null;
}
function tipChip(text, cls, tip) { const c = chip(text, cls); c.classList.add('dtip'); c.setAttribute('data-tip', tip); c.tabIndex = 0; return c; }
const hopWord = (n) => (n === 0 ? 'direct' : `${n} hop${n === 1 ? '' : 's'}`);
// The radio hands a heard packet to the computer only up to 173 bytes, so repeats of a channel message can be reported only while "Name: text" is at most this long (same number in the back end).
const REPORTABLE_BYTES = 155;
const tooLongToReport = (m) => m.type === 'CHAN' && utf8Len(m.text) + (m.sender_name ? 0 : 2) > REPORTABLE_BYTES;
function sentChips(m) {
  const out = [], dm = m.type === 'PRIV', paths = m.paths || [];
  // one green "Sent"; the tooltip says who repeated it and over how many hops
  const lines = paths.map((p) => `${hopName(p.path, p.path_len) || 'a repeater'} \u00b7 ${p.path_len} hop${p.path_len === 1 ? '' : 's'}${sigRate(p.snr, p.rssi) ? ` \u00b7 ${sigRate(p.snr, p.rssi)}` : ''}`);
  const unseen = !paths.length && tooLongToReport(m);   // no repeat can ever show, so do not say "yet"
  const unseenTip = 'This message is too long for the radio to report repeats. It was sent; repeaters may still pass it on.';
  const tip = dm ? (m.acked > 0 ? 'Delivered: the contact confirmed it received this message' : 'Sent over the radio; no delivery confirmation yet')
    : lines.length ? `Repeated by:\n${lines.join('\n')}` : unseen ? 'Sent over the radio.' : 'Sent over the radio. No repeat heard yet.';
  const channel = dm ? null : S.channels.find((c) => c.key === m.conversation_key);
  const used = dm || m.sent_scope == null ? null : m.sent_scope;   // null: sent before the scope was recorded
  const scopeLine = dm ? '' : used === null ? `${scopeText(channel)} (the channel's current setting)\n` : `Sent with ${scopeWords(used)}\n`;
  // one chip, two states: plain "Sent" until it was heard repeated (channel) or confirmed by the contact (DM), then a green check mark
  const heard = dm ? m.acked > 0 : paths.length > 0;
  out.push(tipChip(heard ? (dm ? '\u2713 Delivered' : '\u2713 Sent') : 'Sent', heard ? 'ok' : '', scopeLine + tip));
  // next to it: how many times a channel message was heard repeated, or how many hops a delivered direct message took
  if (!dm && paths.length) out.push(tipChip(`heard ${paths.length}\u00d7`, '', `Repeats of this message your radio heard: ${paths.length}`));
  if (unseen) out.push(tipChip('repeats not shown', '', unseenTip));
  if (used !== null && (used || scopeOf(channel).name)) out.push(scopeTint(tipChip(used ? `scope #${bareScope(used)}` : 'no scope', 'scopechip', `Sent with ${scopeWords(used)}.`), bareScope(used)));
  const hops = m.delivery_hops;
  if (dm && heard && hops != null) out.push(tipChip(hopWord(hops), '', hops ? `Hops it took to reach the contact: ${hops}` : 'Reached the contact with no repeater in between'));
  return out;
}
function msgChips(m) {
  const out = [];
  if (m.outgoing) out.push(...sentChips(m));
  else {
    const p = m.paths && m.paths[0];
    if (m.region) out.push(scopeTint(chip(`scope ${m.region}`, 'scopechip'), m.region));   // the region the sender used, when the server can resolve it
    if (p && p.path_len != null) out.push(chip(hopWord(p.path_len)));
    if (p && (p.snr != null || p.rssi != null)) { const w = sigRate(p.snr, p.rssi); out.push(el('span', { class: 'chip sigchip dotonly', role: 'img', 'aria-label': `Signal ${w}`, tabindex: '0', 'data-tip': `Signal ${w}\n${tipLines(p.snr, p.rssi)}` }, el('i', { style: `background:${TONES[w]}` }))); }
  }
  return out;
}
function msgNode(m, prev, kind) {
  const cont = prev && prev.outgoing === m.outgoing && (prev.sender_name || prev.sender_key) === (m.sender_name || m.sender_key) && m.received_at - prev.received_at < 300 && dayKey(prev.received_at) === dayKey(m.received_at);
  const name = m.outgoing ? 'You' : (m.sender_name || (kind === 'dm' ? (contactByKey(m.conversation_key) || {}).name : '') || short(m.sender_key));
  // channel messages carry "Name: text" inside the text; the name is already shown above, so drop that prefix
  let text = m.text || '';
  const own = m.outgoing ? (S.radio && S.radio.name) : m.sender_name;
  if (own && text.startsWith(`${own}: `)) text = text.slice(own.length + 2);
  const body = el('div', { class: 'body' },
    cont ? null : el('div', { class: 'who' }, el('b', { text: name, class: m.outgoing ? '' : 'sender', title: m.outgoing ? '' : 'Click to block', onclick: m.outgoing ? null : (e) => senderMenu(e, m, name) }), el('span', { text: hm(m.received_at) })),
    el('div', { class: `bub${isMention(m) ? ' ment' : ''}`, text }),
    el('div', { class: 'chips' }, msgChips(m)));
  return el('div', { class: `m${m.outgoing ? ' out' : ''}${cont ? ' cont' : ''}`, 'data-id': m.id },
    !m.outgoing && !cont ? (kind === 'channel' && C.sendEnabled ? el('span', { class: 'av mention-av', style: `background:${colorFor(name)};width:34px;height:34px;font-size:14px`, role: 'button', tabindex: '0', 'aria-label': `Mention ${name}`, text: initial(name), onclick: () => mentionInto(name), onkeydown: (e) => { if (e.key === 'Enter') mentionInto(name); } }) : el('span', { class: 'av', style: `background:${colorFor(name)};width:34px;height:34px;font-size:14px`, 'aria-hidden': 'true', text: initial(name) })) : (!m.outgoing ? el('span', { style: 'width:34px;flex:0 0 auto' }) : null), body);
}
// clicking a sender's initial circle puts @[Name] in the message box (MeshCore's mention format)
function mentionInto(name) {
  const input = document.querySelector('.compose-box input'); if (!input || input.disabled) return;
  const tag = `@[${name}] `, v = input.value;
  if (v.includes(tag.trim())) { input.focus(); return; }               // already mentioned
  input.value = v && !/\s$/.test(v) ? `${v} ${tag}` : `${v}${tag}`;
  input.dispatchEvent(new Event('input')); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
}
function renderMsgs(kind, keepFromBottom) {
  const box = $('msgs'); if (!box) return;
  const before = box.scrollHeight - box.scrollTop;
  box.textContent = '';
  if (S.hasMore) box.append(el('button', { class: 'btn older', text: 'Load older messages', onclick: () => loadOlder(kind) }));
  let prev = null, lastDay = '';
  for (const m of S.msgs) {
    const dk = dayKey(m.received_at);
    if (dk !== lastDay) { box.append(el('div', { class: 'day', text: dayLabel(m.received_at) })); lastDay = dk; prev = null; }
    box.append(msgNode(m, prev, kind)); prev = m;
  }
  if (!S.msgs.length) box.append(el('div', { class: 'empty' }, el('h2', { text: 'No messages yet' }), 'Nothing has been received in this conversation.'));
  box.scrollTop = keepFromBottom ? box.scrollHeight - before : box.scrollHeight;
}
// Scope (MeshCore regional flood scope): a channel's own setting wins ('*' = forced unscoped), else the app-wide default, else none.
// What a send uses: the channel's send scope (picked by the owner, or set from a received message) when it has
// one, else its own setting, else the app default. `how` says which: 'manual', 'auto', 'this channel' or 'default'.
function scopeOf(ch) {
  if (ch && ch.send_scope != null) return { name: ch.send_scope || null, src: ch.send_scope_source === 'auto' ? 'auto' : 'manual' };
  return settingOf(ch);
}
// the channel setting alone (what "Channel setting" in the menu means)
function settingOf(ch) {
  const ov = ch && ch.flood_scope_override, def = (S.settings && S.settings.flood_scope) || '';
  if (ov === '*') return { name: null, src: 'this channel' };
  if (ov) return { name: ov, src: 'this channel' };
  return def ? { name: def, src: 'default' } : { name: null, src: 'default' };
}
// "from Ann's message at 20:14" for a scope set automatically
const autoWhy = (ch) => `${ch.send_scope_from ? `${ch.send_scope_from}\u2019s message` : 'the last received message'}${ch.send_scope_at ? ` at ${hm(ch.send_scope_at)}` : ''}`;
function scopeTip(ch) {
  const sc = scopeOf(ch), words = sc.name ? `tagged with the ${sc.name} region` : 'sent with no region tag (plain flood)';
  const why = sc.src === 'auto' ? `Set automatically from ${autoWhy(ch)}.\nPick another to override it until a newer message arrives.`
    : sc.src === 'manual' ? 'Picked by you. It stays until you change it or a newer message with a saved region arrives.'
    : sc.src === 'this channel' ? 'Set on this channel.' : 'The app-wide default.';
  return `Messages you send here are ${words}.\n${why}\nWhether a repeater passes them on depends on its own region settings.`;
}
// A scope always has the same colour: a hue from its name, plus a shape, so colour is never the only sign (the name is always written too).
const SCOPE_SHAPES = ['\u25cf', '\u25a0', '\u25b2', '\u25c6', '\u2605', '\u2b22'];
function scopeHash(name) { let h = 2166136261; for (const c of bareScope(name)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; }
const scopeHue = (name) => (name ? (scopeHash(name) * 137.508) % 360 | 0 : null);
const scopeShape = (name) => (name ? SCOPE_SHAPES[(scopeHash(name) >>> 9) % SCOPE_SHAPES.length] : '\u25cb');
function scopeMark(name) { const m = el('span', { class: 'scope-mark', 'aria-hidden': 'true', text: scopeShape(name) }); if (name) m.style.setProperty('--sh', scopeHue(name)); return m; }
function scopeTint(node, name) { node.classList.add(name ? 'scope-tint' : 'scope-none'); if (name) node.style.setProperty('--sh', scopeHue(name)); return node; }
// The scope button beside the channel name: the scope the next message goes out with, and "auto" when a received message set it.
function scopeButton(ch) {
  const sc = scopeOf(ch), auto = sc.src === 'auto';
  const label = sc.name ? `${sc.name}` : 'No scope';
  const b = el('button', { type: 'button', class: `scope-chip${auto ? ' auto' : ''}`, 'data-tip': `${scopeTip(ch)}\nClick to pick another scope, or to change the channel's setting.`, 'data-key': ch.key, 'aria-label': `Region scope: ${label}${auto ? ', set automatically from the last received message' : ''}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  scopeTint(b, sc.name);
  b.append(scopeMark(sc.name), el('span', { class: 'scope-label', text: label }));
  if (auto) b.append(el('span', { class: 'scope-auto', text: 'auto' }));
  b.append(el('span', { class: 'caret', 'aria-hidden': 'true', text: '\u25be' }));
  b.addEventListener('click', () => { if (ctxAnchor === b) { closeCtx(); return; } openScopeMenu(b, ch.key); });
  return b;
}
async function openScopeMenu(anchor, key) {
  try { S.settings = await get('/api/settings'); } catch (e) { /* the names this page already has */ }   // saved on another device
  const ch = S.channels.find((c) => c.key === key); if (!ch || !anchor.isConnected) return;
  const set = bareScope(settingOf(ch).name), cur = ch.send_scope, curName = cur ? bareScope(cur) : null;
  const choice = (text, value, checked, scope) => ({ text, checked, scope, run: () => pickScope(key, value) });
  const names = [...new Set([...knownScopes(), ...(curName ? [curName] : [])])];
  const r = anchor.getBoundingClientRect();
  const sc = scopeOf(ch);
  openCtx(r.left, r.bottom + 4, { anchor, name: `Region scope \u00b7 ${ch.name}`, items: [
    { head: sc.src === 'auto' ? `Sends with \u00b7 auto from ${autoWhy(ch)}` : 'Sends with' },
    choice(`Channel setting (${set ? `#${set}` : 'no scope'})`, undefined, cur == null, set),
    choice('No scope', '', cur === '', ''),
    ...names.map((n) => choice(`#${n}`, n, curName === n, n)),
    { text: 'Other region\u2026', checked: false, run: () => otherScopeDialog(key) },
    { head: 'Every message in this channel', sep: true },
    { text: 'Change channel setting\u2026', run: () => openChannelScopeMenu(anchor, key) },
  ] });
}
// the second step of that menu: the setting every message in the channel uses
function openChannelScopeMenu(anchor, key) {
  const ch = S.channels.find((c) => c.key === key); if (!ch || !anchor.isConnected) return;
  const cur = ch.flood_scope_override, curName = cur && cur !== '*' ? bareScope(cur) : null, def = bareScope(S.settings && S.settings.flood_scope);
  const choice = (text, value, checked, scope) => ({ text, checked, scope, run: () => saveChannelScope(ch, value).catch((e) => toast(`Could not save the scope: ${e.message}`, true)) });
  const r = anchor.getBoundingClientRect();
  openCtx(r.left, r.bottom + 4, { anchor, name: `Channel setting \u00b7 ${ch.name}`, items: [
    { head: 'Every message in this channel' },
    choice(`App default (${def ? `#${def}` : 'no scope'})`, '', !cur, def),
    choice('No scope', '*', cur === '*', ''),
    ...[...new Set([...knownScopes(), ...(curName ? [curName] : [])])].map((n) => choice(`#${n}`, n, curName === n, n)),
    { text: 'Other region\u2026', checked: false, run: () => scopeDialog(ch) },
  ] });
}
async function saveChannelScope(ch, value) {
  const upd = await post(`/api/channels/${encodeURIComponent(ch.key)}/flood-scope-override`, { flood_scope_override: value });
  upsert(S.channels, upd, 'key'); renderLists();
  const r = route(); if (r.kind === 'channel' && r.key === ch.key) { if (r.sub) render(); else { paintScope(ch.key); renderMsgs('channel', true); renderInfoConversation('channel', ch.key); } }
  toast('Scope saved');
}
function otherScopeDialog(key) {
  const input = el('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', maxlength: 31, placeholder: 'e.g. my-region', 'aria-label': 'Region name' });
  openDialog('Region to send with', el('div', {}, field('Region name', input, 'Stays until you change it or a newer received message with a saved region sets another. Region names are case-sensitive.'), regionChips(input)), 'Use it', async (close) => {
    const name = bareScope(input.value.trim()); if (!name) throw new Error('Type a region name');
    await pickScope(key, name); close();
  });
}
// the owner's pick is kept on the server (value undefined = back to the channel setting), so every device and a restart see it
async function pickScope(key, value) {
  try {
    const upd = await post(`/api/channels/${encodeURIComponent(key)}/send-scope`, { scope: value === undefined ? null : value });
    upsert(S.channels, upd, 'key'); paintScope(key);
    const r = route(); if (r.kind === 'channel' && r.key === key && !r.sub) renderInfoConversation('channel', key);
  } catch (e) { toast(`Could not save the scope: ${e.message}`, true); }
  const box = !onPhone() && document.querySelector('.compose-box input'); if (box) box.focus();
}
// the line under a channel's message box. A phone leaves the scope out: the button in the header shows it
function sendWhere(key) {
  if (onPhone()) return 'Sends over the radio';
  const ch = S.channels.find((c) => c.key === key), sc = scopeOf(ch);
  return `Sends over the radio \u00b7 ${scopeWords(sc.name)}${sc.src === 'auto' ? ` (set automatically from ${autoWhy(ch)})` : ''}`;
}
// redraw the button and that line in place, so a half-typed message stays
function paintScope(key) {
  const ch = S.channels.find((c) => c.key === key); if (!ch) return;
  document.querySelectorAll('.scope-chip').forEach((b) => { if (b.dataset.key === key) b.replaceWith(scopeButton(ch)); });
  document.querySelectorAll('.send-where').forEach((n) => { if (n.dataset.key === key) n.textContent = sendWhere(key); });
}
function scopeDialog(ch) {
  const cur = ch.flood_scope_override, def = (S.settings && S.settings.flood_scope) || '';
  const input = el('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', placeholder: def ? `${def} (app default)` : 'e.g. my-region', 'aria-label': 'Region name', value: cur && cur !== '*' ? cur.replace(/^#/, '') : '' });
  let none = cur === '*';
  const chk = el('input', { type: 'checkbox', checked: none, onchange: (e) => { none = e.target.checked; input.disabled = none; } });
  input.disabled = none;
  const body = el('div', {}, field('Region for messages you send in this channel', input, `Leave empty to use the app default (${def || 'no scope'}).`), regionChips(input),
    el('label', { class: 'fld' }, el('span', { class: 'row-inline' }, chk, el('span', { text: 'No scope for this channel (plain flood, even if the default has one)' }))));
  openDialog(`Scope of ${ch.name}`, body, 'Save', async (close) => {
    await saveChannelScope(ch, none ? '*' : input.value.trim().replace(/^#/, ''));
    close();
  });
}
const scopeText = (ch) => { const sc = scopeOf(ch); return sc.name ? `Scope ${sc.name}` : 'No scope'; };
const bareScope = (name) => (name || '').replace(/^#/, '');   // '' = no scope; region names are case-sensitive
const scopeWords = (name) => (name ? `scope #${bareScope(name)}` : 'no scope');
// a name that differs from this one only in capital letters, which makes it another region
const caseTwin = (name) => knownScopes().find((n) => n !== name && n.toLowerCase() === name.toLowerCase());
// the known names as taps that fill a text field (a phone offers no useful suggestion list)
function regionChips(input) {
  const names = knownScopes();
  return names.length ? el('div', { class: 'chip-set region-chips', role: 'group', 'aria-label': 'Saved regions' },
    names.map((n) => el('button', { type: 'button', class: 'fchip', text: `#${n}`, onclick: () => { if (!input.disabled) input.value = n; } }))) : null;
}
// region names this app already knows: the saved list, the default and what channels are set to
function knownScopes() {
  const names = [...((S.settings && S.settings.known_regions) || []), S.settings && S.settings.flood_scope,
    ...S.channels.map((c) => (c.flood_scope_override === '*' ? '' : c.flood_scope_override))];
  return [...new Set(names.map(bareScope).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
// ---------- sending (goes out over the radio to everyone who can hear the channel / the contact) ----------
const utf8Len = (t) => new TextEncoder().encode(t).length;
function maxBytes(kind) { const n = (S.radio && S.radio.name) || ''; return kind === 'channel' ? 160 - utf8Len(n) - 2 : 160; }   // the radio adds "Name: " in channels
function buildComposer(kind, key, title) {
  const input = el('input', { 'aria-label': `Message ${title}`, placeholder: `Message ${title}`, autocomplete: 'off', enterkeyhint: 'send', maxlength: 400 });
  const hold = onPhone() ? 'readOnly' : 'disabled';   // disabling the box would close a phone's keyboard
  const send = el('button', { class: 'btn primary', type: 'button', text: 'Send', disabled: true });
  const count = el('span', { class: 'cnt' }), status = el('div', { class: 'note', style: 'margin-top:6px' });
  const limit = maxBytes(kind);
  const heardLimit = kind === 'channel' ? REPORTABLE_BYTES - utf8Len((S.radio && S.radio.name) || '') - 2 : limit;   // longer still sends
  const longNote = el('div', { class: 'note warn long-note', role: 'status', hidden: true });
  const where = () => (kind === 'channel' ? sendWhere(key) : 'Sends over the radio');
  if (kind === 'channel') { status.classList.add('send-where'); status.dataset.key = key; }
  status.textContent = where();
  const sync = () => {
    const n = utf8Len(input.value), over = n > limit;
    const long = !over && n > heardLimit;
    count.textContent = `${n}/${limit}`; count.className = `cnt${over ? ' over' : long ? ' warn' : ''}`;
    longNote.hidden = !long;
    const warning = long ? `Over ${heardLimit}: it will send, but the radio cannot report repeats, so no \u201cheard\u201d will show.` : '';
    if (longNote.textContent !== warning) longNote.textContent = warning;   // read out once, not on every key
    send.disabled = !input.value.trim() || over || input.dataset.busy === '1';
  };
  const doSend = async () => {
    const text = input.value.trim(); if (!text || utf8Len(text) > limit || input.dataset.busy === '1') return;
    input.dataset.busy = '1'; send.disabled = true; send.textContent = 'Sending…'; input[hold] = true;
    try {
      const m = kind === 'channel' ? await post('/api/messages/channel', { text, channel_key: key }) : await post('/api/messages/direct', { text, destination: key });
      input.value = ''; status.textContent = where();   // the green Sent chip under the message confirms it
      onMessage(Object.assign({ outgoing: true }, m));
      [4000, 15000, 45000, 120000].forEach((t) => setTimeout(refreshSoon, t));
    } catch (e) { status.textContent = `Not sent: ${e.message}. Nothing went out; your text is still here.`; }
    input.dataset.busy = '0'; input[hold] = false; send.textContent = 'Send'; sync(); input.focus();
  };
  // @name autocomplete (channels only): the last 3 people who spoke here first, then matching contacts
  const ac = el('div', { class: 'ac', role: 'listbox', hidden: true });
  let items = [], sel = 0, tokenAt = -1;
  const closeAc = () => { ac.hidden = true; items = []; tokenAt = -1; };
  const pick = (name) => {
    const v = input.value, caret = input.selectionStart, before = v.slice(0, tokenAt), after = v.slice(caret);
    const ins = `@[${name}] `; input.value = before + ins + after.replace(/^\s/, '');
    const pos = (before + ins).length; input.setSelectionRange(pos, pos); closeAc(); sync(); input.focus();
  };
  const paintAc = () => {
    ac.textContent = '';
    items.forEach((it, i) => ac.append(el('div', { class: `ac-row${i === sel ? ' on' : ''}`, role: 'option', 'aria-selected': String(i === sel),
      onmousedown: (e) => { e.preventDefault(); pick(it.name); }, onmouseenter: () => { sel = i; paintAc(); } },
      el('span', { class: 'av', style: `background:${colorFor(it.name)};width:24px;height:24px;font-size:11px`, 'aria-hidden': 'true', text: initial(it.name) }),
      el('span', { class: 'ac-name', text: it.name }), it.here ? el('span', { class: 'ac-tag', text: 'in this channel' }) : null)));
    ac.hidden = !items.length;
  };
  const updateAc = () => {
    if (kind !== 'channel') return;
    const caret = input.selectionStart, m = /(^|\s)@([^\s@\[\]]*)$/.exec(input.value.slice(0, caret));
    if (!m) { closeAc(); return; }
    tokenAt = caret - m[2].length - 1;
    const q = m[2].toLowerCase(), me = (S.radio && S.radio.name) || '', seen = new Set(), out = [];
    for (let i = S.msgs.length - 1; i >= 0 && out.length < 3; i--) {          // newest speakers first, at most 3
      const x = S.msgs[i], n = !x.outgoing && x.type === 'CHAN' ? x.sender_name : '';
      if (n && n !== me && !seen.has(n) && n.toLowerCase().includes(q)) { seen.add(n); out.push({ name: n, here: true }); }
    }
    S.contacts.filter((c) => c.name && c.name !== me && !seen.has(c.name) && (c.type !== 2 || q) && c.name.toLowerCase().includes(q))
      .sort((a, b) => (lastTime('dm', b.public_key) || b.last_seen || 0) - (lastTime('dm', a.public_key) || a.last_seen || 0))
      .forEach((c) => { if (out.length < 8 && !seen.has(c.name)) { seen.add(c.name); out.push({ name: c.name, here: false }); } });   // one row per name
    items = out; sel = Math.min(sel, Math.max(0, items.length - 1)); paintAc();
  };
  input.addEventListener('input', () => { sync(); updateAc(); });
  input.addEventListener('click', updateAc);
  input.addEventListener('blur', () => setTimeout(closeAc, 120));
  input.addEventListener('keydown', (e) => {
    if (!ac.hidden && items.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % items.length; paintAc(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % items.length; paintAc(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(items[sel].name); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeAc(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(); }
  });
  send.addEventListener('click', doSend);
  send.addEventListener('mousedown', (e) => { if (onPhone()) e.preventDefault(); });   // tapping Send leaves the keyboard up
  sync();
  return el('div', { class: 'composer' }, el('div', { class: 'compose-box' }, ac, input, count, send), longNote, status);
}
async function openConversation(kind, key) {
  const token = ++S.openToken;
  const ch = kind === 'channel' ? S.channels.find((c) => c.key === key) : null, ct = kind === 'dm' ? contactByKey(key) : null;
  const title = kind === 'channel' ? (ch ? ch.name : 'Channel') : ((ct && ct.name) || short(key));
  S.msgs = []; S.hasMore = false;
  const composer = C.sendEnabled ? buildComposer(kind, key, title) : el('div', { class: 'composer' },
    el('div', { class: 'compose-box' },
      el('input', { 'aria-label': `Message ${title}`, placeholder: 'Sending is switched off (Settings, Personal)', disabled: true })));
  setMain(onPhone() ? PH.chatHead(kind, key, title) : head(kind === 'channel' ? el('div', { class: 'titlerow' }, el('h1', { text: title }), ch ? scopeButton(ch) : null) : title, kind === 'channel' ? null : 'Direct message'), el('div', { id: 'msgs', class: 'msgs', 'aria-live': 'polite' }, el('div', { class: 'note', text: 'Loading…' })), composer);
  renderInfoConversation(kind, key);
  if (kind === 'channel') loadChannelInfo(key, token);
  try {
    const rows = await get(`/api/messages?type=${kind === 'channel' ? 'CHAN' : 'PRIV'}&conversation_key=${encodeURIComponent(key)}&limit=${C.pageSize}`);
    if (token !== S.openToken) return;
    S.msgs = rows.slice().sort((a, b) => a.received_at - b.received_at || a.id - b.id);
    S.hasMore = rows.length >= C.pageSize;
    renderMsgs(kind, false); renderInfoConversation(kind, key);
    markRead(kind, key); seeMentions(); renderLists();
  } catch (e) { if (token === S.openToken) $('msgs').replaceChildren(el('div', { class: 'err', text: `Could not load messages (${e.message})` })); }
}
async function loadOlder(kind) {
  const r = route(), oldest = S.msgs[0]; if (!oldest) return;
  try {
    const rows = await get(`/api/messages?type=${kind === 'channel' ? 'CHAN' : 'PRIV'}&conversation_key=${encodeURIComponent(r.key)}&limit=${C.pageSize}&before_id=${oldest.id}`);
    S.hasMore = rows.length >= C.pageSize;
    const have = new Set(S.msgs.map((m) => m.id));
    S.msgs = rows.filter((m) => !have.has(m.id)).concat(S.msgs).sort((a, b) => a.received_at - b.received_at || a.id - b.id);
    renderMsgs(kind, true); renderInfoConversation(kind, r.key);
  } catch (e) { /* keep what we have */ }
}
// The channel side panel: real numbers from the server's channel statistics, plus the last 24 hours of messages for the chart and the senders.
async function loadChannelInfo(key, token) {
  const since = Math.floor(Date.now() / 1000) - 86400;
  try {
    const [detail, day] = await Promise.all([
      get(`/api/channels/${encodeURIComponent(key)}/detail`).catch(() => null),
      get(`/api/messages?type=CHAN&conversation_key=${encodeURIComponent(key)}&after=${since}&limit=500`).catch(() => [])]);
    if (token !== S.openToken) return;
    S.chInfo = { key, detail, day };
    renderInfoConversation('channel', key);
  } catch (e) { /* the panel keeps its loading note */ }
}
function chStats(all) {
  const day = all.filter((m) => m.received_at >= Date.now() / 1000 - 86400);   // the query can return older messages; only the last 24 h count here
  const by = new Map(), hops = [], snr = [];
  for (const m of day) {
    const n = m.outgoing ? 'You' : (m.sender_name || short(m.sender_key));
    by.set(n, (by.get(n) || 0) + 1);
    const p = !m.outgoing && m.paths && m.paths[0];
    if (p && p.path_len != null) hops.push(p.path_len);
    if (p && p.snr != null) snr.push(p.snr);
  }
  const end = Math.ceil(Date.now() / 3600000) * 3600, start = end - 24 * 3600, buckets = new Array(24).fill(0);
  for (const m of day) { const i = Math.floor((m.received_at - start) / 3600); if (i >= 0 && i < 24) buckets[i]++; }
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return { top: [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6), buckets, start, avgHops: avg(hops), maxHops: hops.length ? Math.max(...hops) : null, avgSnr: avg(snr), heard: hops.length };
}
function renderInfoConversation(kind, key) {
  if (kind !== 'channel') { setInfo(nodeInfo(contactByKey(key), key)); return; }
  const ch = S.channels.find((c) => c.key === key); if (!ch) return setInfo();
  const info = S.chInfo && S.chInfo.key === key ? S.chInfo : null;
  const head = el('div', {}, el('h2', { text: ch.name }), el('div', { class: 'sub', text: (ch.is_hashtag ? 'Hashtag channel' : 'Channel') + (info && info.detail && info.detail.first_message_at ? ` · since ${dateShort(info.detail.first_message_at)}` : '') }));
  if (!info) { setInfo(head, el('div', { class: 'note', text: 'Loading the channel statistics…' })); return; }
  const mc = (info.detail && info.detail.message_counts) || null, st = chStats(info.day), last = onPhone() && route().sub ? lastTime('channel', key) || null : S.msgs.length ? S.msgs[S.msgs.length - 1].received_at : null;
  const stat = (v, l) => el('div', { class: 'stat' }, el('b', { text: v }), el('small', { text: l }));
  const peak = Math.max(...st.buckets, 1);
  const spark = el('div', { class: 'spark', role: 'img', 'aria-label': `Messages per hour, last 24 hours, peak ${peak}` },
    st.buckets.map((n, i) => el('i', { style: `height:${Math.max(4, Math.round(100 * n / peak))}%;${i === 23 ? 'opacity:.55' : ''}`, title: `${hm(st.start + i * 3600)}: ${n} message${n === 1 ? '' : 's'}${i === 23 ? ' so far' : ''}` })));
  const maxTop = st.top.length ? st.top[0][1] : 1;
  setInfo(head, onPhone() ? PH.channelActions(ch) : null,
    mc ? el('div', { class: 'grid2' }, stat(num(mc.last_24h), 'LAST 24 HOURS'), stat(num(mc.last_1h), 'LAST HOUR'), stat(num(mc.last_7d), 'LAST 7 DAYS'), stat(num(mc.all_time), 'ALL TIME'))
       : el('div', { class: 'grid2' }, stat(num(info.day.filter((m) => m.received_at >= Date.now() / 1000 - 86400).length), 'LAST 24 HOURS'), stat(last ? ago(last).replace(' ago', '') : '-', 'SINCE LAST')),
    el('div', { style: 'display:flex;flex-direction:column;gap:8px' },
      (() => { const sc = scopeOf(ch), row = kv('Scope', sc.name ? sc.name : 'None'); row.classList.add('scope-row'); row.append(el('button', { class: 'btn small', type: 'button', text: 'Change', onclick: (e) => openScopeMenu(e.currentTarget, ch.key) }), el('small', { text: sc.src === 'auto' ? `automatic, from ${autoWhy(ch)}` : sc.src === 'manual' ? 'picked by you' : sc.src === 'this channel' ? 'set on this channel' : 'app default' })); return row; })(),
      onPhone() ? el('div', { class: 'note', text: scopeTip(ch) }) : null,
      kv('Last message', last ? ago(last) : '-'), info.detail ? kv('People heard, all time', num(info.detail.unique_sender_count)) : null),
    el('div', {}, el('div', { class: 'lbl', text: 'MESSAGES PER HOUR, LAST 24 H' }), spark,
      el('div', { class: 'axis' }, el('span', { text: `${hm(st.start)}` }), el('span', { text: `peak ${peak}` }), el('span', { text: 'now' }))),
    el('div', { style: 'display:flex;flex-direction:column;gap:9px' }, el('div', { class: 'lbl', text: 'TOP SENDERS, LAST 24 H' }),
      ...(st.top.length ? st.top.map(([n, c]) => el('div', {}, el('div', { class: 'kv' }, el('span', { text: n, style: 'color:var(--ink, #eaf1fb)' }), el('span', { text: String(c) })), el('div', { class: 'bar' }, el('i', { style: `width:${Math.round(c * 100 / maxTop)}%` })))) : [el('div', { class: 'note', text: 'Nothing in the last 24 hours' })])),
    st.heard ? el('div', { style: 'display:flex;flex-direction:column;gap:8px' }, el('div', { class: 'lbl', text: 'HOW FAR IT REACHES, LAST 24 H' }),
      kv('Average path', `${st.avgHops.toFixed(1)} hops`), kv('Longest path', `${st.maxHops} hops`), kvn('Average signal', sigNode(Number(st.avgSnr.toFixed(1)), null, true))) : null);
}

// ---------- mentions: messages that name you (@[your name] or just one of your words), from other people ----------
const termRe = () => new RegExp(`(${C.mentionTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'i');
function bodyText(m) { let t = m.text || ''; const n = m.sender_name; if (n && t.startsWith(`${n}: `)) t = t.slice(n.length + 2); return t; }
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ignoreRe = () => (C.mentionIgnore.length ? new RegExp(C.mentionIgnore.map(escRe).join('|'), 'gi') : null);
// the repeater's own name (it shows up in trace replies) is not a mention
const mentionText = (m) => { const ig = ignoreRe(), t = bodyText(m); return ig ? t.replace(ig, ' ') : t; };
const isMention = (m) => !m.outgoing && C.mentionTerms.length > 0 && termRe().test(mentionText(m));
function addMention(m) { if (!isMention(m) || S.mentions.some((x) => x.id === m.id)) return false; S.mentions.push(m); S.mentions.sort((a, b) => b.received_at - a.received_at); return true; }
// A mention is "active" until you dismiss it or it is older than mentionDays; the rest sit behind a toggle and can be restored.
const mentionActive = (m) => !S.dismissed.has(m.id) && m.received_at >= Date.now() / 1000 - C.mentionDays * 86400;
const activeMentions = () => S.mentions.filter(mentionActive);
const unreadMentions = () => activeMentions().filter((m) => m.received_at > S.mentionsSeen && !S.mread.has(m.id));
const mentionsUnread = () => unreadMentions().length;
// a mention in the conversation you have open, in a tab you can see, counts as seen (it stays in the list)
function seeMentions() {
  const r = route(); if (document.hidden || (r.kind !== 'channel' && r.kind !== 'dm') || !$('msgs')) return;
  const here = new Set(S.msgs.map((x) => x.id)); let changed = false;
  S.mentions.forEach((m) => { if (here.has(m.id) && !S.mread.has(m.id)) { S.mread.add(m.id); changed = true; } });
  if (changed) { store.set('mentions-read', [...S.mread].slice(-800)); renderLists(); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) seeMentions(); });
function setDismissed(ids, on) { ids.forEach((id) => (on ? S.dismissed.add(id) : S.dismissed.delete(id))); store.set('mentions-dismissed', [...S.dismissed].slice(-2000)); renderMentions(); }
async function loadMentions() {
  const sets = await Promise.all(C.mentionTerms.map((t) => get(`/api/messages?q=${encodeURIComponent(t)}&limit=200`).catch(() => [])));
  sets.forEach((rows) => (rows.items || rows).forEach(addMention));
}
function renderMentions() {
  S.mentionsSeen = Math.floor(Date.now() / 1000); store.set('mentions-seen', S.mentionsSeen);
  const re = termRe(), active = activeMentions(), hidden = S.mentions.filter((m) => !mentionActive(m));
  const card = (m, restorable) => {
    const body = bodyText(m), name = m.sender_name || short(m.sender_key), where = m.type === 'CHAN' ? (m.channel_name || (S.channels.find((c) => c.key === m.conversation_key) || {}).name || 'channel') : 'Direct message';
    const ig = ignoreRe(), parts = [];
    const chunks = ig ? body.split(new RegExp(`(${C.mentionIgnore.map(escRe).join('|')})`, 'i')) : [body];
    chunks.forEach((chunk, ci) => { if (ig && ci % 2) parts.push(chunk); else chunk.split(re).forEach((t, i) => parts.push(i % 2 ? el('mark', { text: t }) : t)); });
    const act = restorable ? { text: 'Restore', title: 'Put this mention back', on: false } : { text: 'Dismiss', title: 'Remove this mention from the list', on: true };
    return el('div', { class: `mcard${restorable ? ' dim' : ''}` },
      el('a', { href: m.type === 'CHAN' ? `#/channel/${m.conversation_key}` : `#/dm/${m.conversation_key}`, class: 'mlink' },
        el('div', { class: 'mh' }, el('b', { text: name }), el('span', { text: `${where} \u00b7 ${ago(m.received_at)}` })),
        el('div', { class: 'mb' }, ...parts)),
      el('button', { class: 'btn mdis', type: 'button', title: act.title, text: act.text, onclick: () => setDismissed([m.id], act.on) }));
  };
  const list = el('div', { class: 'mentions' });
  active.slice(0, 150).forEach((m) => list.append(card(m, false)));
  if (!active.length) list.append(el('div', { class: 'empty' }, el('h2', { text: 'All clear' }), `Mentions from the last ${C.mentionDays} days show here until you dismiss them.`));
  if (hidden.length) {
    list.append(el('button', { class: 'more', type: 'button', text: `${S.showDismissed ? 'Hide' : 'Show'} ${hidden.length} dismissed or older`, onclick: () => { S.showDismissed = !S.showDismissed; renderMentions(); } }));
    if (S.showDismissed) hidden.slice(0, 100).forEach((m) => list.append(card(m, true)));
  }
  setMain(head('Mentions', C.mentionTerms.length ? `${active.length} message${active.length === 1 ? '' : 's'} that name ${C.mentionTerms.join(' or ')}, last ${C.mentionDays} days` : 'No mention words are set (mentionTerms in config.js)',
    active.length ? el('button', { class: 'btn', type: 'button', text: 'Clear all', onclick: () => setDismissed(active.map((m) => m.id), true) }) : null),
    el('div', { class: 'msgs' }, list));
  setInfo(); renderLists();
}

// ---------- nodes ----------
// the back end hands out contacts 1000 at a time; the page keeps all of them
async function getAllContacts() {
  const all = [];
  for (let offset = 0; ; offset += 1000) {
    const part = await get(`/api/contacts?limit=1000&offset=${offset}`);
    all.push(...part);
    if (part.length < 1000) return all;
  }
}
// which contacts are on the radio right now (asked from the radio, so only when a page needs it, and not on every click)
async function loadRadioUsage() {
  if (Date.now() - S.radioReadAt < 20000) return;
  S.radioReadAt = Date.now();
  try { const u = await get('/api/contacts/radio-usage'); S.radioKeys = u.keys ? new Set(u.keys) : null; }
  catch (e) { S.radioKeys = null; }
  if (onPhone()) PH.status();
  if (route().kind === 'nodes') renderNodes();
}
function routeText(c) {
  const r = c.effective_route;
  if (!r || r.path_len == null || r.path_len < 0) return 'flood';
  return r.path_len === 0 ? 'direct' : `${r.path_len} hop${r.path_len === 1 ? '' : 's'}`;
}
function nodeInfo(c, key, onRepeaterPage) {
  if (!c) return el('div', { class: 'note', text: 'Select a node to see its details.' });
  if (onPhone()) return PH.nodeInfo(c, onRepeaterPage);
  const has = c.lat && c.lon && (Math.abs(c.lat) > 0.0001 || Math.abs(c.lon) > 0.0001);
  return el('div', { style: 'display:flex;flex-direction:column;gap:14px' },
    el('div', { class: 'panel-head' }, el('div', { class: 'panel-title' }, el('h2', { text: c.name || short(key) }), el('div', { class: 'sub', text: `${TYPE[c.type] || 'Node'} · heard ${ago(c.last_seen)}` })),
      loginBadge(c), nodeMenuBtn(c)),
    el('div', { style: 'display:flex;flex-direction:column;gap:8px' },
      ...routeDetail(c), kv('Last advert', c.last_advert ? `${dateShort(c.last_advert)}, ${hm(c.last_advert)}` : 'never'),
      kv('First seen', c.first_seen ? dateShort(c.first_seen) : '-'), kv('Favorite', c.favorite ? 'yes' : 'no'),
      S.radioKeys ? kv('On the radio', S.radioKeys.has(c.public_key) ? 'yes' : 'no') : null,
      kv('Key', short(c.public_key)), has ? kv('Position', `${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}`) : kv('Position', 'not shared')),
    has ? el('a', { href: `https://www.openstreetmap.org/?mlat=${c.lat}&mlon=${c.lon}#map=14/${c.lat}/${c.lon}`, target: '_blank', rel: 'noopener', text: 'Show on a map ↗' }) : null,
    c.type === 2 && !onRepeaterPage ? el('a', { class: 'btn go', style: 'display:inline-flex;align-items:center;justify-content:center;text-decoration:none', href: `#/repeater/${c.public_key}`, text: 'Readings and history' }) : null,
    c.type === 1 ? el('a', { class: 'btn', style: 'display:inline-flex;align-items:center;justify-content:center;text-decoration:none', href: `#/dm/${c.public_key}`, text: lastTime('dm', c.public_key) ? 'Open conversation' : 'Send a message' }) : null,
    contactTools(c));
}
// below this width the details panel is hidden (style.css), so a node's details take the whole page
const narrow = window.matchMedia('(max-width: 1180px)');
narrow.addEventListener('change', () => { if (route().kind === 'nodes') renderNodes(); });
const TYPE_SHORT = { 1: 'User', 2: 'Rptr', 3: 'Room', 4: 'Sens' };
const heardDot = (c) => { const age = Date.now() / 1000 - (c.last_seen || 0); return age < 86400 ? 'good' : age < 7 * 86400 ? 'warn' : ''; };
const routeRank = (c) => { const r = c.effective_route; return !r || r.path_len == null || r.path_len < 0 ? 999 : r.path_len; };   // flood last
const onRadio = (c) => !!S.radioKeys && S.radioKeys.has(c.public_key);
// the table's columns; `hide-sm` ones are left out on a phone, `desc` ones start with the largest value first
const NODE_COLS = [
  { key: 'name', label: 'Name', value: (c) => String(c.name || c.public_key).toLowerCase(),
    cell: (c) => [S.bulk ? el('input', { type: 'checkbox', tabindex: -1, checked: S.bulk.has(c.public_key), 'aria-label': 'Select', style: 'pointer-events:none' }) : null,
      el('span', { class: `dot ${heardDot(c)}`, 'aria-hidden': 'true' }), el('span', { class: 'nm-text', text: c.name || short(c.public_key) }),
      c.favorite ? el('span', { class: 'fav-star', title: 'Favorite', 'aria-label': 'Favorite', text: '\u2605' }) : null] },
  { key: 'type', label: 'Type', cls: 'hide-sm', value: (c) => TYPE_SHORT[c.type] || '~', cell: (c) => TYPE_SHORT[c.type] || '-' },
  { key: 'heard', label: 'Heard', desc: true, value: (c) => c.last_seen || 0, cell: (c) => ago(c.last_seen).replace(' ago', '') },
  { key: 'route', label: 'Route', cls: 'hide-sm', value: routeRank, cell: routeText },
  { key: 'radio', label: 'Radio', cls: 'hide-sm', desc: true, value: (c) => (onRadio(c) ? 1 : 0), cell: (c) => (!S.radioKeys ? '-' : onRadio(c) ? el('span', { title: 'On the radio', 'aria-label': 'On the radio', text: '\u2713' }) : '') },
  { key: 'login', label: 'Login', cls: 'hide-sm', desc: true, value: (c) => ({ admin: 2, guest: 1 })[S.creds[c.public_key]] || 0, cell: (c) => ({ admin: 'Admin', guest: 'Guest' })[S.creds[c.public_key]] || '' }];
// what the page shows, remembered (on the server too) so it is the same after a reload
const NODE_TIMES = [['1h', '1 h', 3600, '1 hour'], ['24h', '24 h', 86400, '24 hours'], ['7d', '7 days', 7 * 86400, '7 days'], ['all', 'All', 0, '']];
const NODE_KINDS = [['all', 'All types'], ['repeaters', 'Repeaters'], ['others', 'People and rooms'], ['fav', 'Favorites'], ['radio', 'On the radio']];
const NODE_SORTS = [['heard', true, 'Newest heard'], ['heard', false, 'Oldest heard'], ['name', false, 'Name A to Z'], ['name', true, 'Name Z to A'], ['route', false, 'Fewest hops'],
  ['route', true, 'Most hops'], ['type', false, 'Type'], ['radio', true, 'On the radio first'], ['login', true, 'Saved login first']];
const NODE_STEP = 100;
function nodeView() {
  const v = store.get('nodes-view', null) || {}, sort = v.sort || {};
  return { time: NODE_TIMES.some((t) => t[0] === v.time) ? v.time : '24h', kind: NODE_KINDS.some((k) => k[0] === v.kind) ? v.kind : 'all',
    sort: NODE_COLS.some((c) => c.key === sort.key) ? { key: sort.key, desc: !!sort.desc } : { key: 'heard', desc: true },
    folded: Object.assign({ pinned: false, time: true }, v.folded) };   // at first only the pinned group is open
}
const setNodeView = (change) => store.set('nodes-view', Object.assign(nodeView(), change));
function sortNodes(list, sort) {
  const col = NODE_COLS.find((x) => x.key === sort.key), name = NODE_COLS[0].value, dir = sort.desc ? -1 : 1;
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return list.sort((a, b) => dir * compare(col.value(a), col.value(b)) || compare(name(a), name(b)));
}
const scrollOf = (sel) => { const n = document.querySelector(`#main ${sel}`); return n ? n.scrollTop : null; };
// a changed filter, order or search starts again at the top of the list
function redrawNodes() { const t = document.querySelector('#main .tbl'); if (t) t.scrollTop = 0; S.nodeLimit = NODE_STEP; renderNodes(); }
function renderNodePage(c) {
  const top = scrollOf('.node-page');
  setMain(head(onPhone() ? '' : 'Node', '', onPhone() ? PH.menuBtn(c) : el('button', { class: 'btn', type: 'button', text: '\u2039 Back to Nodes', onclick: () => go('#/nodes') })),
    el('div', { class: 'node-page' }, nodeInfo(c, c.public_key)));
  setInfo();
  if (top) document.querySelector('#main .node-page').scrollTop = top;
}
function renderNodes() {
  const now = Date.now() / 1000, r = route();
  if (r.key) S.nodeSel = r.key;
  if (narrow.matches && r.key) { const c = contactByKey(r.key); if (c) renderNodePage(c); else if (onPhone()) PH.leave(r.key); else go('#/nodes'); return; }
  const view = nodeView(), top = S.nodesTop != null ? S.nodesTop : scrollOf('.tbl');
  const typing = document.activeElement && document.activeElement.id === 'nodeFind' ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
  const sortHadFocus = document.activeElement && document.activeElement.id === 'nodeSort';
  const kinds = { all: () => true, repeaters: (c) => c.type === 2, others: (c) => c.type !== 2, fav: (c) => c.favorite, radio: onRadio };
  const kind = view.kind === 'radio' && !S.radioKeys ? 'all' : view.kind;   // not known yet: show everything, keep the choice
  const heard = (time) => { const span = NODE_TIMES.find((t) => t[0] === time)[2]; return (c) => !span || (c.last_seen || 0) > now - span; };
  const phone = onPhone(), words = (phone ? [S.nodeQ] : [S.q, S.nodeQ]).filter(Boolean);   // a phone searches Chats and Nodes apart
  const kinded = S.contacts.filter(kinds[kind]);

  const find = el('input', { id: 'nodeFind', class: 'node-find', type: 'search', placeholder: phone ? `Search all ${S.contacts.length} nodes` : 'Search all nodes', 'aria-label': 'Search all saved nodes by name', value: S.nodeQ,
    oninput: (e) => { S.nodeQ = e.target.value.toLowerCase(); redrawNodes(); } });
  const choose = (change) => { setNodeView(change); redrawNodes(); };
  const chip = (on, label, count, run) => el('button', { class: `fchip${on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on), onclick: run }, label, el('small', { text: String(count) }));
  // picking a time range is a wish to see it, so its group opens
  const showTime = (time) => choose({ time, folded: Object.assign(view.folded, { time: false }) });
  const sortValue = `${view.sort.key}:${view.sort.desc}`;
  const sorts = NODE_SORTS.some((x) => `${x[0]}:${x[1]}` === sortValue) ? NODE_SORTS
    : [...NODE_SORTS, [view.sort.key, view.sort.desc, `${NODE_COLS.find((c) => c.key === view.sort.key).label}, reversed`]];
  const sortMenu = el('select', { id: 'nodeSort', class: 'node-sort', 'aria-label': 'Sort order', onchange: (e) => { const [key, desc] = e.target.value.split(':'); choose({ sort: { key, desc: desc === 'true' } }); } },
    sorts.map(([key, desc, label]) => el('option', { value: `${key}:${desc}`, text: `Sort: ${label}`, selected: `${key}:${desc}` === sortValue })));
  const kindList = NODE_KINDS.filter(([k]) => k !== 'radio' || S.radioKeys);
  // a phone: search, the time as one control, then the kind and the order as the phone's own pickers
  const bar = phone ? el('div', { class: `chipbar nodes-bar${words.length ? ' searching' : ''}` }, find,
    el('div', { class: 'chip-set', role: 'group', 'aria-label': 'Last heard' }, NODE_TIMES.map(([k, l]) => el('button', { class: `fchip${view.time === k ? ' on' : ''}`, type: 'button', 'aria-pressed': String(view.time === k), text: l, onclick: () => showTime(k) }))),
    el('div', { class: 'nodes-tools' }, el('select', { class: 'node-sort', 'aria-label': 'Kind of node', onchange: (e) => choose({ kind: e.target.value }) },
      kindList.map(([k, l]) => el('option', { value: k, text: `${l} (${S.contacts.filter(kinds[k]).length})`, selected: k === kind }))), sortMenu))
    : el('div', { class: `chipbar nodes-bar${words.length ? ' searching' : ''}` },
      el('div', { class: 'chip-set', role: 'group', 'aria-label': 'Last heard' }, NODE_TIMES.map(([k, l]) => chip(view.time === k, l, kinded.filter(heard(k)).length, () => showTime(k)))),
      el('div', { class: 'chip-set', role: 'group', 'aria-label': 'Kind of node' }, kindList.map(([k, l]) => chip(kind === k, l, S.contacts.filter(kinds[k]).length, () => choose({ kind: k })))),
      el('div', { class: 'nodes-tools' }, find, sortMenu));

  const heading = (col) => {
    const on = view.sort.key === col.key;
    return el('button', { class: `th-btn${col.cls ? ` ${col.cls}` : ''}${on ? ' on' : ''}`, type: 'button', 'aria-label': `Sort by ${col.label}${on ? `, now ${view.sort.desc ? 'descending' : 'ascending'}` : ''}`,
      onclick: () => choose({ sort: { key: col.key, desc: on ? !view.sort.desc : !!col.desc } }) }, col.label, on ? el('span', { 'aria-hidden': 'true', text: view.sort.desc ? ' \u25be' : ' \u25b4' }) : null);
  };
  const pick = (c) => {
    if (S.bulk) { if (S.bulk.has(c.public_key)) S.bulk.delete(c.public_key); else S.bulk.add(c.public_key); renderNodes(); }
    else if (narrow.matches) { S.nodesTop = scrollOf('.tbl'); go(`#/nodes/${c.public_key}`); }
    else { S.nodeSel = c.public_key; if (r.key) go('#/nodes'); else renderNodes(); }
  };
  const drawn = [];   // what is on screen, for "select all shown"
  // a phone row: name, then kind and route under it, and when it was heard
  const phoneCells = (c) => [S.bulk ? el('input', { type: 'checkbox', tabindex: -1, checked: S.bulk.has(c.public_key), 'aria-label': 'Select', style: 'pointer-events:none' }) : null,
    el('span', { class: `dot ${heardDot(c)}`, 'aria-hidden': 'true' }),
    el('span', { class: 'grow' }, el('span', { class: 'ln1' }, el('b', { text: c.name || short(c.public_key) }), c.favorite ? el('span', { class: 'fav-star', title: 'Favorite', 'aria-label': 'Favorite', text: '\u2605' }) : null),
      el('small', { text: [TYPE[c.type] === 'Contact' ? 'User' : TYPE[c.type] || 'Node', routeText(c), ROLE_NAME[S.creds[c.public_key]] ? `${ROLE_NAME[S.creds[c.public_key]]} login` : ''].filter(Boolean).join(' \u00b7 ') })),
    el('span', { class: 'when', text: ago(c.last_seen).replace(' ago', '') }), PH.icon('next', 17)];
  const row = (c) => { drawn.push(c.public_key); return el('button', { class: phone ? 'nrow' : `tr${S.nodeSel === c.public_key ? ' on' : ''}`, type: 'button', onclick: () => pick(c) },
    phone ? phoneCells(c) : NODE_COLS.map((col) => el('span', { class: col.key === 'name' ? 'nm' : `c${col.cls ? ` ${col.cls}` : ''}` }, col.cell(c)))); };
  const rows = el('div', { class: 'tbl' }, phone ? null : el('div', { class: 'tr th' }, NODE_COLS.map(heading)));
  const note = (text, ...more) => el('div', { class: 'nodes-empty' }, el('span', { text }), ...more);
  // a long list is drawn 100 rows at a time, the next ones as the end comes near
  let grow = null;
  const longList = (list) => {
    let shown = 0;
    const foot = el('div', { class: 'note nodes-foot' });
    const add = (upTo) => {
      list.slice(shown, upTo).forEach((c) => rows.insertBefore(row(c), foot));
      shown = Math.min(upTo, list.length);
      foot.textContent = shown < list.length ? `Showing ${shown} of ${list.length}. Scroll for more.` : '';
    };
    rows.append(foot); add(S.nodeLimit);
    grow = () => { while (shown < list.length && rows.scrollTop + rows.clientHeight > rows.scrollHeight - 400) { S.nodeLimit = shown + NODE_STEP; add(S.nodeLimit); if (!rows.clientHeight) break; } };
  };
  const group = (key, title, count) => {
    const closed = view.folded[key];
    rows.append(el('button', { class: 'nodes-group', type: 'button', 'aria-expanded': String(!closed),
      onclick: () => { setNodeView({ folded: Object.assign(view.folded, { [key]: !closed }) }); S.nodeLimit = NODE_STEP; renderNodes(); } },
      el('span', { class: 'chev', 'aria-hidden': 'true', text: closed ? '\u25b8' : '\u25be' }), el('span', { text: title }), el('span', { class: 'cnt', text: String(count) })));
    return !closed;
  };

  if (words.length) {   // a search covers every saved node, whatever the filters say
    const hits = sortNodes(S.contacts.filter((c) => words.every((w) => String(c.name || '').toLowerCase().includes(w))), view.sort);
    rows.append(el('div', { class: 'nodes-group still' }, el('span', { text: 'Search results, all saved nodes' }), el('span', { class: 'cnt', text: String(hits.length) })));
    if (hits.length) longList(hits); else rows.append(note('No saved node has that name.'));
  } else {
    // favorites and my repeaters stay on top in every time range, and are listed only there
    const mine = new Set(myRepeaters(roof()).map((c) => c.public_key)), isPinned = (c) => c.favorite || mine.has(c.public_key);
    const pinned = sortNodes(kinded.filter(isPinned), view.sort);
    const others = sortNodes(kinded.filter((c) => !isPinned(c) && heard(view.time)(c)), view.sort);
    if (pinned.length && group('pinned', 'Favorites and my repeaters', pinned.length)) pinned.forEach((c) => rows.append(row(c)));
    if (kind === 'fav') { if (!pinned.length) rows.append(note('No favorites yet.')); }
    else {
      const [, label, span, spelled] = NODE_TIMES.find((t) => t[0] === view.time);
      const open = group('time', span ? `Heard in ${label}` : 'All other nodes', others.length);
      if (!others.length) {   // say so rather than widening by itself: a quiet or disconnected radio should be noticed
        const text = !span ? 'No other nodes.' : `${pinned.some(heard(view.time)) ? 'No other node' : 'Nothing'} heard in the last ${spelled}`;
        const wider = NODE_TIMES.filter((t) => span && (!t[2] || t[2] > span));
        rows.append(note(text, wider.length ? el('span', { class: 'rowbtns' }, wider.map(([k, l]) => el('button', { class: 'btn', type: 'button', text: l, onclick: () => showTime(k) }))) : null));
      } else if (open) longList(others);
    }
  }
  rows.addEventListener('scroll', () => { if (grow) grow(); });

  const setsAt = [...document.querySelectorAll('#main .chip-set')].map((n) => n.scrollLeft);
  const selecting = () => { S.bulk = S.bulk ? null : new Set(); renderNodes(); };
  const title = phone ? PH.head('Nodes', '', [S.bulk ? el('button', { class: 'btn', type: 'button', text: 'Done', onclick: selecting })
    : PH.iconBtn('plus', 'Add or select nodes', () => openCtx(0, 0, { name: 'Nodes', items: [{ text: 'Add a repeater', run: () => addContactDialog({ type: 2 }) }, { text: 'Add a contact', run: () => addContactDialog() }, { text: 'Select nodes\u2026', run: selecting }] }))])
    : head('Nodes', `${S.contacts.filter((c) => c.type === 2).length} repeaters and ${S.contacts.filter((c) => c.type !== 2).length} other contacts saved on the server${S.radioKeys ? ` \u00b7 ${S.radioKeys.size} on the radio` : ''}`,
      el('button', { class: 'btn', type: 'button', text: S.bulk ? 'Done selecting' : 'Select\u2026', onclick: selecting }),
      el('button', { class: 'btn', type: 'button', text: '+ Add repeater', onclick: () => addContactDialog({ type: 2 }) }), el('button', { class: 'btn', type: 'button', text: '+ Add contact', onclick: () => addContactDialog() }));
  title.classList.add('nodes-head');
  setMain(title, bar, rows,
    S.bulk ? el('div', { class: 'bulk-bar' }, el('span', { text: `${S.bulk.size} selected` }),
      el('button', { class: 'btn', type: 'button', text: `Select all ${drawn.length} shown`, onclick: () => { drawn.forEach((k) => S.bulk.add(k)); renderNodes(); } }),
      S.bulk.size ? confirmBtn(`Remove ${S.bulk.size}`, `Remove ${S.bulk.size} contact${S.bulk.size === 1 ? '' : 's'}? They also leave the radio, and stay removed until you add them again.`, 'Yes, remove', () => bulkDelete([...S.bulk])) : null) : null);
  if (top) rows.scrollTop = top;
  if (grow) grow();
  bar.querySelectorAll('.chip-set').forEach((n, i) => { n.scrollLeft = setsAt[i] || 0; });
  S.nodesTop = null;
  if (typing) { find.focus(); find.setSelectionRange(...typing); }
  if (sortHadFocus) sortMenu.focus();
  setInfo(nodeInfo(contactByKey(S.nodeSel), S.nodeSel));
}

// ---------- repeater readings ----------
const SENSOR_UNITS = { temperature: ' \u00b0C', voltage: ' V', humidity: ' %', current: ' A', power: ' W' };
const sensor = (d, t) => { const s = (d.lpp_sensors || []).find((x) => x.type_name === t); return s ? s.value : null; };
function rates(rows, field) {
  const out = [];
  let a = rows[0];
  for (const b of rows.slice(1)) {
    const dt = (b.timestamp - a.timestamp) / 3600, dv = (b.data[field] ?? 0) - (a.data[field] ?? 0);
    if (dt < 1 / 6) continue;   // readings minutes apart (Ask now) are too close to give an hourly rate
    if (dt <= 6 && dv >= 0) out.push({ t: b.timestamp, v: dv / dt });
    a = b;
  }
  return out;
}
function chart(title, series, o) {
  const box = el('div', { class: 'chart' });
  const vals = series.map((p) => p.v);
  box.append(el('div', { class: 'top' }, el('b', { text: title }), el('span', { text: vals.length ? `${o.fmt(Math.min(...vals))} to ${o.fmt(Math.max(...vals))}` : 'no data' })));
  if (!series.length) { box.append(el('div', { class: 'note', style: 'padding:44px 0;text-align:center', text: 'No readings in this range' })); return box; }
  const W = 400, H = 130, t0 = series[0].t, t1 = series[series.length - 1].t;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (o.minSpan && hi - lo < o.minSpan) { const mid = (hi + lo) / 2; lo = mid - o.minSpan / 2; hi = mid + o.minSpan / 2; }
  const padv = (hi - lo) * 0.1 || 1; lo -= padv; hi += padv;
  const x = (t) => (t1 === t0 ? 0 : ((t - t0) / (t1 - t0)) * W), y = (v) => H - 4 - ((v - lo) / (hi - lo)) * (H - 8);
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `${title}, ${series.length} readings`);
  for (const f of [0.25, 0.5, 0.75]) { const l = document.createElementNS(NS, 'line'); l.setAttribute('x1', 0); l.setAttribute('x2', W); l.setAttribute('y1', H * f); l.setAttribute('y2', H * f); l.setAttribute('stroke', 'rgba(255,255,255,.06)'); svg.append(l); }
  let seg = [];
  const flush = () => { if (!seg.length) return; const p = document.createElementNS(NS, 'polyline'); p.setAttribute('points', seg.map((s) => `${x(s.t).toFixed(1)},${y(s.v).toFixed(1)}`).join(' ')); p.setAttribute('fill', 'none'); p.setAttribute('stroke', o.color); p.setAttribute('stroke-width', '2'); p.setAttribute('stroke-linejoin', 'round'); p.setAttribute('vector-effect', 'non-scaling-stroke'); svg.append(p); seg = []; };
  series.forEach((p, i) => { if (i && p.t - series[i - 1].t > 4 * 3600) flush(); seg.push(p); }); flush();
  const cur = document.createElementNS(NS, 'line'); cur.setAttribute('y1', 0); cur.setAttribute('y2', H); cur.setAttribute('stroke', 'rgba(255,255,255,.35)'); cur.setAttribute('vector-effect', 'non-scaling-stroke'); cur.style.display = 'none'; svg.append(cur);
  const tip = el('div', { class: 'tip' });
  svg.addEventListener('mousemove', (e) => {
    const r = svg.getBoundingClientRect(), f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), t = t0 + f * (t1 - t0);
    let best = series[0]; for (const p of series) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    cur.setAttribute('x1', x(best.t)); cur.setAttribute('x2', x(best.t)); cur.style.display = '';
    tip.textContent = `${o.fmt(best.v)} · ${dateShort(best.t)} ${hm(best.t)}`; tip.style.display = 'block';
    tip.style.left = `${Math.min(r.width - 120, Math.max(0, (x(best.t) / W) * r.width - 40)) + 14}px`; tip.style.top = '30px';
  });
  svg.addEventListener('mouseleave', () => { cur.style.display = 'none'; tip.style.display = 'none'; });
  box.append(svg, tip, el('div', { class: 'axis' }, el('span', { text: `${dateShort(t0)} ${hm(t0)}` }), el('span', { text: 'now' })));
  return box;
}
async function openRepeater(key) {
  const token = ++S.openToken, c = contactByKey(key);
  const title = (c && c.name) || short(key);
  setMain(head(title, 'Repeater readings'), el('div', { class: 'page' }, el('div', { class: 'note', text: 'Loading readings…' })));
  setInfo(nodeInfo(c, key, true));
  let rows;
  try { rows = (await get(`/api/contacts/${encodeURIComponent(key)}/repeater/telemetry-history`)).slice().sort((a, b) => a.timestamp - b.timestamp); }
  catch (e) { if (token === S.openToken) setMain(head(title, 'Repeater readings'), el('div', { class: 'err', text: `Could not load readings (${e.message})` })); return; }
  if (token !== S.openToken) return;
  S.hist[key] = rows;
  renderRepeater(key);
}
// Repeater page tabs: readings (stored by the back end; "Ask now" adds a fresh one over the radio), the neighbours it reports, and the admin console
const REP_TABS = [['readings', 'Readings'], ['neighbours', 'Neighbours'], ['console', 'Console']];
const live = (key) => (S.live[key] = S.live[key] || { console: [] });
function repTabs(key) {
  return el('div', { class: 'seg rep-tabs', role: 'tablist', 'aria-label': 'Repeater page' }, REP_TABS.map(([k, l]) => el('button', { class: S.repTab === k ? 'on' : '', role: 'tab', 'aria-selected': String(S.repTab === k), onclick: () => { S.repTab = k; live(key).error = null; renderRepeater(key); } }, l)));
}
// a live request: log in with the saved login first (if there is one), then ask; the page keeps the last answer
async function liveAsk(key, what, fn) {
  const L = live(key); L.busy = what; L.error = null; renderRepeater(key);
  try {
    if (S.creds[key]) await loginSaved(key).catch(() => {});
    await fn(L);
  } catch (e) { L.error = /408|No .*response/.test(e.message) ? 'The repeater did not answer (it may be busy, out of range, or need a password). Try again in a minute.' : e.message; }
  L.busy = null; if (route().kind === 'repeater' && route().key === key) renderRepeater(key);
}
function liveAskBtn(key, what, text, fn) { const L = live(key); return el('button', { class: 'btn', type: 'button', disabled: !!L.busy, text: L.busy === what ? 'Asking the repeater\u2026' : text, onclick: () => liveAsk(key, what, fn) }); }
function renderRepeaterLive(key) {
  const c = contactByKey(key), title = (c && c.name) || short(key), L = live(key), role = S.creds[key];
  const k = encodeURIComponent(key);
  const page = el('div', { class: 'page' });
  if (L.error) page.append(el('div', { class: 'err', text: L.error }));
  if (S.repTab === 'neighbours') {
    page.append(linksBlock(key));
  } else {
    if (role !== 'admin') page.append(el('div', { class: 'empty' }, el('h2', { text: 'Admin login needed' }), `The console runs commands on the repeater, so it needs a saved admin login. Use Set login in the \u22EF menu at the top ${onPhone() ? 'right' : 'of the side panel'}.`));
    else {
      const out = el('div', { class: 'console', role: 'log', 'aria-live': 'polite' });
      if (!L.console.length) out.append(el('div', { class: 'note', text: 'Type a command such as ver, clock or get name. Output appears here.' }));
      L.console.forEach((e) => out.append(el('div', { class: 'cmd', text: `> ${e.command}` }), el('pre', { class: e.bad ? 'bad' : '', text: e.response })));
      const input = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Command', placeholder: 'Command', disabled: !!L.busy });
      const form = el('form', { class: 'consoleform', onsubmit: (e) => { e.preventDefault(); const cmd = input.value.trim(); if (!cmd) return;
        liveAsk(key, 'cmd', async (l) => { try { const r = await post(`/api/contacts/${k}/command`, { command: cmd }); l.console.push({ command: cmd, response: r.response || '(no output)' }); } catch (x) { l.console.push({ command: cmd, response: x.message, bad: true }); } l.error = null; }); } }, input, el('button', { class: 'btn primary', type: 'submit', disabled: !!L.busy, text: L.busy === 'cmd' ? 'Sending\u2026' : 'Send' }));
      page.append(out, form, el('div', { class: 'note', text: 'Commands go to this repeater over the radio with its saved admin login. Some commands change its settings.' }));
      setTimeout(() => { out.scrollTop = out.scrollHeight; if (!L.busy) input.focus(); });
    }
  }
  setMain(head(title, S.repTab === 'console' ? 'Admin console' : 'Repeaters it hears', onPhone() ? PH.menuBtn(c, true) : null), repTabs(key), page);
  setInfo(nodeInfo(c, key, true));
}
function renderRepeater(key) {
  if (S.repTab !== 'readings') return renderRepeaterLive(key);
  const c = contactByKey(key), title = (c && c.name) || short(key), all = S.hist[key] || [];
  const span = { '24h': 86400, '7d': 7 * 86400, '30d': 30 * 86400 }[S.range], last = all[all.length - 1];
  const rows = last ? all.filter((r) => r.timestamp >= last.timestamp - span) : [];
  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Time range' }, [['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']].map(([k, l]) => el('button', { class: S.range === k ? 'on' : '', onclick: () => { S.range = k; renderRepeater(key); } }, l)));
  // a status request is also stored by the back end (with the sensors), so the answer simply becomes the newest reading
  const ask = liveAskBtn(key, 'status', 'Ask now', async () => { const r = await post(`/api/contacts/${encodeURIComponent(key)}/repeater/status`, {}); if (r.telemetry_history && r.telemetry_history.length) S.hist[key] = r.telemetry_history.slice().sort((a, b) => a.timestamp - b.timestamp); });
  const error = live(key).error ? el('div', { class: 'err', text: live(key).error }) : null;
  const auto = autoReadings().bar(key, () => { if (route().kind === 'repeater' && route().key === key) renderRepeater(key); });
  const phone = onPhone();   // there the main action sits at the bottom, within reach of the thumb
  if (!last) {
    setMain(head(title, 'Repeater readings', phone ? PH.menuBtn(c, true) : ask), repTabs(key), el('div', { class: 'auto-top' }, auto), el('div', { class: 'empty' }, error, el('h2', { text: 'No readings in the last 30 days' }), 'Press Ask now to read this repeater once over the radio, or switch on automatic readings to collect a history.'), phone ? el('div', { class: 'dock' }, ask) : null);
    setInfo(nodeInfo(c, key, true));
    return;
  }
  const d = last.data, age = Date.now() / 1000 - last.timestamp;
  // a repeater that is read automatically is late only after its own interval
  const stale = age > Math.max(3, (S.settings.tracked_telemetry_repeaters || []).includes(key) && S.readSchedule ? S.readSchedule.effective_hours + 1 : 0) * 3600;
  const range = (f) => { const v = rows.map((r) => f(r.data)).filter((x) => x != null); return v.length ? [Math.min(...v), Math.max(...v)] : null; };
  const rb = range((x) => x.battery_volts), rt = range((x) => sensor(x, 'temperature')), rn = range((x) => x.noise_floor_dbm);
  const temp = sensor(d, 'temperature');
  const card = (l, v, s) => el('div', { class: 'card' }, el('div', { class: 'l', text: l }), el('div', { class: 'v', text: v }), el('div', { class: 's', text: s }));
  const pending = el('span', { class: 'chip', style: stale ? 'color:#ffd7a8;background:rgba(255,154,61,.18)' : '', text: stale ? `no reading for ${ago(last.timestamp).replace(' ago', '')}` : `last reading ${hm(last.timestamp)}, ${ago(last.timestamp)}` });
  // any further sensors it has; the battery voltage (channel 1) and the first temperature already have their own cards
  const firstTemp = (d.lpp_sensors || []).find((x) => x.type_name === 'temperature');
  const more = (d.lpp_sensors || []).filter((x) => x !== firstTemp && !(x.type_name === 'voltage' && x.channel === 1));
  const page = el('div', { class: 'page' }, error, auto, phone ? seg : null,
      el('div', { class: 'cards' },
        card('BATTERY', d.battery_volts != null ? `${d.battery_volts.toFixed(2)} V` : '-', rb ? `${S.range}: ${rb[0].toFixed(2)} to ${rb[1].toFixed(2)} V` : ''),
        card('TEMPERATURE', temp != null ? `${temp.toFixed(1)} °C` : '-', rt ? `${S.range}: ${Math.round(rt[0])} to ${Math.round(rt[1])} °C` : 'no sensor'),
        card('UPTIME', d.uptime_seconds != null ? dur(d.uptime_seconds) : '-', 'since the last restart'),
        card('NOISE FLOOR', d.noise_floor_dbm != null ? `${d.noise_floor_dbm} dBm` : '-', `${d.noise_floor_dbm == null ? '' : d.noise_floor_dbm <= -110 ? 'Quiet' : d.noise_floor_dbm <= -100 ? 'Normal' : 'Noisy'}${rn ? ` \u00b7 ${S.range}: ${rn[0]} to ${rn[1]} dBm` : ''}`),
        more.map((x) => card(x.type_name.replace(/_/g, ' ').toUpperCase(), `${Math.round(x.value * 100) / 100}${SENSOR_UNITS[x.type_name] || ''}`, `sensor channel ${x.channel}`))),
      el('div', { class: 'charts' },
        chart('Battery', rows.map((r) => ({ t: r.timestamp, v: r.data.battery_volts })).filter((p) => p.v != null), { color: '#7ff0b0', fmt: (v) => `${v.toFixed(2)} V`, minSpan: 0.2 }),
        chart('Temperature', rows.map((r) => ({ t: r.timestamp, v: sensor(r.data, 'temperature') })).filter((p) => p.v != null), { color: '#ffb36b', fmt: (v) => `${v.toFixed(1)} °C`, minSpan: 10 }),
        chart('Noise floor', rows.map((r) => ({ t: r.timestamp, v: r.data.noise_floor_dbm })).filter((p) => p.v != null), { color: '#7fdcff', fmt: (v) => `${Math.round(v)} dBm`, minSpan: 6 }),
        chart('Packets received per hour', rates(rows, 'packets_received'), { color: '#e6a9f0', fmt: (v) => `${Math.round(v)} / h`, minSpan: 20 })));
  setMain(phone ? head(title, stale ? `No reading for ${ago(last.timestamp).replace(' ago', '')}` : `Last reading ${ago(last.timestamp)}`, PH.menuBtn(c, true))
    : head(title, `${all.length} readings kept, since ${dateShort(all[0].timestamp)}`, pending, ask, seg), repTabs(key), page, phone ? el('div', { class: 'dock' }, ask) : null);
  const hr = S.heard[key];
  const sent = rates(rows.slice(-25), 'packets_sent'), recvErr = rates(rows.slice(-25), 'recv_errors');
  const avg = (a) => (a.length ? a.reduce((s, p) => s + p.v, 0) / a.length : null);
  const latest = [el('div', { class: 'lbl', text: 'LATEST READING' }),
    el('div', { class: 'kvs', style: 'display:flex;flex-direction:column;gap:8px' },
      hr ? kvn('Heard by your radio', el('span', { style: 'text-align:right' }, sigNode(hr.snr, hr.rssi, true), el('small', { class: 'when', text: ` \u00b7 ${hr.hops ? `${hr.hops} hops` : 'direct'}, ${ago(hr.t)}` }))) : kv('Heard by your radio', 'waiting for its next advert'),
      kvn('Last packet it received', d.last_rssi_dbm != null ? sigNode(d.last_snr_db, d.last_rssi_dbm, true) : el('span', { text: '-' })),
      kv('Packets received', num(d.packets_received)), kv('Packets sent', num(d.packets_sent)),
      kv('Sent per hour (24 h)', avg(sent) == null ? '-' : String(Math.round(avg(sent)))),
      kv('Receive errors per hour', avg(recvErr) == null ? '-' : String(Math.round(avg(recvErr)))),
      kv('Airtime sending', d.airtime_seconds != null ? `${num(d.airtime_seconds)} s` : '-'), kv('Queue', num(d.tx_queue_len))),
    el('div', { class: 'note', text: 'MeshChat keeps the last 30 days of readings. Showing them never uses the radio; Ask now and automatic readings do.' })];
  if (phone) page.append(...latest, el('div', { class: 'note', text: `${all.length} readings kept, since ${dateShort(all[0].timestamp)}.` }));   // no side panel to hold them
  else setInfo(nodeInfo(c, key, true), ...latest);
}

// ---------- routing and live updates ----------
// what the Settings page (settings.js) borrows from this file
const settingsUi = () => ({ api: C.api, S, el, head, setMain, setInfo, get, post, del, putJson, toast, field, kv, openDialog, confirmBtn, short, dur, num, route, renderStatus, renderLists,
  toggleFavorite, toggleMute, toggleBlock, blockedNames, blockedKeys, setHidden, getAllContacts, TYPE, ago, applyPersonal, reloadAll: refreshAll, setup: setupTools, autoReadings, regionChips, caseTwin });
// automatic repeater readings (readings.js): a card on the Settings page and a switch on a repeater's page
let readingsKit = null;
const autoReadings = () => readingsKit || (readingsKit = window.meshAutoReadings({ S, el, field, get, post, putJson, toast, short, ago, hm, dateShort, renderLists }));
// the radio finder, the personal form and the first-run guide (setup.js)
let setupKit = null;
const setupTools = () => setupKit || (setupKit = window.meshSetup({ S, C, el, get, post, putJson, field, kv, toast, short, applyPersonal, redraw: () => render() }));
function render() {
  const r = route();
  if (PH) PH.screen();
  renderLists();
  if (onPhone() && PH.render(r)) return;
  if (r.kind === 'channel' && r.key) openConversation('channel', r.key);
  else if (r.kind === 'dm' && r.key) openConversation('dm', r.key);
  else if (r.kind === 'nodes') { S.openToken++; renderNodes(); loadRadioUsage(); }
  else if (r.kind === 'settings') { S.openToken++; window.meshSettings(settingsUi(), r.key); }
  else if (r.kind === 'mentions') { S.openToken++; renderMentions(); }
  else if (r.kind === 'roof') { const rf = roof(); if (rf) go(`#/repeater/${rf.public_key}`); else setMain(head('My repeaters', ''), el('div', { class: 'empty' }, el('h2', { text: 'No repeater chosen' }), el('a', { href: '#/settings/personal', text: 'Choose your repeater under Settings, Personal.' }))); }
  else if (r.kind === 'repeater' && r.key) openRepeater(r.key);
  else {
    const first = S.channels.slice().sort((a, b) => (unread('channel', b.key) - unread('channel', a.key)) || (lastTime('channel', b.key) - lastTime('channel', a.key)))[0];
    if (first) go(`#/channel/${first.key}`); else setMain(head('MeshChat', ''), el('div', { class: 'empty' }, el('h2', { text: 'Welcome' }), 'No channels were found in the radio.'));
  }
}
// ---------- mention alerts: a ding, a count in the tab title, and (where the browser allows it) a desktop notification ----------
const alertPrefs = () => Object.assign({ sound: true, notify: false, flash: true }, store.get('alerts', {}));
let audioCtx = null;
function unlockAudio() {
  try { if (!audioCtx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) audioCtx = new AC(); } if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); } catch (e) { /* no audio */ }
}
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, unlockAudio, { passive: true }));
function ding() {   // two soft tones
  unlockAudio(); if (!audioCtx || audioCtx.state !== 'running') return false;
  const t0 = audioCtx.currentTime;
  [[880, 0], [1320, 0.14]].forEach(([f, d]) => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
    g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.25, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.45);
    o.start(t0 + d); o.stop(t0 + d + 0.5);
  });
  return true;
}
const canNotify = () => 'Notification' in window && window.isSecureContext;
let flashTimer = null, flashOn = false;
function updateTitle() {
  const n = mentionsUnread(), p = alertPrefs();
  const base = n > 0 ? `(${n}) MeshChat` : 'MeshChat';
  clearInterval(flashTimer); flashTimer = null;
  if (n > 0 && p.flash && document.hidden) { flashOn = false; flashTimer = setInterval(() => { flashOn = !flashOn; document.title = flashOn ? '● New mention' : base; }, 1200); }
  document.title = base;
  const ic = document.querySelector('link[rel=icon]');
  if (ic) { ic.dataset.base = ic.dataset.base || ic.getAttribute('href'); ic.setAttribute('href', n > 0 ? ic.dataset.base.replace('%3C/svg%3E', "%3Ccircle cx='19' cy='5' r='4.5' fill='%23ff5c5c' stroke='none'/%3E%3C/svg%3E") : ic.dataset.base); }
}
document.addEventListener('visibilitychange', updateTitle);
// The unread number on an installed app's icon (nothing where the browser has no such thing). Left as the last push
// set it until the counts are loaded here; a zero also waits for the mentions, which arrive a little later.
function iconBadge() {
  if (!PH || !navigator.setAppBadge || !S.loaded) return;
  const n = PH.unreadTotal(); if (!n && !S.mentionsLoaded) return;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}
function alertMention(m) {
  const p = alertPrefs(), name = m.sender_name || short(m.sender_key);
  const where = m.type === 'CHAN' ? (m.channel_name || (S.channels.find((c) => c.key === m.conversation_key) || {}).name || 'a channel') : 'a direct message';
  if (p.sound) ding();
  if (p.notify && canNotify() && Notification.permission === 'granted' && (document.hidden || !document.hasFocus())) {
    try {
      const n = new Notification(`${name} mentioned you in ${where}`, { body: bodyText(m).slice(0, 140), tag: `mention-${m.id}`, icon: document.querySelector('link[rel=icon]').href });
      n.onclick = () => { window.focus(); go(m.type === 'CHAN' ? `#/channel/${m.conversation_key}` : `#/dm/${m.conversation_key}`); n.close(); };
    } catch (e) { /* the browser refused it */ }
  }
  updateTitle();
}
function alertsDialog() {
  const p = alertPrefs(), save = (k, v) => { const cur = alertPrefs(); cur[k] = v; store.set('alerts', cur); updateTitle(); drawBell(); };
  const sound = el('input', { type: 'checkbox', checked: p.sound, onchange: (e) => save('sound', e.target.checked) });
  const flash = el('input', { type: 'checkbox', checked: p.flash, onchange: (e) => save('flash', e.target.checked) });
  const status = el('span', { class: 'hint' });
  const notify = el('input', { type: 'checkbox', checked: p.notify && canNotify() && Notification.permission === 'granted', onchange: async (e) => {
    if (!e.target.checked) { save('notify', false); return; }
    try { const r = await Notification.requestPermission(); save('notify', r === 'granted'); e.target.checked = r === 'granted'; } catch (x) { e.target.checked = false; }
    drawStatus();
  } });
  const drawStatus = () => {
    if (!('Notification' in window)) { notify.disabled = true; status.textContent = 'This browser has no desktop notifications.'; }
    else if (!window.isSecureContext) { notify.disabled = true; status.textContent = 'Desktop notifications need https (or localhost). This page is on plain http, so the sound and tab title are used instead.'; }
    else if (Notification.permission === 'denied') { notify.disabled = true; status.textContent = 'Notifications are blocked for this site in the browser settings.'; }
    else status.textContent = 'Shown only when this tab is in the background.';
  };
  drawStatus();
  const body = el('div', { class: 'dlg-body' },
    el('div', { class: 'hint', text: C.mentionTerms.length ? `Alerts fire when a new message contains ${C.mentionTerms.join(' or ')}. They are kept per browser.` : 'No mention words are set (Settings, Personal), so no alerts fire.' }),
    el('label', { class: 'chk' }, sound, el('span', { text: 'Play a ding' }), el('button', { class: 'btn small', type: 'button', text: 'Test', style: 'margin-left:auto', onclick: () => { if (!ding()) toast('The browser has not allowed sound yet. Click anywhere on the page and try again.', true); } })),
    el('label', { class: 'chk' }, flash, el('span', { text: 'Flash the tab title while there is an unread mention' })),
    onPhone() ? null : el('label', { class: 'chk' }, notify, el('span', { text: 'Show a desktop notification' })), onPhone() ? null : status);   // a phone has its own Phone alerts
  openDialog('Mention alerts', body, 'Done', async (close) => { close(); }, 'Close');
}
const BELL = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4s2-1.5 2-6.5"/><path d="M10 19.5a2.2 2.2 0 0 0 4 0"/>';
function drawBell() {
  const b = $('bell'); if (!b) return; const p = alertPrefs(), on = p.sound || (p.notify && canNotify());
  b.innerHTML = `${BELL}${on ? '' : '<path d="M4 4l16 16"/>'}</svg>`; b.classList.toggle('off', !on); b.title = on ? 'Mention alerts are on' : 'Mention alerts are off';
}
function onMessage(m) {
  if (isBlocked(m)) return;
  if (PH) PH.noteMessage(m);
  const chm = m.type === 'CHAN' ? S.channels.find((c) => c.key === m.conversation_key) : null, muted = !!(chm && chm.muted);
  const freshMention = addMention(m);
  if (freshMention && route().kind === 'mentions') renderMentions();
  if (freshMention && !muted) alertMention(m);
  const kind = m.type === 'CHAN' ? 'channel' : 'dm', key = m.conversation_key, r = route();
  S.unreads.last_message_times[`${uKind(kind)}-${key}`] = m.received_at;
  const open = r.kind === kind && r.key === key && !!$('msgs');   // not on a channel's details screen
  if (open) {
    if (!S.msgs.some((x) => x.id === m.id)) {
      S.msgs.push(m); const near = $('msgs').scrollHeight - $('msgs').scrollTop - $('msgs').clientHeight < 160; renderMsgs(kind, !near);
      if (kind === 'channel' && S.chInfo && S.chInfo.key === key && !S.chInfo.day.some((x) => x.id === m.id)) {
        S.chInfo.day.push(m);
        const mc = S.chInfo.detail && S.chInfo.detail.message_counts; if (mc) { mc.last_1h++; mc.last_24h++; mc.last_48h++; mc.last_7d++; mc.all_time++; }
      }
      renderInfoConversation(kind, key);
    }
    if (!m.outgoing) { markRead(kind, key); seeMentions(); }
  } else if (!m.outgoing) {
    const k = `${uKind(kind)}-${key}`; if (!muted) S.unreads.counts[k] = (S.unreads.counts[k] || 0) + 1;
  }
  renderLists();
}
// An advert packet carries the sender's public key, so the radio's own RSSI/SNR for it is the real link quality to that node.
// MeshCore frame: header (route type bits 0-1, payload type bits 2-5), 4 transport bytes for route types 0 and 3, path-length byte (low 6 bits = hops), path, payload.
function heardFromPacket(d) {
  try {
    const h = String(d.data || ''); if (h.length < 20 || d.rssi == null) return;
    const b = (i) => parseInt(h.substr(i * 2, 2), 16), head = b(0), rt = head & 3, type = (head >> 2) & 15;
    if (type !== 4) return;
    let i = 1 + (rt === 0 || rt === 3 ? 4 : 0); const hops = b(i) & 63, size = (b(i) >> 6) + 1; i += 1 + hops * size;
    const key = h.substr(i * 2, 64).toLowerCase(); if (key.length !== 64) return;
    const c = S.contacts.find((x) => x.public_key.toLowerCase() === key); if (!c) return;
    const rec = { t: d.timestamp || Math.floor(Date.now() / 1000), rssi: d.rssi, snr: d.snr, hops };
    S.heard[c.public_key] = rec; store.set('heard', S.heard);
    const r = route(); if (r.kind === 'repeater' && r.key === c.public_key) openRepeater(c.public_key);
  } catch (e) { /* a packet we cannot read is ignored */ }
}
// Top repeater links: the neighbor list the roof repeater reports (one short radio request, only when asked), strongest first.
const STRONG_SNR = 5;   // dB; SF7 decodes down to about -7.5, so 5 and up is a solid link
async function askLinks(key) {
  const r = await post(`/api/contacts/${encodeURIComponent(key)}/repeater/neighbors`, {});
  const items = (r.neighbors || []).map((n) => {
    const c = S.contacts.find((x) => x.public_key.toLowerCase().startsWith(String(n.pubkey_prefix).toLowerCase()));
    return { name: n.name || (c && c.name) || String(n.pubkey_prefix), snr: n.snr, ago: n.last_heard_seconds };
  });
  S.links[key] = { t: Math.floor(Date.now() / 1000), items }; store.set('links', S.links);
}
function linksBlock(key) {
  const L = S.links[key], box = el('div', { class: 'kvs' }, el('div', { class: 'lbl', text: 'TOP REPEATER LINKS' }));
  const btn = liveAskBtn(key, 'links', L && L.items ? 'Refresh from the repeater' : 'Ask the repeater who it hears', () => askLinks(key));
  if (L && L.items) {
    const all = L.items.slice().sort((a, b) => b.snr - a.snr), strong = all.filter((n) => n.snr >= STRONG_SNR), weak = all.filter((n) => n.snr < STRONG_SNR);
    const tone = (v) => TONES[sigRate(v, null)];
    const row = (n) => el('div', {}, el('div', { class: 'kv' },
      el('span', { style: 'color:var(--ink, #eaf1fb);display:flex;align-items:center;gap:7px' }, el('i', { style: `width:8px;height:8px;border-radius:50%;background:${tone(n.snr)};flex:none` }), n.name),
      el('span', { title: sigTip(n.snr, null), style: `color:${tone(n.snr)};font-weight:600` }, `${sigRate(n.snr, null)} `, el('small', { class: 'when', text: `SNR ${n.snr}${n.ago != null ? ` \u00b7 heard ${dur(n.ago)} ago` : ''}` }))),
      el('div', { class: 'bar' }, el('i', { style: `width:${Math.max(4, Math.min(100, Math.round((n.snr + 10) * 100 / 25)))}%;background:${tone(n.snr)}` })));
    if (strong.length) strong.slice(0, 8).forEach((n) => box.append(row(n))); else box.append(el('div', { class: 'note', text: `No link at SNR ${STRONG_SNR} or better` }));
    if (weak.length || strong.length > 8) {
      const rest = weak.concat(strong.slice(8)), holder = el('div', { style: 'display:none;flex-direction:column;gap:8px' }, ...rest.map(row));
      const t = el('button', { class: 'more', type: 'button', text: `Show ${rest.length} weaker`, onclick: () => { const open = holder.style.display === 'none'; holder.style.display = open ? 'flex' : 'none'; t.textContent = open ? 'Hide weaker' : `Show ${rest.length} weaker`; } });
      box.append(t, holder);
    }
    box.append(el('div', { class: 'note', text: `Reported by the repeater ${ago(L.t)}: ${all.length} repeaters heard.` }));
  }
  box.append(btn); return box;
}
// acks and repeats arrive after the message itself: refresh the open conversation's status data
let ackTimer = null;
function refreshSoon() {
  clearTimeout(ackTimer);
  ackTimer = setTimeout(async () => {
    const r = route(); if ((r.kind !== 'channel' && r.kind !== 'dm') || !r.key || !$('msgs')) return;
    try {
      const rows = await get(`/api/messages?type=${r.kind === 'channel' ? 'CHAN' : 'PRIV'}&conversation_key=${encodeURIComponent(r.key)}&limit=40`);
      let changed = false;
      (rows.items || rows).forEach((row) => { const m = S.msgs.find((x) => x.id === row.id); if (m && (m.acked !== row.acked || m.delivery_hops !== row.delivery_hops || (m.paths || []).length !== (row.paths || []).length)) { m.acked = row.acked; m.delivery_hops = row.delivery_hops; m.paths = row.paths; changed = true; } });
      if (changed) { const b = $('msgs'), near = b.scrollHeight - b.scrollTop - b.clientHeight < 160; renderMsgs(r.kind, !near); }
    } catch (e) { /* try again on the next event */ }
  }, 700);
}
function onEvent(ev) {
  const d = ev.data ?? ev.payload ?? ev;
  switch (ev.type) {
    case 'health': S.health = d; renderStatus(); break;
    case 'raw_packet': heardFromPacket(d); break;
    case 'message_acked': refreshSoon(); break;
    case 'message': onMessage(d.message || d); break;
    case 'contact': { const i = S.contacts.findIndex((c) => c.public_key === d.public_key); if (i >= 0) S.contacts[i] = d; else S.contacts.push(d); renderLists(); if (route().kind === 'nodes') renderNodes(); break; }
    case 'contact_deleted': S.contacts = S.contacts.filter((c) => c.public_key !== d.public_key); renderLists(); break;
    case 'channel': { const i = S.channels.findIndex((c) => c.key === d.key); if (i >= 0) S.channels[i] = d; else S.channels.push(d); renderLists(); paintScope(d.key); { const r = route(); if (r.kind === 'channel' && r.key === d.key && !r.sub) renderInfoConversation('channel', d.key); } break; }
    case 'channel_deleted': S.channels = S.channels.filter((c) => c.key !== d.key); renderLists(); break;
    case 'error': toast([d.message, d.details].filter(Boolean).join('. '), true); break;   // a problem the back end reports on its own
    case 'personal_settings': applyPersonal(d); break;
    default: break;
  }
}
function connectWS() {
  const ws = new WebSocket(`${C.api.replace(/^http/, 'ws')}/api/ws`);
  let timer;
  ws.onopen = () => { timer = setInterval(() => { try { ws.send('ping'); } catch (e) { /* closing */ } }, 30000); if (S.wsDown) { S.wsDown = false; if (onPhone()) catchUp(false); else refreshAll(); } renderStatus(); };
  ws.onmessage = (e) => { if (ws.replaced) return; let ev; try { ev = JSON.parse(e.data); } catch (x) { return; } if (ev && ev.type) onEvent(ev); };
  ws.onclose = () => { clearInterval(timer); if (ws.replaced) return; window.meshAuth.lost(); S.wsDown = true; renderStatus(); S.wsTimer = setTimeout(connectWS, 3000); };
  ws.onerror = () => ws.close();
  S.ws = ws;
}
async function loadBase() {
  await loadPersonal();   // first: the mentions and the sidebar depend on it
  const [channels, contacts, unreads, health, settings, radio] = await Promise.all([
    get('/api/channels'), getAllContacts(), get('/api/read-state/unreads'), get('/api/health'), get('/api/settings'), get('/api/radio/config').catch(() => null)]);
  Object.assign(S, { channels, contacts, unreads, health, settings, radio, loaded: true });
  get('/api/repeater-credentials').then((c) => { S.creds = c || {}; renderLists(); }).catch(() => { /* older back end: no saved logins */ });
  loadMentions().then(() => { S.mentionsLoaded = true; seeMentions(); renderLists(); if (route().kind === 'mentions') renderMentions(); });
  const rf = roof();
  if (onPhone()) PH.loadPreviews();
  if (rf) get(`/api/contacts/${rf.public_key}/repeater/telemetry-history`).then((h) => { const l = h.slice().sort((a, b) => b.timestamp - a.timestamp)[0]; if (l) { S.roofLast = { battery: l.data.battery_volts }; renderLists(); } }).catch(() => {});
}
async function refreshAll() { try { await loadBase(); renderStatus(); render(); } catch (e) { /* retry on the next event */ } }
// Back in front (phones): fetch what was missed without redrawing the screen, so a half-typed message and the place in a list stay.
// `fresh` also opens a new live connection, as a phone may have dropped the old one without saying so.
let catching = false;
async function catchUp(fresh) {
  if (catching || !S.ws) return;
  catching = true;
  if (fresh) { clearTimeout(S.wsTimer); S.ws.replaced = true; S.ws.close(); S.wsDown = false; connectWS(); }
  try {
    await loadBase(); renderStatus(); renderLists();
    const r = route();
    if ((r.kind === 'channel' || r.kind === 'dm') && r.key && !r.sub) await mergeLatest(r);
    else if (r.kind === 'nodes') renderNodes();
  } catch (e) { /* the live connection retries by itself */ }
  catching = false;
}
// the newest messages of the open conversation, added to the ones on screen; after a long gap they replace them ("Load older" has the rest)
async function mergeLatest(r) {
  if (!$('msgs')) return;
  const rows = await get(`/api/messages?type=${r.kind === 'channel' ? 'CHAN' : 'PRIV'}&conversation_key=${encodeURIComponent(r.key)}&limit=${C.pageSize}`);
  const now = route(); if (now.kind !== r.kind || now.key !== r.key || !$('msgs')) return;
  const have = new Map(S.msgs.map((m) => [m.id, m])), joined = rows.some((m) => have.has(m.id));
  if (!joined && rows.length >= C.pageSize) { have.clear(); S.hasMore = true; }
  rows.forEach((m) => have.set(m.id, m));
  S.msgs = [...have.values()].sort((a, b) => a.received_at - b.received_at || a.id - b.id);
  const b = $('msgs'), near = b.scrollHeight - b.scrollTop - b.clientHeight < 160;
  renderMsgs(r.kind, !near); renderInfoConversation(r.kind, r.key); markRead(r.kind, r.key); seeMentions(); renderLists();
}

// the width the node list keeps free for its scrollbar (0 where scrollbars float over the page), for style.css
function measureScrollbar() {
  const box = el('div', { style: 'position:absolute;top:-99px;width:50px;height:50px;overflow-y:auto;scrollbar-gutter:stable;color-scheme:dark' });   // as .tbl is styled
  document.body.append(box); document.documentElement.style.setProperty('--sbw', `${box.offsetWidth - box.clientWidth}px`); box.remove();
}
// what the phone layout (phone.js) borrows from this file
const refreshUnreads = () => get('/api/read-state/unreads').then((u) => { S.unreads = u; renderLists(); }).catch(() => { /* the minute timer tries again */ });
const phoneUi = () => ({ C, S, el, $, store, route, go, get, post, toast, short, ago, dateShort, hm, kv, colorFor, initial, TYPE, DM_STEP, unread, lastTime, contactByKey, chatLists, isBlocked, unreadMentions, refreshUnreads, channelMenuItems, dmMenuItems, nodeMenuItems, loginBadge,
  radioWord, toggleFavorite, toggleMute, setHidden, addChannelDialog, addContactDialog, alertsDialog, alertPrefs, openCtx, closeCtx, setMain, setInfo, sigNode, scopeButton, mentionsUnread, activeMentions, renderLists, renderNodes, renderInfoConversation,
  loadChannelInfo, loadRadioUsage, routeDetail, drawToolOut, discoverTool, traceTool, copyContact, contactLink, routingDialog, catchUp, iconBadge, redrawAll: () => { renderStatus(); render(); }, SETTINGS: window.meshSettingsTabs || [] });
async function start() {
  measureScrollbar(); buildShell();
  if (window.meshPhone) { PH = window.meshPhone(phoneUi()); PH.apply(); }
  if (await window.meshAuth.gate(C.api)) return;   // sign-in is on and this device is not signed in
  await loadPrefs();
  setMain(el('div', { class: 'empty' }, el('h2', { text: 'Connecting…' }), `Talking to the back end at ${C.api}`));
  try { await loadBase(); }
  catch (e) {
    setMain(el('div', { class: 'err' }, el('b', { text: 'Cannot reach the back end. ' }), `${e.message}. Is it running at ${C.api}?`, el('div', { style: 'margin-top:10px' }, el('button', { class: 'btn', text: 'Try again', onclick: () => location.reload() }))));
    return;
  }
  renderStatus(); window.addEventListener('hashchange', render); connectWS(); render();
  if (PH) PH.started();
  setupTools().offer();   // a new install gets the setup guide
  setInterval(() => { get('/api/health').then((h) => { S.health = h; renderStatus(); }).catch(() => {}); get('/api/read-state/unreads').then((u) => { S.unreads = u; renderLists(); }).catch(() => {}); }, 60000);
}
start();
})();
