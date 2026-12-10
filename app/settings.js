// MeshChat Settings page: the things that are changed rarely, in tabs. app.js hands in its own helpers as `ui`.
(() => {
'use strict';
const TABS = [['connection', 'Connection'], ['personal', 'Personal'], ['security', 'Security'], ['radio', 'Radio'], ['contacts', 'Contacts'], ['people', 'People and channels'], ['repeaters', 'Repeaters'], ['status', 'Status and actions']];
window.meshSettingsTabs = TABS;   // the phone layout lists them on its Radio screen
const ADVERT_CHOICES = [[0, 'Off'], [3600, 'Every hour'], [7200, 'Every 2 hours'], [14400, 'Every 4 hours'], [21600, 'Every 6 hours'], [43200, 'Every 12 hours'], [86400, 'Every day']];
// name, frequency MHz, bandwidth kHz, spreading factor, coding rate (4/x): the list RemoteTerm for MeshCore shipped
const PRESETS = [
  ['USA/Canada', 910.525, 62.5, 7, 5], ['Australia', 915.8, 250, 10, 5], ['Australia (narrow)', 916.575, 62.5, 7, 8], ['Australia (Mid)', 915.075, 125, 9, 5],
  ['Australia SA, WA', 923.125, 62.5, 8, 8], ['Australia QLD', 923.125, 62.5, 8, 5], ['New Zealand', 917.375, 250, 11, 5], ['New Zealand (narrow)', 917.375, 62.5, 7, 5],
  ['EU/UK (Narrow)', 869.618, 62.5, 8, 8], ['EU/UK (Deprecated)', 869.525, 250, 11, 5], ['Switzerland', 869.618, 62.5, 8, 8], ['Czech Republic (Narrow)', 869.432, 62.5, 7, 5],
  ['EU 433MHz Long Range', 433.65, 250, 11, 5], ['EU 433MHz (Narrow)', 433.65, 62.5, 8, 8], ['Portugal 433MHz', 433.375, 62.5, 9, 6], ['Portugal 868MHz', 869.618, 62.5, 7, 6],
  ['Vietnam (Narrow)', 920.25, 62.5, 8, 5], ['Vietnam (Deprecated)', 920.25, 250, 11, 5]];
const BANDWIDTHS = [7.8, 10.4, 15.6, 20.8, 31.25, 41.7, 62.5, 125, 250, 500];

window.meshSettings = (ui, tabKey) => {
  const { S, el, head, setMain, setInfo, get, post, del, putJson, toast, field, kv, openDialog, confirmBtn, short, dur, num, route, renderStatus, renderLists, regionChips, caseTwin } = ui;
  const tab = TABS.some(([k]) => k === tabKey) ? tabKey : 'connection';
  const token = S.openToken, stale = () => token !== S.openToken || route().kind !== 'settings';
  const body = el('div', { class: 'settings' });
  const bar = el('nav', { class: 'chipbar', 'aria-label': 'Settings sections' }, TABS.map(([k, l]) => el('a', { class: `fchip${k === tab ? ' on' : ''}`, href: `#/settings/${k}`, 'aria-current': k === tab ? 'page' : null, text: l })));
  setMain(head('Settings', ''), bar, body); setInfo();

  const card = (title, ...kids) => el('section', { class: 'set-card' }, el('h2', { text: title }), ...kids);
  const note = (text) => el('div', { class: 'note', text });
  const button = (text, run, cls) => { const b = el('button', { class: `btn${cls ? ` ${cls}` : ''}`, type: 'button', text, onclick: async () => { b.disabled = true; try { await run(); } finally { b.disabled = false; } } }); return b; };
  const itemRow = (label, ...actions) => el('div', { class: 'set-row' }, typeof label === 'string' ? el('span', { class: 'set-name', text: label }) : label, ...actions);
  const options = (list, current) => list.map(([v, l]) => el('option', { value: String(v), text: l, selected: String(v) === String(current) }));
  const number = (label, value, step) => el('input', { type: 'number', step, value: String(value), 'aria-label': label });
  const loading = () => { body.textContent = ''; body.append(note('Loading…')); };

  // blocked senders are listed and unblocked here only; the card redraws itself, so a half-typed radio form stays as it is
  function blockedCard() {
    const rows = el('div', { class: 'set-list' });
    const draw = () => {
      const unblock = (what, v) => button('Unblock', async () => { await ui.toggleBlock(what, v); draw(); }, 'small');
      const list = [...ui.blockedNames().map((n) => itemRow(n, unblock('name', n))), ...ui.blockedKeys().map((k) => itemRow(`key ${short(k)}`, unblock('key', k)))];
      rows.textContent = ''; rows.append(...(list.length ? list : [note('Nobody is blocked. Click a sender\'s name in a channel to block a name or key.')]));
    };
    draw();
    return card('Blocked senders', rows);
  }

  // ---------- radio ----------
  async function radioTab() {
    loading();
    let cfg, settings;
    try { [cfg, settings] = await Promise.all([get('/api/radio/config'), get('/api/settings')]); }
    catch (e) {
      if (stale()) return;
      body.textContent = ''; body.append(card('Radio not reachable', note('The radio is not connected, so its settings cannot be read.'), el('a', { href: '#/settings/status', text: 'Reconnect under Status and actions' })), blockedCard()); return;
    }
    if (stale()) return;
    S.radio = cfg; S.settings = settings;
    const maxPower = cfg.max_tx_power || 30, r = cfg.radio;
    const name = el('input', { type: 'text', value: cfg.name || '', maxlength: 31, autocomplete: 'off', 'aria-label': 'Radio name' });
    const freq = number('Frequency in MHz', r.freq, '0.001'), power = number('Transmit power in dBm', cfg.tx_power, '1');
    const withCurrent = (list, v) => (list.includes(v) ? list : [...list, v].sort((a, b) => a - b));
    const bw = el('select', { 'aria-label': 'Bandwidth' }, options(withCurrent(BANDWIDTHS, r.bw).map((v) => [v, `${v} kHz`]), r.bw));
    const sf = el('select', { 'aria-label': 'Spreading factor' }, options(withCurrent([7, 8, 9, 10, 11, 12], r.sf).map((v) => [v, `SF${v}`]), r.sf));
    const cr = el('select', { 'aria-label': 'Coding rate' }, options(withCurrent([5, 6, 7, 8], r.cr).map((v) => [v, `4/${v}`]), r.cr));
    const values = () => ({ freq: Number(freq.value), bw: Number(bw.value), sf: Number(sf.value), cr: Number(cr.value) });
    const preset = el('select', { 'aria-label': 'Region preset' }, options([['', 'Custom'], ...PRESETS.map((p, i) => [i, p[0]])], ''));
    const matchPreset = () => { const v = values(), i = PRESETS.findIndex((p) => p[1] === v.freq && p[2] === v.bw && p[3] === v.sf && p[4] === v.cr); preset.value = i < 0 ? '' : String(i); };
    preset.addEventListener('change', () => { const p = PRESETS[preset.value]; if (!p || preset.value === '') return; freq.value = p[1]; bw.value = p[2]; sf.value = p[3]; cr.value = p[4]; });
    [freq, bw, sf, cr].forEach((n) => n.addEventListener('change', matchPreset));
    matchPreset();
    const lat = number('Latitude', cfg.lat, 'any'), lon = number('Longitude', cfg.lon, 'any');
    const share = el('input', { type: 'checkbox', checked: cfg.advert_location_source !== 'off' });
    const known = ADVERT_CHOICES.some(([v]) => v === settings.advert_interval);
    const advert = el('select', { 'aria-label': 'Advert interval' }, options(known ? ADVERT_CHOICES : [...ADVERT_CHOICES, [settings.advert_interval, `Every ${Math.round(settings.advert_interval / 60)} min`]], settings.advert_interval));
    const bare = (v) => String(v || '').replace(/^#/, '');
    const scope = el('input', { type: 'text', value: bare(settings.flood_scope), autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', placeholder: 'No region', 'aria-label': 'Default flood scope' });
    const scopeChips = el('div');
    S.settings = settings;   // fresh from the server: the saved names may have changed on another device

    const err = el('div', { class: 'dlg-err', role: 'alert' });
    const save = el('button', { class: 'btn primary', type: 'submit', text: 'Save' });
    // what changed, checked; throws with a plain message when a value is out of range
    function changes() {
      const config = {}, app = {};
      if (name.value.trim() && name.value.trim() !== cfg.name) config.name = name.value.trim();
      if (Number(power.value) !== cfg.tx_power) { const p = Number(power.value); if (!Number.isInteger(p) || p < 1 || p > maxPower) throw new Error(`Power must be a whole number from 1 to ${maxPower} dBm.`); config.tx_power = p; }
      const v = values();
      if (v.freq !== r.freq || v.bw !== r.bw || v.sf !== r.sf || v.cr !== r.cr) { if (!(v.freq >= 137 && v.freq <= 1020)) throw new Error('Frequency must be between 137 and 1020 MHz.'); config.radio = v; }
      if (Number(lat.value) !== cfg.lat || Number(lon.value) !== cfg.lon) {
        const a = Number(lat.value), o = Number(lon.value);
        if (lat.value.trim() === '' || lon.value.trim() === '' || !(Math.abs(a) <= 90) || !(Math.abs(o) <= 180)) throw new Error('Latitude must be -90 to 90 and longitude -180 to 180.');
        config.lat = a; config.lon = o;
      }
      if (share.checked !== (cfg.advert_location_source !== 'off')) config.advert_location_source = share.checked ? 'current' : 'off';
      if (Number(advert.value) !== settings.advert_interval) app.advert_interval = Number(advert.value);
      if (bare(scope.value.trim()) !== bare(settings.flood_scope)) app.flood_scope = bare(scope.value.trim());
      return { config, app };
    }
    async function apply({ config, app }) {
      if (Object.keys(config).length) S.radio = await putJson('/api/radio/config', config, 'PATCH');
      if (Object.keys(app).length) S.settings = await putJson('/api/settings', app, 'PATCH');
      toast('Settings saved'); renderStatus(); if (!stale()) radioTab();
    }
    const form = el('form', { class: 'set-form', novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ''; save.disabled = true;
      try {
        const c = changes();
        if (!Object.keys(c.config).length && !Object.keys(c.app).length) { toast('Nothing changed'); save.disabled = false; return; }
        if (c.config.radio) {   // a wrong value here silently cuts the radio off, so ask first
          const v = c.config.radio;
          openDialog('Change the radio parameters?', note(`${v.freq} MHz, ${v.bw} kHz, SF${v.sf}, CR 4/${v.cr}. The radio only hears others that use exactly the same values.`), 'Change them', async (close) => { await apply(c); close(); });
          save.disabled = false; return;
        }
        await apply(c);
      } catch (x) { err.textContent = x.message || String(x); save.disabled = false; }
    } },
    card('This radio', field('Name', name, 'How other people see this radio.')),
    card('Radio', field('Region preset', preset, 'Fills in frequency, bandwidth, spreading factor and coding rate. Check it matches your local mesh.'),
      field('Frequency (MHz)', freq, 'Changing it takes the radio off the mesh until the others use the same frequency.'),
      field('Transmit power (dBm)', power, `Up to ${maxPower} dBm for this radio.`),
      el('details', {}, el('summary', { text: 'Advanced: bandwidth, spreading factor, coding rate' }), el('div', { class: 'set-form' },
        field('Bandwidth', bw), field('Spreading factor', sf, 'Higher reaches further and sends slower.'), field('Coding rate', cr, 'Error correction.'),
        note('All three must match the rest of the mesh.')))),
    card('Location', el('div', { class: 'set-pair' }, field('Latitude', lat), field('Longitude', lon)),
      el('label', { class: 'chk' }, share, el('span', { text: 'Share this location in adverts' }))),
    card('Mesh', field('Send an advert', advert, 'How often this radio announces itself. The shortest is every hour.'),
      field('Default flood scope (region)', scope, 'Region your messages are tagged with, unless a channel sets its own. Empty for none.'), scopeChips),
    err, el('div', { class: 'dlg-btns' }, save));

    // saved regions save on their own, so adding one does not lose what is typed above
    const regions = el('div', { class: 'set-list' }), found = el('div', { class: 'set-list' });
    const have = () => S.settings.known_regions || [];
    const has = (n) => have().includes(n);
    // the list is read again first, so a change made on another device is not undone
    async function setRegions(change) {
      try { S.settings = await get('/api/settings'); S.settings = await putJson('/api/settings', { known_regions: change(have()) }, 'PATCH'); drawRegions(); return true; }
      catch (e) { toast(`Could not change the regions: ${e.message}`, true); return false; }
    }
    async function saveRegion(n, done) {
      try { S.settings = await get('/api/settings'); } catch (e) { /* checked against what this page has */ }
      if (has(n)) { toast(`${n} is already saved`); if (done) done(); return; }
      const add = async () => { if (await setRegions((list) => [...list, n]) && done) done(); };
      const twin = caseTwin(n);
      if (!twin) { await add(); return; }
      openDialog('Only the capital letters differ', note(`\u201c${n}\u201d and \u201c${twin}\u201d are two different regions: a repeater that carries one does not carry the other.`),
        `Save \u201c${n}\u201d anyway`, async (close) => { close(); await add(); });
    }
    let heard = null;
    function drawRegions() {
      regions.textContent = ''; scopeChips.textContent = '';
      const chips = regionChips(scope); if (chips) scopeChips.append(chips);
      have().forEach((n) => regions.append(itemRow(n, button('Remove', () => setRegions((list) => list.filter((x) => x !== n)), 'small'))));
      if (!have().length) regions.append(note('No saved regions yet.'));
      found.textContent = '';
      if (!heard) return;
      const asked = heard.repeaters_queried;
      found.append(note(asked
        ? `${heard.repeaters_answered} of ${asked} repeater${asked === 1 ? '' : 's'} heard directly answered.${heard.regions.length ? '' : ' No region names came back.'}`
        : 'Your radio has not heard any repeater directly in the last 30 days, so there is nobody to ask. You can still add a region by name.'));
      heard.regions.forEach((n) => found.append(itemRow(n, has(n) ? el('span', { class: 'note', text: 'in your list' }) : button('Add', () => saveRegion(n), 'small'))));
    }
    const newRegion = el('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', maxlength: 30, placeholder: 'Region name', 'aria-label': 'New region name' });
    const addRegion = el('form', { class: 'set-row', onsubmit: (e) => { e.preventDefault(); const n = bare(newRegion.value.trim()); if (n) saveRegion(n, () => { newRegion.value = ''; }); } }, newRegion, el('button', { class: 'btn small', type: 'submit', text: 'Add' }));
    const ask = button('Ask nearby repeaters', async () => {
      found.textContent = ''; found.append(note('Asking the repeaters your radio hears directly… this can take a minute.'));
      try { heard = await post('/api/radio/discover-regions', {}); } catch (e) { heard = null; toast(`Could not ask the repeaters: ${e.message}`, true); }
      drawRegions();
    });
    drawRegions();
    body.textContent = '';
    body.append(form, card('Saved regions', note('Offered when you choose a scope, and used to name the region on messages you receive. Capital letters count.'), regions, addRegion, el('div', { class: 'rowbtns' }, ask), found), blockedCard());
  }

  // ---------- contacts: the list kept on the server ----------
  const when = (ts) => new Date(ts * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const WHY = { nightly: 'nightly', manual: 'made by hand', automatic: 'automatic', 'before-upgrade': 'before an upgrade', 'before-restore': 'before a restore', 'before-radio-change': 'before a change of radio', 'before-cleanup': 'before removing old contacts' };
  const BACKUPS_FIRST = 5;
  // the server restarts to restore: wait until it says what happened, then load everything afresh
  function waitForRestore(order) {
    const text = el('div', { class: 'note', role: 'status', text: 'MeshChat is restarting. This usually takes a few seconds.' });
    const box = el('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Restoring' }, el('h2', { text: 'Restoring…' }), text);
    document.body.append(el('div', { class: 'dlg-back' }, box));
    const started = Date.now();
    const stop = (message) => { text.className = 'note bad'; text.textContent = message; box.append(el('div', { class: 'dlg-btns' }, el('button', { class: 'btn primary', type: 'button', text: 'Reload', onclick: () => location.reload() }))); };
    const check = async () => {
      let b = null;
      try { b = await get('/api/backup'); } catch (e) { /* still restarting */ }
      const done = b && !b.restoring && b.last_restore && b.last_restore.id === order.id ? b.last_restore : null;
      if (done && done.ok) location.reload();
      else if (done) stop(`The restore did not work, so the data is as it was: ${done.error}`);
      else if (Date.now() - started > 90000) stop('MeshChat has not come back yet. Check the server, then reload.');
      else setTimeout(check, 1500);
    };
    setTimeout(check, 1500);
  }
  function askRestore(b) {
    openDialog('Restore this backup?', el('div', { class: 'set-list' }, kv('Backup from', when(b.created_at)), kv('Contacts', num(b.contacts)),
      note('MeshChat goes back to that time. Messages, contacts, channels and settings added or changed since then will be gone from it.'),
      note('Today’s data is kept on the server first. MeshChat then restarts, which takes a few seconds.')),
    'Restore', async (close) => {
      const order = await post('/api/backup/restore', { name: b.name, location: b.location, confirm: true });
      close(); waitForRestore(order);
    }, 'Cancel', true);
  }
  // three cards drawn from one reading: making backups, restoring one, and the second copy
  function backupCards() {
    const info = el('div', { class: 'set-list' }), list = el('div', { class: 'set-list' }), second = el('div', { class: 'set-list' });
    let all = false;
    const bad = (text) => el('div', { class: 'note bad', text });
    const fill = (box, kids) => { box.textContent = ''; box.append(...kids.filter(Boolean)); };
    const row = (b) => itemRow(el('div', { class: 'set-name' }, el('div', { text: `${when(b.created_at)}, ${num(b.contacts)} contacts` }),
      note([WHY[b.reason], b.location === 'copy' ? 'only in the second copy' : null].filter(Boolean).join(' · '))),
    button('Restore…', () => askRestore(b), 'small'));
    const draw = async () => {
      let b;
      try { b = await get('/api/backup'); } catch (e) { fill(info, [note(`Could not read the backups: ${e.message}`)]); fill(list, []); fill(second, []); return; }
      const here = b.backups.filter((x) => x.location === 'server'), last = here[0], done = b.last_restore, c = b.second_copy;
      fill(info, [kv('Last backup', last ? `${when(last.created_at)}, ${num(last.contacts)} contacts` : 'none yet'), kv('Kept', `${here.length} copies, up to ${b.keep_days} days`),
        b.last_error ? bad(`The last backup failed: ${b.last_error}. With no backup from the last day, the background clean-up takes no contacts off the radio.`) : null,
        note(`A copy is made every night after ${b.hour}:00 and before every upgrade, in ${b.directory} on the server.`)]);
      const rows = all ? b.backups : b.backups.slice(0, BACKUPS_FIRST);
      fill(list, [
        done && done.ok ? note(`Last restore: ${when(done.applied_at)}, from the backup of ${when(done.backup_created_at)}.`) : null,
        done && !done.ok ? bad(`The restore on ${when(done.applied_at)} did not work, so the data stayed as it was: ${done.error}`) : null,
        ...(rows.length ? rows.map(row) : [note('No backups yet.')]),
        b.backups.length > rows.length ? button(`Show all ${num(b.backups.length)}`, () => { all = true; return draw(); }, 'small') : null]);
      const on = el('input', { type: 'checkbox', checked: c.enabled, onchange: async (e) => {
        const want = e.target.checked;
        try { await putJson('/api/backup/second-copy', { enabled: want }); toast(want ? 'The second copy is on' : 'The second copy is off'); }
        catch (x) { toast(x.message, true); }
        await draw(); if (want) setTimeout(draw, 3000);
      } });
      fill(second, [el('label', { class: 'chk' }, on, el('span', { text: 'Keep a second copy of every backup' })),
        kv('Folder on the server', c.directory || 'none set'),
        c.enabled && !c.error ? kv('Copies there', num(c.count)) : null,
        c.error ? bad(c.error) : null,
        c.unavailable ? note(`${c.unavailable}.`) : null,
        c.warning ? bad(c.warning) : null,
        note('To keep a copy off this server, the folder has to be one mounted from another machine. It holds the secret key too, so keep it private.')]);
    };
    draw();
    return [card('Backup and export', info, el('div', { class: 'rowbtns' },
      button('Back up now', async () => { try { await post('/api/backup'); toast('Backup made'); } catch (e) { toast(e.message, true); } await draw(); setTimeout(draw, 3000); }),
      el('a', { class: 'btn set-link', href: `${ui.api}/api/contacts/export`, download: '', text: 'Export contacts' })),
    note('The export file holds names, keys, types, favorites, route overrides and positions. No passwords and no private key.')),
    card('Restore a backup', list), card('Second copy', second)];
  }
  function usageCard() {
    const info = el('div', { class: 'set-list' });
    const draw = async () => {
      let u;
      try { u = await get('/api/contacts/radio-usage'); } catch (e) { info.textContent = ''; info.append(note(`Could not read the radio usage: ${e.message}`)); return; }
      info.textContent = '';
      const pct = u.count == null ? 0 : Math.min(100, Math.round(100 * u.count / u.capacity));
      info.append(...[kv('On the radio', u.count == null ? (u.connected ? 'the radio is busy, try again' : 'radio not connected') : u.count > u.capacity ? `${num(u.count)} (more than the ${num(u.capacity)} allowed)` : `${num(u.count)} of ${num(u.capacity)}`),
        u.count == null ? null : el('div', { class: 'bar', role: 'img', 'aria-label': `Radio contact table ${pct}% full` }, el('i', { style: `width:${pct}%` })),
        kv('Filled up to', `${num(u.fill_target)} (80%, the rest stays free)`),
        kv('Capacity', u.configured > 0 ? `limited to ${num(u.configured)} by a setting` : 'the radio\u2019s own limit'),
        kv('Saved on the server', num(u.saved_on_server)),
        u.stale && u.read_at ? note(`The radio was busy; this is the reading from ${when(u.read_at)}.`) : null,
        u.left_out.length ? el('div', { class: 'note bad', text: `Favorites and saved logins no longer fit: ${num(u.left_out.length)} left out. Remove some to make them fit.` }) : null,
        ...u.left_out.map((c) => kv(c.name || short(c.public_key), c.reason)),
        note('Kept on the radio: favorites, repeaters and rooms with a saved login, then people you exchanged direct messages with, newest first.')].filter(Boolean));
    };
    draw();
    return card('Radio usage', info, el('div', { class: 'rowbtns' }, button('Read again', draw), el('a', { class: 'btn set-link', href: '#/nodes', text: 'See which on Nodes' })));
  }
  const reloadContacts = async () => { S.contacts = await ui.getAllContacts(); renderLists(); };
  function cleanupCard() {
    const info = el('div', { class: 'set-list' });
    const draw = async () => {
      let p;
      try { p = await get('/api/contacts/cleanup'); } catch (e) { info.textContent = ''; info.append(note(`Could not check for old contacts: ${e.message}`)); return; }
      const n = p.contacts.length, many = `${num(n)} contact${n === 1 ? '' : 's'}`;
      const auto = el('input', { type: 'checkbox', checked: p.automatic, onchange: async (e) => {
        try { await putJson('/api/contacts/cleanup/automatic', { enabled: e.target.checked }); toast(e.target.checked ? 'Old contacts will be removed after each nightly backup' : 'Automatic removal is off'); }
        catch (x) { toast(x.message, true); }
        await draw();
      } });
      info.textContent = '';
      info.append(...[
        note(n ? `${many} not used or heard for ${p.days} days would be removed:` : `Nothing to remove: no contact has been unused and unheard for ${p.days} days.`),
        n ? el('div', { class: 'set-list set-scroll' }, p.contacts.map((c) => kv(c.name || short(c.public_key), `${ui.TYPE[c.type] || 'Node'}, ${c.last_heard ? `heard ${ui.ago(c.last_heard)}` : 'never heard'}`))) : null,
        n ? confirmBtn(`Back up and remove ${num(n)}`, `Back up, then remove ${many} listed above?`, 'Yes, remove', async () => {
          try { const r = await post('/api/contacts/cleanup', { public_keys: p.contacts.map((c) => c.public_key) }); toast(`Removed ${num(r.removed)} after a backup`); await reloadContacts(); }
          catch (e) { toast(e.message, true); }
          await draw();
        }) : null,
        el('label', { class: 'chk' }, auto, el('span', { text: 'Remove them by itself after each nightly backup' })),
        note('Never removed: favorites, saved logins, anyone with message history, contacts with a route you set, and tracked telemetry. A removed old contact comes back if it is heard again.')].filter(Boolean));
    };
    draw();
    return card('Old contacts', info);
  }
  function deletedCard() {
    const info = el('div', { class: 'set-list set-scroll' });
    const draw = async () => {
      let list;
      try { list = await get('/api/contacts/deleted'); } catch (e) { info.textContent = ''; info.append(note(`Could not read the deleted contacts: ${e.message}`)); return; }
      info.textContent = '';
      info.append(...(list.length ? list.map((c) => itemRow(c.name || short(c.public_key), button('Add again', async () => {
        try { await post('/api/contacts', { public_key: c.public_key, name: c.name, type: c.type }); toast(`${c.name || short(c.public_key)} added again`); await reloadContacts(); }
        catch (e) { toast(`Could not add it: ${e.message}`, true); }
        await draw();
      }, 'small'))) : [note('No deleted contacts.')]));
    };
    draw();
    return card('Deleted contacts', info, note('A contact you delete stays deleted until you add it again, even when it is heard.'));
  }
  // import: read the file here, show what would change, and only then apply; it never deletes
  function importCard() {
    const out = el('div', { class: 'set-list' });
    let file = null, restore = false;
    const label = (c) => c.name || short(c.public_key);
    const group = (title, items, line) => (items.length ? el('details', {}, el('summary', { text: `${title}: ${num(items.length)}` }),
      el('div', { class: 'set-list set-scroll' }, items.slice(0, 200).map(line), items.length > 200 ? note(`and ${num(items.length - 200)} more`) : null)) : null);
    const send = (apply) => post('/api/contacts/import', { file, apply, restore_deleted: restore });
    const preview = async () => {
      let r;
      try { r = await send(false); } catch (e) { out.textContent = ''; out.append(el('div', { class: 'note bad', text: e.message })); return; }
      const total = r.new.length + r.changed.length;
      const back = el('input', { type: 'checkbox', checked: restore, onchange: async (e) => { restore = e.target.checked; await preview(); } });
      out.textContent = '';
      out.append(...[
        note(`${num(r.new.length)} new, ${num(r.changed.length)} with details to fill in, ${num(r.unchanged)} unchanged. Nothing is deleted or overwritten.`),
        group('New', r.new, (c) => kv(label(c), ui.TYPE[c.type] || 'Node')),
        group('Details filled in', r.changed, (c) => kv(label(c), c.fields.join(', '))),
        group('Kept as they are here (the file differs)', r.kept, (c) => kv(label(c), c.fields.join(', '))),
        group('Deleted by you', r.deleted, (c) => kv(label(c), restore ? 'will come back' : 'left out')),
        group('Could not be read', r.invalid, (c) => kv(`Entry ${c.index}`, c.reason)),
        r.deleted.length ? el('label', { class: 'chk' }, back, el('span', { text: `Also bring back the ${num(r.deleted.length)} deleted` })) : null,
        total ? el('div', { class: 'rowbtns' }, button(`Import ${num(total)}`, async () => {
          try {
            const done = await send(true); await reloadContacts(); out.textContent = '';
            out.append(note(`Imported: ${num(done.new.length)} new, ${num(done.changed.length)} filled in.`));
          } catch (e) { toast(`Could not import: ${e.message}`, true); }
        }, 'primary')) : note('There is nothing to import.')].filter(Boolean));
    };
    const pick = el('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Contact file', onchange: async (e) => {
      const f = e.target.files[0]; if (!f) return;
      restore = false;
      try { file = JSON.parse(await f.text()); } catch (x) { out.textContent = ''; out.append(el('div', { class: 'note bad', text: 'This is not a contact file.' })); return; }
      await preview();
    } });
    return card('Import from a file', note('Choose a file made by Export contacts. You see what would change before anything does.'), pick, out);
  }
  function contactsTab() {
    body.textContent = '';
    body.append(usageCard(), ...backupCards(), importCard(), cleanupCard(), deletedCard());
  }

  // ---------- people and channels ----------
  function peopleTab() {
    const draw = () => {
      if (stale()) return;
      const list = (rows, empty) => el('div', { class: 'set-list' }, rows.length ? rows : note(empty));
      const act = (text, run) => button(text, async () => { await run(); draw(); }, 'small');
      const muted = S.channels.filter((c) => c.muted).map((c) => itemRow(c.name, act('Unmute', () => ui.toggleMute(c))));
      const hidden = S.channels.filter((c) => S.hiddenCh.has(c.key)).map((c) => {
        const n = S.unreads.counts[`channel-${c.key}`] || 0;
        return itemRow(el('a', { class: 'set-name', href: `#/channel/${c.key}`, text: n ? `${c.name} (${n} unread)` : c.name }), act('Show', () => ui.setHidden(c.key, false)));
      });
      const favs = [...S.channels.filter((c) => c.favorite).map((c) => itemRow(c.name, act('Remove', () => ui.toggleFavorite('channel', c.key)))),
        ...S.contacts.filter((c) => c.favorite).map((c) => itemRow(c.name || short(c.public_key), act('Remove', () => ui.toggleFavorite('contact', c.public_key))))];
      body.textContent = '';
      body.append(
        card('Muted channels', list(muted, 'No channel is muted. Use the menu on a channel to mute it.')),
        card('Hidden channels', list(hidden, 'No channel is hidden. Use the menu on a channel to hide it.')),
        card('Favorites', list(favs, 'No favorites yet. Use the menu on a channel or conversation to add one.')));
    };
    draw();
  }

  // ---------- repeaters ----------
  async function repeatersTab() {
    loading();
    try { S.creds = (await get('/api/repeater-credentials')) || {}; }
    catch (e) { if (!stale()) { body.textContent = ''; body.append(note(`Could not read the saved logins: ${e.message}`)); } return; }
    if (stale()) return;
    const rows = Object.entries(S.creds).map(([key, role]) => {
      const c = S.contacts.find((x) => x.public_key === key), nm = (c && c.name) || short(key);
      return itemRow(el('a', { class: 'set-name', href: `#/repeater/${key}`, text: nm }), el('span', { class: 'note', text: role === 'admin' ? 'Admin' : 'Guest' }),
        confirmBtn('Forget', `Remove the saved password for ${nm}?`, 'Yes, forget it', async () => {
          try { await del(`/api/contacts/${encodeURIComponent(key)}/repeater/credentials`); delete S.creds[key]; renderLists(); toast('Saved login removed'); repeatersTab(); }
          catch (e) { toast(`Could not remove it: ${e.message}`, true); }
        }));
    });
    body.textContent = '';
    body.append(ui.autoReadings().card(), card('Saved repeater logins', el('div', { class: 'set-list' }, rows.length ? rows : note('No saved logins. Set one on a repeater\'s page.')), note('Passwords are never shown.')));
  }

  // ---------- connection: which radio, and changing it ----------
  async function connectionTab() {
    loading();
    const setup = ui.setup();
    const status = el('div', { class: 'set-list' }), details = el('div', { class: 'set-list' }), area = el('div', { class: 'set-form' });
    let conn, editing = false, shown = '';
    const read = async () => {
      const [c, h] = await Promise.all([get('/api/radio/connection'), get('/api/health')]);
      conn = c; S.health = h; renderStatus();
      return h;
    };
    // redrawn only when something changed, so a button is not swapped out under a finger
    function draw(h) {
      const where = setup.describe(conn), key = JSON.stringify([conn, h.radio_state, h.radio_connected, h.radio_device_info, editing]);
      if (key === shown) return;
      shown = key;
      const line = (good, title, sub) => el('div', { class: 'setup-state' }, el('span', { class: `dot ${good ? 'good' : 'bad'}`, 'aria-hidden': 'true' }), el('div', {}, el('b', { text: title }), note(sub)));
      const name = (S.radio && S.radio.name) || (conn.radio && conn.radio.name) || 'radio';
      const state = !conn.configured ? line(false, 'No radio set up', 'MeshChat is not connected to anything.')
        : conn.switching ? line(false, 'Changing the radio…', where)
          : conn.different ? line(false, 'A different radio answered', `${where}. MeshChat has not touched it.`)
            : h.radio_connected ? line(true, `Connected: ${name}`, where) : line(false, 'Radio not answering', `${where} · trying again`);
      const reconnect = conn.configured && !conn.switching && !conn.different ? button('Reconnect', async () => {
        try { const r = await post('/api/radio/reconnect'); toast(r.message || 'Reconnected'); } catch (e) { toast(`Could not reconnect: ${e.message}`, true); }
        await refresh();
      }, h.radio_connected ? '' : 'primary') : null;
      const change = !editing && conn.can_change && !conn.switching ? button(conn.configured ? 'Change radio' : 'Set up a radio', () => { editing = true; edit(); draw(h); }, conn.configured ? '' : 'primary') : null;
      const accept = conn.different ? button(`Use ${conn.different.name || short(conn.different.public_key)}`, () => openDialog('Use this radio?',
        note('A backup is made first. MeshChat then copies your contacts and channels to this radio and changes what it holds.'), 'Use it', async (close) => {
          await post('/api/radio/connection/accept', { public_key: conn.different.public_key }); close(); await refresh();
        }), 'primary') : null;
      const guide = !conn.setup_done && conn.can_change ? button('Run the setup guide', () => setup.wizard(conn)) : null;
      const buttons = [accept, reconnect, change, guide].filter(Boolean);
      status.textContent = '';
      status.append(...[state,
        conn.blocked_reason ? el('div', { class: 'note warn', text: conn.blocked_reason }) : null,
        conn.blocked_reason && !conn.locked ? el('a', { class: 'btn set-link', href: '#/settings/security', text: 'Open Security' }) : null,
        buttons.length ? el('div', { class: 'rowbtns' }, ...buttons) : null,
        !editing && conn.change && conn.change.status === 'failed' ? el('div', { class: 'note bad', text: `The last change: ${conn.change.message}` }) : null].filter(Boolean));
      const d = (h.radio_connected && h.radio_device_info) || null;
      details.textContent = '';
      if (d) details.append(...[d.model ? kv('Model', d.model) : null, d.firmware_version ? kv('Firmware', d.firmware_version) : null, conn.radio ? kv('Public key', short(conn.radio.public_key)) : null].filter(Boolean));
      details.parentElement.style.display = details.childElementCount ? '' : 'none';
    }
    async function refresh() { try { const h = await read(); if (!stale()) draw(h); } catch (e) { /* the next round tries again */ } }
    // finding, testing and saving on one card; the old radio stays until the new one is saved
    function edit() {
      const st = setup.newState(conn), result = el('div'), err = el('div', { class: 'dlg-err', role: 'alert' });
      let saving = false;
      const check = button('Test connection', () => setup.test(st, update));
      const save = el('button', { class: 'btn', type: 'button', text: 'Save and connect', onclick: async () => {
        saving = true; err.textContent = ''; update();
        try { toast(await setup.connect(st)); editing = false; area.textContent = ''; await ui.reloadAll(); return; }
        catch (e) { err.textContent = e.message; saving = false; }
        update(); await refresh();
      } });
      const cancel = button('Cancel', () => { editing = false; area.textContent = ''; shown = ''; refresh(); });
      function update() {
        result.textContent = ''; result.append(saving ? note('Connecting to the radio… this can take a minute.') : setup.outcome(st, update));
        check.disabled = saving || !setup.filled(st) || !!(st.result && st.result.running);
        save.disabled = saving || !setup.passed(st); cancel.disabled = saving;
        check.className = `btn${setup.passed(st) ? '' : ' primary'}`; save.className = `btn${setup.passed(st) ? ' primary' : ''}`;
      }
      area.textContent = '';
      area.append(card(conn.configured ? 'Change radio' : 'Set up a radio', setup.finder(st, update), result, err, el('div', { class: 'rowbtns' }, check, save, cancel),
        note(conn.configured ? 'If the new radio does not answer, MeshChat goes back to the old one.' : 'Nothing is saved until the radio answers.')));
      update();
    }
    let h;
    try { h = await read(); }
    catch (e) { if (!stale()) { body.textContent = ''; body.append(card('Radio connection', note(`Could not read the connection: ${e.message}`))); } return; }
    if (stale()) return;
    body.textContent = '';
    body.append(card('Radio connection', status), area, card('This radio', details));
    draw(h);
    const timer = setInterval(() => { if (stale() || !status.isConnected) clearInterval(timer); else refresh(); }, 3000);
  }

  // ---------- personal settings, kept on the server ----------
  async function personalTab() {
    loading();
    let p;
    try { p = await get('/api/personal'); }
    catch (e) { if (!stale()) { body.textContent = ''; body.append(card('Personal', note(`Could not read these settings: ${e.message}`))); } return; }
    if (stale()) return;
    const form = ui.setup().personalForm(p), err = el('div', { class: 'dlg-err', role: 'alert' });
    const save = el('button', { class: 'btn primary', type: 'submit', text: 'Save' });
    body.textContent = '';
    body.append(card('Personal', el('form', { class: 'set-form', novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ''; save.disabled = true;
      const now = form.read(), changed = Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(p[k])));
      try {
        if (!Object.keys(changed).length) toast('Nothing changed');
        else { p = await putJson('/api/personal', changed, 'PATCH'); ui.applyPersonal(p); toast('Settings saved'); }
      } catch (x) { err.textContent = x.message || String(x); }
      save.disabled = false;
    } }, form.node, err, el('div', { class: 'dlg-btns' }, save)), note('These are kept on the server, so every browser and phone sees the same.')));
  }

  // ---------- security: the optional sign-in ----------
  // everything that asks for a password is a dialog, so a live update that redraws the page cannot wipe what is typed
  async function securityTab() {
    loading();
    let auth, devices = [];
    try {
      auth = await get('/api/auth/status');
      if (auth.enabled) devices = await get('/api/auth/sessions');
    } catch (e) { if (!stale()) { body.textContent = ''; body.append(card('Sign-in', note(`Could not read the sign-in setting: ${e.message}`))); } return; }
    if (stale()) return;
    body.textContent = '';
    if (auth.managed_by_server) { body.append(card('Sign-in', note('Sign-in is managed by the server (its basic sign-in setting). Change it there.'))); return; }
    const plain = location.protocol === 'https:' ? null : el('div', { class: 'note warn', text: 'This address is plain http. A password sent over it can be read on your network.' });
    const secret = (label, autocomplete) => el('input', { type: 'password', autocomplete, maxlength: 256, 'aria-label': label });
    const again = () => { if (!stale()) securityTab(); };
    const toggle = el('input', { type: 'checkbox', checked: auth.enabled });
    toggle.addEventListener('change', () => { toggle.checked = auth.enabled; (auth.enabled ? turnOff : turnOn)(); });
    const row = el('label', { class: 'chk' }, toggle, el('span', { text: 'Require a sign-in password' }));

    function turnOn() {
      const first = secret('New password', 'new-password'), second = secret('Type it again', 'new-password');
      openDialog('Turn on sign-in', el('div', { class: 'dlg-body' }, field('New password', first, 'At least 8 characters'), field('Type it again', second),
        plain ? plain.cloneNode(true) : null), 'Turn on', async (close) => {
        window.meshAuth.checkNew(first.value, second.value);
        const r = await post('/api/auth/enable', { password: first.value });
        close(); window.meshAuth.showCode(r.recovery_code, again);
      });
    }
    // asks for the current password, then runs
    function confirmed(title, extra, yes, run, danger) {
      const current = secret('Current password', 'current-password');
      openDialog(title, el('div', { class: 'dlg-body' }, field('Current password', current), ...extra), yes, async (close) => { await run(current.value); close(); }, null, danger);
    }
    function turnOff() {
      confirmed('Turn off sign-in', [el('div', { class: 'note warn', text: 'Anyone who can reach MeshChat will be able to use it.' })], 'Turn off',
        async (current) => { await post('/api/auth/disable', { current_password: current }); toast('Sign-in is off'); again(); }, true);
    }
    function changePassword() {
      const first = secret('New password', 'new-password'), second = secret('Type it again', 'new-password');
      confirmed('Change password', [field('New password', first, 'At least 8 characters'), field('Type it again', second), el('div', { class: 'note', text: 'Your other devices are signed out.' })], 'Save',
        async (current) => { window.meshAuth.checkNew(first.value, second.value); await post('/api/auth/password', { current_password: current, password: first.value }); toast('Password changed'); again(); });
    }
    function newCode() {
      confirmed('New recovery code', [el('div', { class: 'note', text: 'The old code stops working.' })], 'Make a new code',
        async (current) => { const r = await post('/api/auth/recovery-code', { current_password: current }); window.meshAuth.showCode(r.recovery_code, again); });
    }

    if (!auth.enabled) { body.append(card('Sign-in', row, note('Off: anyone who can reach MeshChat can use it.'), plain)); return; }
    const seen = (d) => (d.current ? 'This device' : `Used ${ui.ago(d.last_seen)}`);
    const others = devices.some((d) => !d.current);
    body.append(
      card('Sign-in', row, el('div', { class: 'rowbtns' }, button('Change password', changePassword), button('New recovery code', newCode),
        button('Sign out on this device', async () => { await post('/api/auth/logout'); location.reload(); })), plain),
      card('Signed-in devices', el('div', { class: 'set-list' }, devices.map((d) => itemRow(d.device, el('span', { class: 'note', text: seen(d) })))),
        others ? el('div', { class: 'rowbtns' }, button('Sign out the others', async () => {
          try { await post('/api/auth/sessions/sign-out-others'); toast('The other devices are signed out'); } catch (e) { toast(`Could not sign them out: ${e.message}`, true); }
          again();
        })) : null));
  }

  // ---------- status and actions ----------
  async function statusTab() {
    loading();
    let h, cfg;
    try { [h, cfg] = await Promise.all([get('/api/health'), get('/api/radio/config').catch(() => null)]); }
    catch (e) { if (!stale()) { body.textContent = ''; body.append(note(`Could not read the status: ${e.message}`)); } return; }
    if (stale()) return;
    S.health = h; renderStatus();
    const d = h.radio_device_info || {}, s = (h.radio_connected && h.radio_stats) || {};   // no old readings for a radio that is gone
    const show = (label, v, unit) => (v == null || v === '' ? null : kv(label, `${v}${unit || ''}`));
    const count = (label, v) => (v == null ? null : kv(label, num(v)));
    const advertise = async (mode, done) => { try { await post('/api/radio/advertise', { mode }); toast(done); } catch (e) { toast(`Could not send the advert: ${e.message}`, true); } };
    const counts = [count('Packets received', s.packets_recv), count('Packets sent', s.packets_sent), count('Flood sent', s.flood_tx), count('Flood received', s.flood_rx),
      count('Direct sent', s.direct_tx), count('Direct received', s.direct_rx), count('Errors', s.errors)].filter(Boolean);
    body.textContent = '';
    body.append(
      card('Actions', el('div', { class: 'rowbtns' },
        button('Send advert (flood)', () => advertise('flood', 'Advert sent through the repeaters')),
        button('Send local advert (zero hop)', () => advertise('zero_hop', 'Advert sent to direct neighbours')),
        button('Reconnect', async () => { try { const r = await post('/api/radio/reconnect'); toast(r.message || 'Reconnected'); } catch (e) { toast(`Could not reconnect: ${e.message}`, true); } await statusTab(); }))),
      card('Radio information', el('div', { class: 'kvs' },
        kv('State', h.radio_state), show('Connection', h.connection_info), cfg ? kv('Name', cfg.name) : null, cfg ? kv('Public key', short(cfg.public_key)) : null,
        show('Model', d.model), show('Firmware', d.firmware_version), show('Firmware build', d.firmware_build), show('Contact capacity', d.max_contacts), show('Channel capacity', d.max_channels),
        s.battery_mv ? kv('Battery', `${(s.battery_mv / 1000).toFixed(2)} V`) : null, s.uptime_secs != null ? kv('Uptime', dur(s.uptime_secs)) : null,
        show('Noise floor', s.noise_floor, ' dBm'), show('Last signal', s.last_rssi, ' dBm'), show('Last SNR', s.last_snr, ' dB'), show('Send queue', s.queue_len),
        s.tx_air_secs != null ? kv('Air time sending', dur(s.tx_air_secs)) : null, s.rx_air_secs != null ? kv('Air time receiving', dur(s.rx_air_secs)) : null,
        h.app_info ? kv('MeshChat version', h.app_info.version) : null, kv('Database size', `${h.database_size_mb} MB`))),
      card('Packet counts', counts.length ? el('div', { class: 'kvs' }, counts) : note(h.radio_connected ? 'The radio has not reported packet counts yet. They are read once a minute.' : 'The radio is not connected.')),
      card('About MeshChat', note('MeshChat is a web page for a MeshCore radio. It is not related to other projects called MeshChat, such as Reticulum MeshChat, and is not an official MeshCore product.')));
  }

  ({ connection: connectionTab, personal: personalTab, radio: radioTab, contacts: contactsTab, people: peopleTab, repeaters: repeatersTab, security: securityTab, status: statusTab })[tab]();
};
})();
