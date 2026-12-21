// MeshChat phone layout: bottom tabs (Chats, Unread, Radio), and every chat, node and repeater as a full screen. app.js hands in its own
// helpers as `ui` and asks this file only when on() is true: touch screens up to 800 px wide, and phones held sideways. A desktop never is.
(() => {
'use strict';
const QUERY = '(pointer: coarse) and (max-width: 800px), (pointer: coarse) and (max-height: 500px) and (max-width: 1000px)';
const ICONS = {
  chats: '<path d="M4 6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-6l-5 4v-4a3 3 0 0 1-2-3z"/>',
  nodes: '<circle cx="12" cy="12" r="2"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 4.9a10 10 0 0 1 0 14.2"/>',
  unread: '<path d="M4 13.5 6.5 5h11l2.5 8.5V19H4zM4 13.5h4.5l1.5 2.5h4l1.5-2.5H20"/>',
  done: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 9.5"/>',
  radio: '<rect x="4" y="8" width="16" height="13" rx="3"/><path d="M8 8 16 3M8 13h5M8 16.5h5"/><circle cx="16.5" cy="14.8" r="1.6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  back: '<path d="M15 4 7 12l8 8"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.1"/>',
  more: '<path d="M5.5 12h.1M12 12h.1M18.4 12h.1" stroke-width="3.2"/>',
  star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1.1 5.8-5.3-2.9-5.3 2.9 1.1-5.8-4.3-4.1 5.9-.8z"/>',
  mute: '<path d="M6 17V11a6 6 0 0 1 9.5-4.9M18 11v6H8M10 20.5h4M4 4l16 16"/>',
  bell: '<path d="M6 9.5a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4s2-1.5 2-6.5M10 19.5a2.2 2.2 0 0 0 4 0"/>',
  hide: '<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zM4 4l16 16"/>',
  show: '<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.5"/>',
  share: '<path d="M12 15V4M8 7.5 12 4l4 3.5M6 11H5v9h14v-9h-1"/>',
  trace: '<path d="M5 19c7 0 0-14 7-14s0 14 7 14"/>',
  chart: '<path d="M4 20V4M4 20h16M7 15l4-5 3 3 5-7"/>'
};
const SWIPE_W = 76;   // width of one swipe button, as in phone.css
const FOUND_MAX = 30;   // how many nodes without a chat a search of Chats lists

window.meshPhone = (ui) => {
  const { S, el, $ } = ui;
  const media = window.matchMedia(QUERY);
  const on = () => media.matches;
  const icon = (name, size) => {
    const s = el('span', { class: 'ic', 'aria-hidden': 'true' });
    s.innerHTML = `<svg viewBox="0 0 24 24" width="${size || 24}" height="${size || 24}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
    return s;
  };
  const iconBtn = (name, label, run) => el('button', { class: 'pib', type: 'button', 'aria-label': label, onclick: (e) => run(e.currentTarget) }, icon(name));
  const nameOf = (c) => c.name || ui.short(c.public_key);
  const sheet = (menu) => ui.openCtx(0, 0, menu);
  const ago = (t) => ui.ago(t).replace(' ago', '');

  // ---------- where we are: the tab bar, and a trail for the Back button ----------
  const trail = [];
  let replacing = false, leaving = false, shownHash = null, chatsTop = 0, unreadTop = 0;
  const parts = (hash) => { const [kind, key, sub] = String(hash).replace(/^#\/?/, '').split('/'); return { kind: kind || 'chats', key: key ? decodeURIComponent(key) : null, sub }; };
  const isTab = (r) => ['chats', 'unread', 'radio'].includes(r.kind) && !r.key;
  function track() {
    const h = location.hash;
    if (replacing) { trail.length = 0; trail.push(h); replacing = false; }
    else if (trail.length > 1 && trail[trail.length - 2] === h) trail.pop();
    else if (trail[trail.length - 1] !== h) trail.push(h);
  }
  const replace = (hash) => { replacing = true; location.replace(hash); };
  const back = (parent) => { if (trail.length > 1) history.back(); else replace(parent); };
  // a removed node: go back to the last screen that is not about it, so that Back never returns to it
  function leave(key) {
    if (leaving || parts(location.hash).key !== key) return;
    leaving = true;
    let i = trail.length - 1; while (i >= 0 && parts(trail[i]).key === key) i--;
    if (i < 0) { replace('#/chats'); return; }
    const steps = trail.length - 1 - i; trail.length = i + 1; history.go(-steps);
  }
  function screen() {
    if (!on()) return;
    leaving = false;
    const lists = $('lists');
    if (lists && document.body.classList.contains('at-chats')) chatsTop = lists.scrollTop;
    const now = parts(location.hash);
    track();
    if (location.hash !== shownHash) {   // a question or dialog belongs to the screen it was opened on
      shownHash = location.hash; ui.closeCtx();
      document.querySelectorAll('.dlg-back .dlg-btns .btn[type=button]').forEach((b) => b.click());
      openRow = null; dragging = false;
    }
    const atChats = now.kind === 'chats';
    document.body.classList.toggle('at-chats', atChats);
    document.body.classList.toggle('has-tabs', isTab(now));
    document.body.classList.remove('typing', 'menu');
    if (tabs) tabs.querySelectorAll('.tab').forEach((t) => { const mine = t.dataset.tab === now.kind; t.classList.toggle('on', mine); if (mine) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); });
    if (atChats) requestAnimationFrame(() => { if ($('lists')) $('lists').scrollTop = chatsTop; });
  }

  // ---------- headers ----------
  const PARENT = { channel: '#/chats', dm: '#/chats', mentions: '#/chats', nodes: '#/nodes', repeater: '#/nodes', settings: '#/radio', radio: '#/radio' };   // the list of nodes itself goes back to Chats
  function labelFor(hash) {
    const r = parts(hash);
    if (r.kind === 'chats') return 'Chats';
    if (r.kind === 'nodes') return r.key ? 'Details' : 'Nodes';
    if (r.kind === 'channel') { const c = S.channels.find((x) => x.key === r.key); return r.sub ? 'Details' : (c ? c.name : 'Chat'); }
    if (r.kind === 'dm') { const c = ui.contactByKey(r.key); return c ? nameOf(c) : 'Chat'; }
    return { unread: 'Unread', radio: 'Radio', mentions: 'Mentions', repeater: 'Repeater', settings: 'Settings' }[r.kind] || 'Back';
  }
  // the header of a full screen: Back, the name on one line, and that screen's own buttons
  function head(title, sub, extra) {
    const r = ui.route();
    if (r.kind === 'settings') { const tab = ui.SETTINGS.find((t) => t[0] === r.key) || ui.SETTINGS[0]; title = tab[1]; sub = ''; }
    const parent = r.sub === 'info' ? `#/${r.kind}/${r.key}` : (r.kind === 'nodes' && !r.key ? null : PARENT[r.kind]) || '#/chats';
    const from = trail.length > 1 ? trail[trail.length - 2] : parent, toChats = parts(from).kind === 'chats';
    const label = labelFor(from);
    return el('div', { class: 'head phead' },
      el('button', { class: 'pback', type: 'button', 'aria-label': `Back to ${label}`, onclick: () => back(parent) }, icon('back'),
        toChats ? badge(el('em', { class: 'pbadge', id: 'backBadge' }), waiting(r.key).total) : el('span', { class: 'pback-text', text: label })),
      el('div', { class: 'ptitle' }, typeof title === 'string' ? el('h1', { text: title }) : title, sub ? (typeof sub === 'string' ? el('div', { class: 'sub', text: sub }) : sub) : null),
      el('div', { class: 'pacts' }, ...(extra || []).filter(Boolean)));
  }
  const connText = () => el('span', { class: 'ph-conn conn-text', role: 'status' });
  // the header of a tab's own screen
  const large = (title, ...actions) => el('div', { class: 'head plarge' }, el('h1', { text: title }), ...actions);
  function chatHead(kind, key, title) {
    const ch = kind === 'channel' ? S.channels.find((c) => c.key === key) : null, ct = kind === 'dm' ? ui.contactByKey(key) : null;
    const sub = ch ? '' : ct && ct.last_seen ? `Direct message · heard ${ui.ago(ct.last_seen)}` : kind === 'dm' ? 'Direct message' : '';
    // a channel's name and its scope button share one line, from the left
    const name = ch ? el('div', { class: 'ptitle-row' }, el('h1', { text: title }), el('div', { class: 'scope-sub' }, ui.scopeButton(ch)), ch.muted ? el('span', { class: 'ptitle-muted', role: 'img', 'aria-label': 'Muted' }, icon('mute', 18)) : null) : title;
    const href = kind === 'channel' ? `#/channel/${key}/info` : `#/nodes/${key}`;
    return head(name, sub, [kind === 'channel' || ct ? el('a', { class: 'pib', href, 'aria-label': 'Details' }, icon('info')) : null]);
  }
  // the "..." button of a node or repeater screen: favorite, the saved login, remove
  const menuBtn = (c, withDetails) => (c ? iconBtn('more', `Actions for ${nameOf(c)}`, () => sheet({ name: nameOf(c), items: [
    ...(withDetails ? [{ text: 'Node details', run: () => ui.go(`#/nodes/${c.public_key}`) }] : []),
    { text: c.favorite ? 'Remove from favorites' : 'Add to favorites', run: () => ui.toggleFavorite('contact', c.public_key) },
    ...ui.nodeMenuItems(c).filter((i) => !i.head)] })) : null);

  // ---------- Chats ----------
  const last = {};   // the newest message of each conversation, for the line under its name
  const noteMessage = (m) => { const k = `${m.type}-${m.conversation_key}`; if (!last[k] || m.received_at >= last[k].received_at) last[k] = m; };
  async function loadPreviews() {
    try { (await ui.get('/api/messages?limit=500')).forEach(noteMessage); ui.renderLists(); } catch (e) { /* names without a preview */ }
  }
  function preview(type, key) {
    const m = last[`${type}-${key}`]; if (!m || ui.isBlocked(m)) return '';
    const who = m.outgoing ? 'You: ' : type === 'CHAN' && m.sender_name ? `${m.sender_name}: ` : '';
    let text = m.text || '';
    const own = m.outgoing ? (S.radio && S.radio.name) : m.sender_name;
    if (own && text.startsWith(`${own}: `)) text = text.slice(own.length + 2);
    return `${who}${text}`;
  }

  // the block list changed: drop what it hides, then ask again for the counts and the lines under the names
  function blockChanged() {
    Object.keys(last).forEach((k) => { if (ui.isBlocked(last[k])) delete last[k]; });
    asked.clear(); loadPreviews(); ui.refreshUnreads();
  }

  let openRow = null, dragging = false, redraw = false;
  function closeSwipes(except) {
    document.querySelectorAll('.swipe.open').forEach((w) => { if (w.dataset.key !== except) w.classList.remove('open'); });
    if (openRow !== except) openRow = null;
  }
  // a row that slides left to show its buttons; up and down still scrolls, and the screen's left edge is left to Safari's Back
  function swipeable(wrap, face, key, width) {
    let x0 = 0, y0 = 0, base = 0, at = 0, mode = null, moved = false;
    face.addEventListener('pointerdown', (e) => {
      moved = false;
      if (e.pointerType === 'mouse' || e.clientX < 24) { mode = null; return; }
      x0 = e.clientX; y0 = e.clientY; base = openRow === key ? -width : 0; at = base; mode = 'wait';
    });
    face.addEventListener('pointermove', (e) => {
      if (!mode) return;
      const dx = e.clientX - x0, dy = e.clientY - y0;
      if (mode === 'wait') {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (Math.abs(dx) <= Math.abs(dy) * 1.2) { mode = null; return; }
        mode = 'slide'; dragging = true; moved = true; closeSwipes(key); wrap.classList.add('drag');
        try { face.setPointerCapture(e.pointerId); } catch (x) { /* the pointer is gone */ }
      }
      at = Math.max(-width, Math.min(0, base + dx)); face.style.transform = `translateX(${at}px)`;
    });
    const end = () => {
      if (mode !== 'slide') { mode = null; return; }
      mode = null; dragging = false;
      const open = at < -width * 0.4; openRow = open ? key : null;
      wrap.classList.remove('drag'); wrap.classList.toggle('open', open); face.style.transform = '';
      if (redraw) { redraw = false; setTimeout(ui.renderLists, 200); }
    };
    face.addEventListener('pointerup', end); face.addEventListener('pointercancel', end);
    face.addEventListener('click', (e) => {   // a slide is not a tap, and a tap beside open buttons only closes them
      if (moved || openRow) { e.preventDefault(); if (!moved) closeSwipes(null); moved = false; }
    });
  }
  function chatRow(o) {
    const face = el('a', { class: `prow${o.unread ? ' unread' : ''}${o.dim ? ' dim' : ''}${o.alert ? ' alert' : ''}`, href: o.href, draggable: 'false' },
      el('span', { class: 'av', style: `background:${o.color}`, 'aria-hidden': 'true' }, o.mark || o.initial),
      el('span', { class: 'grow' },
        el('span', { class: 'ln1' }, el('b', { text: o.name }), o.fav ? el('span', { class: 'fav-star', title: 'Favorite', 'aria-label': 'Favorite', text: '★' }) : null,
          o.muted ? el('span', { class: 'mute-ico', 'aria-label': 'Muted', text: 'muted' }) : null),
        o.preview ? el('small', { text: o.preview }) : null),
      el('span', { class: 'rt' }, o.time ? el('span', { class: 'when', text: o.time }) : null, o.unread ? el('span', { class: 'pill', text: o.unread > 99 ? '99+' : o.unread }) : null));
    if (!o.actions) return face;
    const wrap = el('div', { class: `swipe${openRow === o.key ? ' open' : ''}`, 'data-key': o.key, style: `--swipe:${o.actions.length * SWIPE_W}px` },
      el('div', { class: 'sw-acts' }, o.actions.map((a) => el('button', { type: 'button', class: `sw-a ${a.cls}`, 'aria-label': `${a.label} ${o.name}`, onclick: () => { openRow = null; wrap.classList.remove('open'); a.run(); } }, icon(a.icon, 20), el('span', { text: a.label })))),
      face);
    swipeable(wrap, face, o.key, o.actions.length * SWIPE_W);
    return wrap;
  }
  // ---------- what is waiting: unread conversations and unseen mentions, without muted or hidden channels and blocked senders ----------
  function waiting(skip) {
    const newest = (kind, id) => (a, b) => ui.lastTime(kind, b[id]) - ui.lastTime(kind, a[id]);
    const dms = S.contacts.filter((c) => c.public_key !== skip && ui.unread('dm', c.public_key) && !ui.isBlocked({ sender_key: c.public_key, sender_name: c.name })).sort(newest('dm', 'public_key'));
    const channels = S.channels.filter((c) => c.key !== skip && !c.muted && !S.hiddenCh.has(c.key) && ui.unread('channel', c.key)).sort(newest('channel', 'key'));
    const mentions = ui.unreadMentions().filter((m) => m.conversation_key !== skip && !ui.isBlocked(m) && !(m.type === 'CHAN' && (S.channels.find((c) => c.key === m.conversation_key) || {}).muted));
    const total = dms.reduce((n, c) => n + ui.unread('dm', c.public_key), 0) + channels.reduce((n, c) => n + ui.unread('channel', c.key), 0);
    return { dms, channels, mentions, total: total || mentions.length };
  }
  function badge(n, count) { if (n) { n.textContent = count > 99 ? '99+' : String(count || ''); n.hidden = !count; } return n; }
  function badges() {
    const r = ui.route(), all = waiting(), b = $('unreadBadge');
    badge(b, all.total);
    if (b) b.classList.toggle('alert', all.mentions.length > 0);
    badge($('backBadge'), waiting(r.key).total);
  }
  const channelLine = (c) => ({ href: `#/channel/${c.key}`, name: c.name, color: ui.colorFor(c.name), initial: '#',
    preview: preview('CHAN', c.key), time: ui.lastTime('channel', c.key) ? ago(ui.lastTime('channel', c.key)) : '', fav: c.favorite });
  const dmLine = (c) => ({ href: `#/dm/${c.public_key}`, name: nameOf(c), color: ui.colorFor(c.name), initial: ui.initial(c.name),
    preview: preview('PRIV', c.public_key), time: ui.lastTime('dm', c.public_key) ? ago(ui.lastTime('dm', c.public_key)) : 'new', fav: c.favorite });
  // the newest message of a waiting conversation that the first load did not reach
  const asked = new Set();
  function wantPreview(type, key) {
    const k = `${type}-${key}`; if (last[k] || asked.has(k)) return;
    asked.add(k);
    ui.get(`/api/messages?type=${type}&conversation_key=${encodeURIComponent(key)}&limit=1`).then((rows) => { rows.forEach(noteMessage); if (rows.length) ui.renderLists(); }).catch(() => asked.delete(k));
  }

  // ---------- Unread: everything waiting in one list, direct messages first ----------
  function fillUnread(body) {
    const w = waiting(), n = w.mentions.length, top = unreadTop;
    body.textContent = '';
    w.dms.forEach((c) => { wantPreview('PRIV', c.public_key); body.append(chatRow(Object.assign(dmLine(c), { unread: ui.unread('dm', c.public_key) }))); });
    if (n) body.append(chatRow({ href: '#/mentions', name: 'Mentions', color: 'var(--warn)', initial: '@', preview: `${n} new message${n === 1 ? ' that names' : 's that name'} you`, unread: n, alert: true }));
    w.channels.forEach((c) => { wantPreview('CHAN', c.key); body.append(chatRow(Object.assign(channelLine(c), { unread: ui.unread('channel', c.key) }))); });
    if (!body.firstChild) body.append(el('div', { class: 'pcaught' }, icon('done', 56), el('h2', { text: 'All caught up' }),
      el('p', { text: 'Nothing is waiting. New direct messages, channel messages and mentions show up here.' }),
      el('p', { class: 'note', text: 'Muted and hidden channels and blocked senders are left out.' })));
    body.scrollTop = top;
  }
  function unreadScreen() {
    const body = el('div', { class: 'unread-page', id: 'unreadPage', onscroll: () => { unreadTop = body.scrollTop; } });
    ui.setMain(large('Unread', connText()), body); fillUnread(body); status(); badges();
  }

  // ---------- Chats ----------
  const nodeCounts = () => { const reps = S.contacts.filter((c) => c.type === 2).length; return `${reps} repeater${reps === 1 ? '' : 's'} · ${S.contacts.length - reps} others`; };
  // a search of Chats also finds the people and repeaters there is no chat with yet: a person opens a new chat, any other node its details
  function found(box, q, L) {
    const chatted = new Set([...L.recent, ...L.old].map((c) => c.public_key)), byKey = /^[0-9a-f]{6,}$/.test(q);
    const hits = S.contacts.filter((c) => !chatted.has(c.public_key) && (String(c.name || '').toLowerCase().includes(q) || (byKey && c.public_key.toLowerCase().startsWith(q))))
      .sort((a, b) => (b.favorite - a.favorite) || ((b.last_seen || 0) - (a.last_seen || 0)));
    box.append(el('div', { class: 'pgroup' }, el('span', { text: 'People and repeaters' }), el('span', { class: 'cnt', text: String(hits.length) })));
    hits.slice(0, FOUND_MAX).forEach((c) => box.append(chatRow({ href: c.type === 1 ? `#/dm/${c.public_key}` : `#/nodes/${c.public_key}`, name: nameOf(c), color: ui.colorFor(c.name), initial: ui.initial(c.name), fav: c.favorite,
      preview: `${c.type === 1 ? 'User' : ui.TYPE[c.type] || 'Node'} · heard ${ui.ago(c.last_seen)}` })));
    if (hits.length > FOUND_MAX) box.append(el('div', { class: 'note pnote', text: `${hits.length - FOUND_MAX} more. Type more of the name.` }));
    if (!hits.length) box.append(el('div', { class: 'note pnote', text: 'No other node matches' }));
  }
  function chats(box) {
    const L = ui.chatLists(S.q), q = S.q, fold = S.fold, top = box.scrollTop;
    const closed = (key) => !q && !!fold[key];   // a search shows its matches, folded or not
    const group = (key, title, count) => el('button', { class: 'pgroup', type: 'button', 'aria-expanded': String(!closed(key)), onclick: () => { if (q) return; fold[key] = !fold[key]; ui.store.set('fold', fold); ui.renderLists(); } },
      el('span', { class: 'chev', 'aria-hidden': 'true', text: closed(key) ? '▸' : '▾' }), el('span', { text: title }), el('span', { class: 'cnt', text: String(count) }));
    const channelRow = (c, hidden) => chatRow(Object.assign(channelLine(c), { key: `ch-${c.key}`, dim: hidden, unread: c.muted && !hidden ? 0 : ui.unread('channel', c.key), muted: c.muted,
      actions: [{ cls: 'fav', icon: 'star', label: c.favorite ? 'Unfavorite' : 'Favorite', run: () => ui.toggleFavorite('channel', c.key) },
        { cls: 'mu', icon: c.muted ? 'bell' : 'mute', label: c.muted ? 'Unmute' : 'Mute', run: () => ui.toggleMute(c) },
        hidden ? { cls: 'hd', icon: 'show', label: 'Show', run: () => ui.setHidden(c.key, false) }
          : { cls: 'hd', icon: 'hide', label: 'Hide', run: () => sheet({ name: c.name, confirm: ui.channelMenuItems(c).find((i) => i.id === 'hide') }) }] }));
    const dmRow = (c, dim) => chatRow(Object.assign(dmLine(c), { key: `dm-${c.public_key}`, dim, unread: ui.unread('dm', c.public_key),
      actions: [{ cls: 'fav', icon: 'star', label: c.favorite ? 'Unfavorite' : 'Favorite', run: () => ui.toggleFavorite('contact', c.public_key) },
        { cls: 'mu', icon: 'more', label: 'More', run: () => sheet({ name: nameOf(c), items: ui.dmMenuItems(c) }) }] }));
    const empty = (text) => el('div', { class: 'note pnote', text });
    const mu = ui.mentionsUnread(), ma = ui.activeMentions().length;
    box.textContent = '';
    box.append(chatRow({ href: '#/mentions', name: 'Mentions', color: 'var(--warn)', initial: '@', preview: ma ? `${ma} message${ma === 1 ? '' : 's'} that name you` : 'Nothing new', unread: mu, alert: mu > 0 }));
    if (!q) box.append(chatRow({ href: '#/nodes', name: 'All nodes', color: 'var(--accent-bg)', mark: icon('nodes', 24), preview: nodeCounts() }));
    box.append(group('ch', 'Channels', L.shown.length));
    if (!closed('ch')) {
      L.shown.forEach((c) => box.append(channelRow(c, false)));
      if (q) L.hidden.forEach((c) => box.append(channelRow(c, true)));
      if (!L.shown.length && !(q && L.hidden.length)) box.append(empty(q ? 'No channel matches' : 'All channels are hidden (see Radio, People and channels)'));
    }
    box.append(group('dm', 'Direct messages', L.recent.length));
    if (!closed('dm')) {
      L.recent.forEach((c) => box.append(dmRow(c, false)));
      if (!L.recent.length && !q) box.append(empty(`Nothing in the last ${ui.C.dmHideDays} days`));
      if (L.old.length) {
        if (q) L.old.forEach((c) => box.append(dmRow(c, true)));
        else {
          const open = Math.min(S.olderShown, L.old.length), left = L.old.length - open, next = Math.min(ui.DM_STEP, left);
          L.old.slice(0, open).forEach((c) => box.append(dmRow(c, true)));
          const older = (text, run) => el('button', { class: 'more', type: 'button', text, onclick: () => { run(); ui.renderLists(); } });
          if (left) box.append(older(next < left ? `Show ${next}${open ? ' more' : ''} of ${left} older conversations` : `Show ${left}${open ? ' more' : ''} older conversation${left === 1 ? '' : 's'}`, () => { S.olderShown = open + ui.DM_STEP; }));
          if (open) box.append(older('Hide older conversations', () => { S.olderShown = 0; }));
        }
      }
    }
    if (q) found(box, q, L);
    box.scrollTop = top;
  }
  // called wherever the desktop redraws its sidebar: the Chats list, the unread badges, and the Unread or details screen that shows what just changed
  function renderLists(box) {
    if (dragging) { redraw = true; return; }
    chats(box); badges();
    const r = ui.route();
    if (r.kind === 'unread' && $('unreadPage')) fillUnread($('unreadPage'));
    else if (r.kind === 'channel' && r.sub === 'info') ui.renderInfoConversation('channel', r.key);
    else if (r.kind === 'nodes' && r.key && $('main').querySelector('.node-page')) ui.renderNodes();
  }

  // ---------- details screens ----------
  const listRow = (label, run, cls) => el('button', { class: `pli${cls ? ` ${cls}` : ''}`, type: 'button', onclick: run }, el('span', { class: 'grow', text: label }), icon('next', 17));
  function channelActions(c) {
    const items = ui.channelMenuItems(c).map((i) => (i.id === 'hide' && S.hiddenCh.has(c.key) ? { text: 'Show in the list', run: () => ui.setHidden(c.key, false) } : i));
    return el('div', { class: 'plist' }, items.map((i) => listRow(i.text, () => (i.ask ? sheet({ name: c.name, confirm: i }) : i.run()), i.danger ? 'danger' : '')));
  }
  function channelInfo(key) {
    const c = S.channels.find((x) => x.key === key);
    if (!c) { replace('#/chats'); return; }
    const token = ++S.openToken;
    ui.setMain(head(c.name, 'Channel details'), el('div', { id: 'detail', class: 'detail' }));
    ui.renderInfoConversation('channel', key); ui.loadChannelInfo(key, token);
  }
  // a node's details: large actions first, then the facts, then the route tools
  function nodeInfo(c, onRepeaterPage) {
    const key = c.public_key, nm = nameOf(c);
    const out = el('div', { class: 'note', 'aria-live': 'polite', 'data-tool-out': key }); ui.drawToolOut(out, S.toolRes[key]);
    const link = el('input', { type: 'text', readonly: true, value: ui.contactLink(c), 'aria-label': 'Contact link', style: 'display:none' });
    const quick = (name, label, o) => el(o.href ? 'a' : 'button', Object.assign({ class: 'pquick', type: o.href ? null : 'button' }, o), icon(name), el('span', { text: label }));
    const has = c.lat && c.lon && (Math.abs(c.lat) > 0.0001 || Math.abs(c.lon) > 0.0001);
    return el('div', { class: 'pnode' },
      el('div', { class: 'phero' }, el('span', { class: 'av', style: `background:${ui.colorFor(c.name)}`, 'aria-hidden': 'true', text: ui.initial(c.name) }),
        el('h2', { text: nm }), el('div', { class: 'sub', text: `${ui.TYPE[c.type] || 'Node'} · heard ${ui.ago(c.last_seen)}` }), ui.loginBadge(c)),
      el('div', { class: 'pquicks' },
        c.type === 1 ? quick('chats', 'Message', { href: `#/dm/${key}` }) : null,
        c.type === 2 && !onRepeaterPage ? quick('chart', 'Readings', { href: `#/repeater/${key}` }) : null,
        quick('star', c.favorite ? 'Unfavorite' : 'Favorite', { 'aria-pressed': String(!!c.favorite), onclick: () => ui.toggleFavorite('contact', key) }),
        quick('trace', 'Trace', { onclick: () => ui.traceTool(c, out) }),
        quick('share', 'Share', { onclick: () => ui.copyContact(c, link) })),
      out, link,
      el('div', { class: 'plist facts' }, ...ui.routeDetail(c), ui.kv('Last advert', c.last_advert ? `${ui.dateShort(c.last_advert)}, ${ui.hm(c.last_advert)}` : 'never'),
        ui.kv('First seen', c.first_seen ? ui.dateShort(c.first_seen) : '-'), S.radioKeys ? ui.kv('On the radio', S.radioKeys.has(key) ? 'Yes' : 'No') : null,
        ui.kv('Key', ui.short(key)), ui.kv('Position', has ? `${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}` : 'not shared')),
      el('div', { class: 'plist' }, listRow('Discover path', () => ui.discoverTool(c, out)), listRow('Routing…', () => ui.routingDialog(c)),
        has ? el('a', { class: 'pli', href: `https://www.openstreetmap.org/?mlat=${c.lat}&mlon=${c.lon}#map=14/${c.lat}/${c.lon}`, target: '_blank', rel: 'noopener' }, el('span', { class: 'grow', text: 'Show on a map' }), icon('next', 17)) : null));
  }

  // ---------- Radio ----------
  function fillRadio(body) {
    const h = S.health, r = h && h.radio_stats, cfg = S.radio;
    const state = ui.radioWord(h);
    const stat = (label, value) => el('div', {}, el('small', { text: label }), typeof value === 'string' ? el('b', { text: value }) : value);
    const live = h && h.radio_connected && r;
    const section = (key, label, sub) => el('a', { class: 'pli', href: `#/settings/${key}` }, el('span', { class: 'grow' }, el('span', { text: label }), sub ? el('small', { text: sub }) : null), icon('next', 17));
    const logins = Object.keys(S.creds).length, auto = (S.settings.tracked_telemetry_repeaters || []).length;
    const subs = { radio: cfg && cfg.radio ? `${cfg.radio.freq} MHz · ${cfg.tx_power} dBm` : '',
      repeaters: [auto ? `${auto} read automatically` : '', logins ? `${logins} saved login${logins === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') };
    const labels = { radio: 'Radio settings', repeaters: 'My repeaters' };
    const ding = ui.alertPrefs();
    body.textContent = '';
    body.append(
      el('div', { class: 'pstatus' }, el('div', { class: 'pstatus-head' }, el('span', { class: `dot ${state[1]}`, 'aria-hidden': 'true' }), el('b', { text: (cfg && cfg.name) || 'Radio' }), el('span', { class: `conn-text ${state[1]}`, text: state[0] })),
        el('div', { class: 'pstats' },
          stat('SIGNAL', live && (r.last_rssi != null || r.last_snr != null) ? ui.sigNode(r.last_snr, r.last_rssi, false) : '-'),
          stat('BATTERY', live && r.battery_mv ? `${(r.battery_mv / 1000).toFixed(2)} V` : '-'),
          stat('ON RADIO', S.radioKeys ? `${S.radioKeys.size} nodes` : '-'))),
      el('div', { class: 'plist' }, ui.SETTINGS.map(([k, l]) => section(k, labels[k] || l, subs[k]))),
      el('div', { class: 'plist' },
        alerts ? el('a', { class: 'pli', href: '#/radio/alerts' }, el('span', { class: 'grow' }, el('span', { text: 'Phone alerts' }), el('small', { text: alerts.summary() })), icon('next', 17)) : null,
        el('button', { class: 'pli', type: 'button', onclick: ui.alertsDialog }, el('span', { class: 'grow' }, el('span', { text: 'Mention sound' }), el('small', { text: ding.sound ? 'On, while MeshChat is open' : 'Off' })), icon('next', 17)),
        el('div', { class: 'pli' }, el('span', { class: 'grow', text: 'Appearance' }), el('span', { class: 'val', text: 'Follows the iPhone' }))));
  }
  function radio() {
    const body = el('div', { class: 'page radio-page', id: 'radioPage' });
    ui.setMain(large('Radio'), body); fillRadio(body);
  }
  // the radio's state changed
  function status() {
    const h = S.health, word = ui.radioWord(h)[0], state = word === 'Connected' ? '' : word;
    document.querySelectorAll('.ph-conn').forEach((t) => { t.textContent = state; t.className = `ph-conn conn-text${state && state !== 'Connecting' ? ' bad' : ''}`; });
    if ($('radioPage')) fillRadio($('radioPage'));
  }

  // the screens only a phone has; true = drawn here, app.js has nothing more to do
  function render(r) {
    if (!r.kind || r.kind === 'chats') { S.openToken++; ui.setMain(); ui.setInfo(); badges(); return true; }
    if (r.kind === 'radio' && r.key === 'alerts' && alerts) { alerts.screen(); return true; }
    if (r.kind === 'unread') { S.openToken++; unreadScreen(); ui.refreshUnreads(); return true; }
    if (r.kind === 'radio') { S.openToken++; radio(); ui.loadRadioUsage(); return true; }
    if (r.kind === 'channel' && r.key && r.sub === 'info') { channelInfo(r.key); return true; }
    return false;
  }

  // ---------- the shell ----------
  let tabs = null;
  function build() {
    if (tabs) return;
    const tab = (key, label) => el('a', { class: 'tab', 'data-tab': key, href: `#/${key}`, onclick: (e) => {
      e.preventDefault();
      if (parts(location.hash).kind !== key) replace(`#/${key}`);
      else { const list = key === 'chats' ? $('lists') : $('main').querySelector('.unread-page, .radio-page'); if (list) list.scrollTo({ top: 0, behavior: 'smooth' }); }
    } }, el('span', { class: 'tic' }, icon(key, 26), key === 'unread' ? el('em', { id: 'unreadBadge', class: 'pbadge', hidden: true }) : null), el('span', { text: label }));
    tabs = el('nav', { class: 'tabbar', 'aria-label': 'Main' }, tab('chats', 'Chats'), tab('unread', 'Unread'), tab('radio', 'Radio'));
    $('app').append(tabs);
    $('side').prepend(el('div', { class: 'head plarge side-large' }, el('h1', { text: 'Chats' }), connText(),
      iconBtn('plus', 'Add a channel or contact', () => sheet({ name: 'Add', items: [{ text: 'Add a channel', run: ui.addChannelDialog }, { text: 'Add a contact', run: () => ui.addContactDialog() }] }))));
  }
  function apply() {
    const phone = on();
    document.body.classList.toggle('phone', phone);
    if (!phone) { document.body.classList.remove('at-chats', 'has-tabs', 'typing'); }
    else build();
    const q = $('q'); if (q) { const text = phone ? 'Search chats, people, repeaters' : 'Search channels and nodes'; q.placeholder = text; q.setAttribute('aria-label', text); }
    fit();
  }

  // the keyboard and Safari's toolbar: the app is exactly as tall as what can be seen, so the message box stays above both
  const vv = window.visualViewport, root = document.documentElement.style;
  function fit() {
    if (!on() || !vv || vv.scale > 1.05) { root.removeProperty('--vvh'); root.removeProperty('--vvt'); return; }   // pinch zoom is left alone
    const msgs = $('msgs'), near = msgs && msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80;
    root.setProperty('--vvh', `${Math.round(vv.height)}px`); root.setProperty('--vvt', `${Math.round(vv.offsetTop)}px`);
    if (near) msgs.scrollTop = msgs.scrollHeight;
  }
  if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }
  const typingIn = (n) => !!n && (n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'file'].includes(n.type)));
  const typing = () => document.body.classList.toggle('typing', on() && typingIn(document.activeElement));
  document.addEventListener('focusin', typing);
  document.addEventListener('focusout', () => setTimeout(typing, 50));

  // explanations that the desktop shows on hover open in a sheet when tapped
  document.addEventListener('click', (e) => {
    if (!on()) return;
    if (openRow && !e.target.closest('.swipe')) closeSwipes(null);
    const t = e.target.closest('.m .chips, .sig[title]'); if (!t) return;
    const chips = t.classList.contains('chips');
    const lines = chips ? [...t.children].map((c) => c.getAttribute('data-tip') || c.textContent).filter(Boolean) : [t.getAttribute('title')];
    if (lines.length) sheet({ name: chips ? 'Message details' : 'Signal', text: lines.join('\n') });
  });

  // back in front: the phone may have dropped the connection without saying so, so reconnect and fetch what was missed
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (on() && hiddenAt && Date.now() - hiddenAt > 2000) ui.catchUp(true);
    hiddenAt = 0;
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted && on()) ui.catchUp(true); });
  window.addEventListener('online', () => { if (on()) ui.catchUp(true); });

  media.addEventListener('change', () => { ui.closeCtx(); apply(); ui.redrawAll(); if (on()) { loadPreviews(); started(); } });
  // phone alerts (alerts.js); made after the headers above, which its screen uses
  const alerts = window.meshAlerts ? window.meshAlerts(Object.assign({ head }, ui)) : null;
  function started() { if (on() && alerts) alerts.sync(); }

  const unreadTotal = () => waiting().total;   // the number on the Unread tab, also used for the Home Screen icon
  return { on, apply, started, screen, render, unreadTotal, renderLists, head, chatHead, menuBtn, iconBtn, icon, nodeInfo, channelActions, status, loadPreviews, noteMessage, blockChanged, leave };
};
})();
