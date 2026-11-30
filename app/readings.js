// Automatic repeater readings: which repeaters MeshChat reads by itself, and how often. The server does the reading and keeps the
// list; this is the card on Settings, Repeaters and the switch on a repeater's page. app.js hands in its own helpers as `ui`.
(() => {
'use strict';
const API = '/api/settings/tracked-telemetry';
const MAX = 8, SHOWN = 6;
const every = (h) => (h === 1 ? 'Every hour' : h === 24 ? 'Once a day' : `Every ${h} hours`);

window.meshAutoReadings = (ui) => {
  const { S, el, field, get, post, putJson, toast, short, ago, hm, dateShort, renderLists } = ui;
  const tracked = () => S.settings.tracked_telemetry_repeaters || [];
  const find = (key) => S.contacts.find((c) => c.public_key === key);
  const nameOf = (key) => { const c = find(key); return (c && c.name) || short(key); };
  const note = (text, cls) => el('div', { class: `note${cls ? ` ${cls}` : ''}`, text });
  const at = (ts) => (new Date(ts * 1000).toDateString() === new Date().toDateString() ? `at ${hm(ts)}` : `${dateShort(ts)} at ${hm(ts)}`);
  const hasRoute = (c) => !!(c && c.effective_route && c.effective_route.path_len >= 0);
  const hourly = (key) => !!(S.readSchedule && S.readSchedule.routed_hourly && hasRoute(find(key)));

  // the server's current list and timing (another browser or phone may have changed them)
  async function refresh() {
    const [settings, schedule] = await Promise.all([get('/api/settings'), get(`${API}/schedule`)]);
    S.settings = settings; S.readSchedule = schedule;
  }
  // the server only has a toggle, so look first: asking for what is already so must not undo it
  async function set(key, on) {
    await refresh();
    if (tracked().includes(key) !== on) {
      const r = await post(`${API}/toggle`, { public_key: key });
      S.settings.tracked_telemetry_repeaters = r.tracked_telemetry_repeaters; S.readSchedule = r.schedule;
    }
    renderLists();
    toast(on ? `${nameOf(key)} will be read automatically` : `Automatic readings are off for ${nameOf(key)}`);
  }
  async function save(change) {
    S.settings = await putJson('/api/settings', change, 'PATCH');
    S.readSchedule = await get(`${API}/schedule`);
    toast('Settings saved');
  }
  function when(key) {
    const s = S.readSchedule;
    if (!s) return '';
    if (hourly(key)) return `Every hour (it has a known route) · next ${at(s.next_routed_run_at)}`;
    return `${every(s.effective_hours)}${s.next_run_at ? ` · next ${at(s.next_run_at)}` : ''}`;
  }

  // ---------- the switch on a repeater's own page ----------
  function bar(key, changed) {
    const box = el('input', { type: 'checkbox' }), sub = el('small', { class: 'note' });
    const node = el('div', { class: 'auto-bar' }, el('label', { class: 'chk' }, box, el('span', { text: 'Read this repeater automatically' })), sub,
      el('a', { href: '#/settings/repeaters', text: 'All automatic readings' }));
    const draw = () => {
      const on = tracked().includes(key), full = !on && tracked().length >= MAX;
      box.checked = on; box.disabled = full;
      sub.textContent = on ? when(key) : full ? `${MAX} repeaters are already read automatically, the most there can be.` : 'Off';
    };
    box.addEventListener('change', async () => {
      const on = box.checked; box.disabled = true;
      try { await set(key, on); draw(); if (changed) changed(); }
      catch (e) { toast(`Could not change automatic readings: ${e.message}`, true); draw(); }
    });
    draw();
    refresh().then(draw).catch(() => { /* an older server, or offline: the switch shows what is known */ });
    return node;
  }

  // ---------- the card on Settings, Repeaters ----------
  function card() {
    const state = el('div', { class: 'set-form' }), list = el('div', { class: 'set-list' }), add = el('div', { class: 'set-form' });
    const node = el('section', { class: 'set-card auto-card' }, el('h2', { text: 'Automatic readings' }), note('Loading…'));
    let latest = {}, busy = false, shownOnce = false, drawnState = '', drawnList = '', drawnAdd = '';

    const readingOf = (key) => {
      const r = latest[key];
      if (!r) return 'No reading yet';
      const v = r.data && r.data.battery_volts;
      return `Last reading ${ago(r.timestamp)}${v ? ` · ${v.toFixed(2)} V` : ''}`;
    };
    // one change at a time: two quick taps on the server's toggle could undo each other
    async function act(run, button) {
      if (busy) return;
      busy = true; if (button) button.disabled = true;
      try { await run(); await load(); }
      catch (e) { toast(`Could not change automatic readings: ${e.message}`, true); drawnState = ''; }
      busy = false; if (button) button.disabled = false;
      draw();   // the buttons work again
    }
    // redrawn only when the timing changed, so an open menu is not closed under a finger
    function drawState() {
      const s = S.readSchedule, n = tracked().length, key = JSON.stringify([n, s]);
      if (key === drawnState) return;
      drawnState = key; state.textContent = '';
      if (!n) { state.append(note('Off. Switch a repeater on below and MeshChat reads it by itself, so its page has a history.')); return; }
      const pick = el('select', { 'aria-label': 'How often' }, s.options.map((h) => el('option', { value: String(h), text: every(h), selected: h === s.effective_hours })));
      pick.addEventListener('change', () => act(() => save({ telemetry_interval_hours: Number(pick.value) }), pick));
      const routed = el('input', { type: 'checkbox', checked: s.routed_hourly });
      routed.addEventListener('change', () => act(() => save({ telemetry_routed_hourly: routed.checked }), routed));
      state.append(...[note(`On for ${n} repeater${n === 1 ? '' : 's'}. ${every(s.effective_hours)}${s.next_run_at ? `, next ${at(s.next_run_at)}` : ''}.`),
        field('How often', pick),
        s.preferred_hours !== s.effective_hours ? note(`You chose ${every(s.preferred_hours).toLowerCase()}. With ${n} repeaters the shortest is ${every(s.effective_hours).toLowerCase()}, to keep to 24 readings a day.`, 'warn') : null,
        el('label', { class: 'chk' }, routed, el('span', { text: 'Also read repeaters with a known route every hour' })),
        s.routed_hourly ? note('These hourly readings come on top of the 24 a day. Repeaters reached by flood keep the timing above.') : null].filter(Boolean));
    }
    // like the other parts, redrawn only on a change, so a button is not swapped out under a finger
    function drawList() {
      const key = JSON.stringify([busy, tracked().map((k) => [nameOf(k), readingOf(k), hourly(k)])]);
      if (key === drawnList) return;
      drawnList = key; list.textContent = '';
      list.append(...tracked().map((key) => {
        const off = el('button', { class: 'btn small', type: 'button', text: 'Switch off', 'aria-label': `Switch off automatic readings for ${nameOf(key)}`, disabled: busy });
        off.addEventListener('click', () => act(() => set(key, false), off));
        return el('div', { class: 'set-row auto-row' }, el('span', { class: 'set-name' }, el('a', { href: `#/repeater/${key}`, text: nameOf(key) }),
          el('small', { class: 'note', text: `${readingOf(key)}${hourly(key) ? ' · read every hour' : ''}` })), off);
      }));
    }
    const search = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'Find a repeater by name', 'aria-label': 'Find a repeater to read automatically' });
    const matches = el('div', { class: 'set-list' });
    search.addEventListener('input', drawMatches);
    // without a search: the ones that are most likely yours (saved login, favorite), then the last heard
    function drawMatches() {
      const q = search.value.trim().toLowerCase(), on = new Set(tracked());
      const rank = (c) => (S.creds[c.public_key] ? 2 : 0) + (c.favorite ? 1 : 0);
      const all = S.contacts.filter((c) => c.type === 2 && !on.has(c.public_key) && (!q || `${c.name || ''} ${c.public_key}`.toLowerCase().includes(q)))
        .sort((a, b) => rank(b) - rank(a) || (b.last_seen || 0) - (a.last_seen || 0));
      matches.textContent = '';
      matches.append(...all.slice(0, SHOWN).map((c) => {
        const go = el('button', { class: 'btn small', type: 'button', text: 'Switch on', 'aria-label': `Switch on automatic readings for ${nameOf(c.public_key)}`, disabled: busy });
        go.addEventListener('click', () => act(async () => { await set(c.public_key, true); search.value = ''; }, go));
        return el('div', { class: 'set-row auto-row' }, el('span', { class: 'set-name' }, el('span', { text: nameOf(c.public_key) }),
          el('small', { class: 'note', text: [`heard ${ago(c.last_seen)}`, S.creds[c.public_key] ? 'saved login' : '', c.favorite ? 'favorite' : ''].filter(Boolean).join(' · ') })), go);
      }));
      if (!all.length) matches.append(note(q ? 'No repeater by that name.' : 'No other repeaters heard yet.'));
      else if (all.length > SHOWN) matches.append(note(`${all.length - SHOWN} more. Type a name to find one.`));
    }
    function drawAdd() {
      const key = JSON.stringify([busy, tracked()]);
      if (key === drawnAdd) return;
      drawnAdd = key;
      const full = tracked().length >= MAX;
      add.textContent = '';
      if (full) { add.append(note(`${MAX} repeaters is the most. Switch one off to add another.`)); return; }
      add.append(el('b', { class: 'auto-add', text: 'Add a repeater' }), search, matches);
      drawMatches();
    }
    function draw() { drawState(); drawList(); drawAdd(); }
    async function load() {
      const [, newest] = await Promise.all([refresh(), get(`${API}/latest`)]);
      latest = newest;
      draw();
      if (!shownOnce) {
        shownOnce = true;
        node.textContent = '';
        node.append(el('h2', { text: 'Automatic readings' }), state, list, add,
          note('Each reading is a request over the radio. A repeater that does not answer is tried again next time. If one never answers, set its login on its page and press Ask now once.'));
      }
    }
    const failed = (e) => { node.textContent = ''; node.append(el('h2', { text: 'Automatic readings' }), note(`Could not read these settings: ${e.message}`)); };
    load().catch(failed);
    // new readings show up while the page is open
    const timer = setInterval(() => { if (!node.isConnected) clearInterval(timer); else if (!busy && shownOnce) load().catch(() => { /* the next round tries again */ }); }, 60000);
    return node;
  }

  return { bar, card };
};
})();
