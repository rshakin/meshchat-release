// Setting MeshChat up from the screen: the radio finder, the personal settings form (both also used by Settings)
// and the first-run guide. app.js hands in its own helpers as `ui`.
(() => {
'use strict';
const DAY_CHOICES = [1, 3, 7, 14, 30, 90, 365];
const SKIP = 'meshchat-setup-later';

window.meshSetup = (ui) => {
  const { el, get, post, putJson, field, toast, short, S, C } = ui;
  const note = (text) => el('div', { class: 'note', text });
  const box = (cls, ...kids) => el('div', { class: `setup-box${cls ? ` ${cls}` : ''}` }, ...kids);
  const btn = (text, run, cls) => el('button', { class: `btn${cls ? ` ${cls}` : ''}`, type: 'button', text, onclick: run });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const describe = (t) => (t.kind === 'tcp' ? `${t.host}, port ${t.port}` : t.kind === 'serial' ? `USB: ${t.serial_port.split('/').pop()}` : t.kind === 'ble' ? `Bluetooth: ${t.host}` : 'nothing');

  // ---------- finding and testing a radio ----------
  // `state` keeps what was typed and tested, so moving between steps does not lose it
  const newState = (conn) => ({ kind: conn && conn.kind === 'serial' ? 'serial' : 'tcp', host: conn && conn.kind === 'tcp' ? conn.host : '', port: conn && conn.kind === 'tcp' ? conn.port : 5000,
    serial_port: conn && conn.kind === 'serial' ? conn.serial_port : '', result: null, understood: false });
  const target = (st) => (st.kind === 'tcp' ? { kind: 'tcp', host: st.host.trim(), port: Number(st.port) } : { kind: 'serial', serial_port: st.serial_port });
  const filled = (st) => (st.kind === 'tcp' ? st.host.trim() !== '' && Number(st.port) >= 1 && Number(st.port) <= 65535 : !!st.serial_port);
  // true when the test passed for exactly what is filled in now
  const passed = (st) => !!(st.result && st.result.ok && (!st.result.different || st.understood));
  const forget = (st) => { st.result = null; st.understood = false; };

  function finder(st, changed) {
    const out = el('div', { class: 'set-form' });
    const edited = () => { forget(st); changed(); };
    const draw = async () => {
      const seg = el('div', { class: 'setup-seg', role: 'group', 'aria-label': 'Radio type' }, [['tcp', 'Network'], ['serial', 'USB']].map(([k, label]) =>
        el('button', { class: `fchip${st.kind === k ? ' on' : ''}`, type: 'button', 'aria-pressed': String(st.kind === k), text: label, onclick: () => { st.kind = k; edited(); draw(); } })));
      out.textContent = '';
      if (st.kind === 'tcp') {
        const host = el('input', { type: 'text', value: st.host, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: 253, placeholder: 'For example 10.0.0.50', 'aria-label': 'Radio address', oninput: (e) => { st.host = e.target.value; edited(); } });
        const port = el('input', { type: 'number', value: String(st.port), min: 1, max: 65535, step: 1, 'aria-label': 'Port', oninput: (e) => { st.port = e.target.value; edited(); } });
        out.append(seg, el('div', { class: 'setup-addr' }, field('Radio address', host), field('Port', port)), note('There is no automatic search. Type the address your radio shows.'));
        return;
      }
      out.append(seg, note('Looking for devices…'));
      let found;
      try { found = await get('/api/radio/devices'); } catch (e) { out.lastChild.textContent = `Could not list the devices: ${e.message}`; return; }
      if (st.kind !== 'serial') return;
      if (!found.some((d) => d.path === st.serial_port)) st.serial_port = found.length === 1 ? found[0].path : '';
      out.textContent = '';
      out.append(seg, ...(found.length ? found.map((d) => el('label', { class: 'chk setup-device' },
        el('input', { type: 'radio', name: 'setup-device', checked: d.path === st.serial_port, onchange: () => { st.serial_port = d.path; edited(); } }), el('span', { text: d.name })))
        : [box('warn', 'No USB device is passed in to MeshChat. This needs a one-time step on the server.')]),
      el('div', { class: 'rowbtns' }, btn('Look again', draw)), note('Only devices the server shares with MeshChat can appear.'));
      changed();
    };
    draw();
    return out;
  }
  // the outcome of the last test, with the "I understand" tick for a different radio
  function outcome(st, changed) {
    const r = st.result;
    if (!r) return box('', 'Not tested yet.');
    if (r.running) return box('', 'Testing…');
    if (!r.ok) return box('bad', el('b', { text: r.message || 'No radio answered.' }), el('div', { text: 'Your current setting is unchanged.' }));
    const name = r.radio.name || short(r.radio.public_key);
    if (!r.different) return box('good', el('b', { text: r.in_use ? `Already connected: ${name}` : `The radio answered: ${name}` }), el('div', { text: 'The test changed nothing.' }));
    const tick = el('input', { type: 'checkbox', checked: st.understood, onchange: (e) => { st.understood = e.target.checked; changed(); } });
    return box('warn', el('b', { text: `This is a different radio: ${name}` }),
      el('div', { text: 'Saving makes a backup first, then copies your contacts and channels to it and changes what it holds.' }),
      el('label', { class: 'chk' }, tick, el('span', { text: 'I understand' })));
  }
  async function test(st, changed) {
    const asked = JSON.stringify(target(st));
    st.result = { running: true }; st.understood = false; changed();
    let r;
    try { r = await post('/api/radio/connection/test', target(st)); } catch (e) { r = { ok: false, message: e.message }; }
    if (JSON.stringify(target(st)) !== asked) return;   // edited while testing: that answer is about something else
    st.result = r; changed();
  }
  // save, then wait for the server to say how it went
  async function connect(st) {
    const job = await putJson('/api/radio/connection', Object.assign(target(st), { confirm_different: !!(st.result && st.result.different && st.understood) }));
    const until = Date.now() + 240000;
    while (Date.now() < until) {
      await wait(1000);
      let now;
      try { now = await get('/api/radio/connection'); } catch (e) { continue; }
      if (!now.change || now.change.id !== job.id) throw new Error('The server restarted. Check the connection and try again.');
      if (now.change.status !== 'running') { if (now.change.status !== 'ok') throw new Error(now.change.message); return now.change.message; }
    }
    throw new Error('The server has not said how it went. Look at Settings, Connection in a moment.');
  }

  // ---------- personal settings ----------
  function words(label, list, hint) {
    const chips = el('div', { class: 'setup-chips' });
    const input = el('input', { type: 'text', maxlength: 64, autocomplete: 'off', 'aria-label': `Add to: ${label}`, placeholder: 'Add a word' });
    const draw = () => {
      chips.textContent = '';
      chips.append(...list.map((w, i) => el('button', { class: 'fchip', type: 'button', 'aria-label': `Remove ${w}`, text: `${w} ×`, onclick: () => { list.splice(i, 1); draw(); } })));
    };
    const add = () => { const w = input.value.trim(); if (w && !list.some((x) => x.toLowerCase() === w.toLowerCase())) list.push(w); input.value = ''; draw(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    draw();
    const node = el('div', { class: 'fld' }, el('span', { class: 'lbl', text: label }), chips, el('div', { class: 'set-row' }, input, btn('Add', add, 'small')), el('span', { class: 'hint', text: hint }));
    return { node, add };
  }
  // a form on the values in `p`; read() gives what it holds now (a word still in a box counts)
  function personalForm(p) {
    const terms = [...p.mention_terms], ignore = [...p.mention_ignore];
    const repeaters = S.contacts.filter((c) => c.type === 2).sort((a, b) => String(a.name || a.public_key).localeCompare(String(b.name || b.public_key)));
    const known = repeaters.some((c) => c.public_key === p.repeater_key);
    const repeater = el('select', { 'aria-label': 'My repeater' },
      el('option', { value: '', text: 'None chosen' }),
      !known && p.repeater_key ? el('option', { value: p.repeater_key, text: `Saved repeater ${short(p.repeater_key)}`, selected: true }) : null,
      repeaters.map((c) => el('option', { value: c.public_key, text: c.name || short(c.public_key), selected: c.public_key === p.repeater_key })));
    const days = (label, value) => el('select', { 'aria-label': label }, [...new Set([...DAY_CHOICES, value])].sort((a, b) => a - b).map((d) => el('option', { value: String(d), text: d === 1 ? '1 day' : `${d} days`, selected: d === value })));
    const keep = days('Keep mentions listed for', p.mention_days), hide = days('Hide direct messages older than', p.dm_hide_days);
    const send = el('input', { type: 'checkbox', checked: p.send_enabled });
    const mine = words('Words that count as a mention', terms, 'Messages from others with one of these are collected under Mentions. Capitals do not matter.');
    const not = words('Ignore this text', ignore, 'Text holding one of those words that is not about you, such as your repeater’s name.');
    const node = el('div', { class: 'set-form' },
      field('My repeater', repeater, repeaters.length ? 'Its readings are shown first.' : 'Your repeaters appear here once the radio is connected.'),
      mine.node, not.node, field('Keep mentions listed for', keep), field('Hide direct messages older than', hide, 'Search still finds them, and unread ones stay.'),
      el('label', { class: 'chk' }, send, el('span', { text: 'Allow sending messages' })), note('Off: the server refuses to send messages. Adverts and repeater requests still work.'));
    return { node, read: () => { mine.add(); not.add(); return { repeater_key: repeater.value, mention_terms: terms, mention_ignore: ignore, mention_days: Number(keep.value), dm_hide_days: Number(hide.value), send_enabled: send.checked }; } };
  }

  // ---------- the first-run guide ----------
  const later = () => { try { return sessionStorage.getItem(SKIP) === '1'; } catch (e) { return false; } };
  async function wizard(conn) {
    if (document.getElementById('setup')) return;
    const st = newState(conn);
    let auth = { enabled: false }, personal = null, step = 1;
    try { auth = await get('/api/auth/status'); } catch (e) { /* an older back end: no sign-in step */ }
    try { personal = await get('/api/personal'); } catch (e) { return; }
    const body = el('div', { class: 'set-form' });
    const panel = el('div', { id: 'setup', class: 'signin setup' }, el('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Set up MeshChat' }, body));
    document.body.append(panel);
    const close = () => { try { sessionStorage.setItem(SKIP, '1'); } catch (e) { /* blocked */ } panel.remove(); ui.redraw(); };
    const err = el('div', { class: 'dlg-err', role: 'alert' });
    const show = (n, title, ...kids) => {
      step = n; err.textContent = '';
      body.textContent = '';
      body.append(el('div', { class: 'setup-steps', role: 'img', 'aria-label': `Step ${n} of 5` }, [1, 2, 3, 4, 5].map((i) => el('i', { class: i <= n ? 'on' : '' }))),
        el('h2', { text: title }), ...kids.filter(Boolean), err, el('button', { class: 'btn link', type: 'button', text: 'Finish later', onclick: close }));
      panel.scrollTop = 0;
    };
    const buttons = (...kids) => el('div', { class: 'dlg-btns' }, ...kids);
    // runs a button's work; what goes wrong is shown under the fields
    const busy = (text, run, cls = 'primary') => { const b = btn(text, async () => { err.textContent = ''; b.disabled = true; try { await run(); } catch (e) { err.textContent = e.message || String(e); b.disabled = false; } }, cls); return b; };

    function password() {
      if (auth.enabled || auth.managed_by_server) {
        show(1, 'Sign-in password', note(auth.enabled ? 'Sign-in is on.' : 'Sign-in is managed by the server.'), buttons(btn('Continue', radio, 'primary')));
        return;
      }
      const on = el('input', { type: 'checkbox' });
      const secret = (label) => el('input', { type: 'password', autocomplete: 'new-password', maxlength: 256, 'aria-label': label });
      const first = secret('New password'), second = secret('Type it again');
      const fields = el('div', { class: 'set-form', hidden: true }, field('New password', first, 'At least 8 characters'), field('Type it again', second), note('You get a recovery code next.'),
        location.protocol === 'https:' ? null : el('div', { class: 'note warn', text: 'This address is plain http. A password sent over it can be read on your network.' }));
      const without = note('Without it, anyone on your network can use MeshChat, and changing the radio after this setup needs it on. You can switch it on later under Settings, Security.');
      const go = busy('Skip for now', async () => {
        if (!on.checked) { radio(); return; }
        window.meshAuth.checkNew(first.value, second.value);
        const r = await post('/api/auth/enable', { password: first.value });
        auth = { enabled: true };
        window.meshAuth.showCode(r.recovery_code, radio);
      });
      on.addEventListener('change', () => { fields.hidden = !on.checked; without.hidden = on.checked; go.textContent = on.checked ? 'Continue' : 'Skip for now'; });
      show(1, 'Sign-in password (optional)', el('label', { class: 'chk' }, on, el('span', { text: 'Require a password' })), fields, without, buttons(go));
    }
    function radio() {
      const next = btn('Continue', testing, 'primary');
      const update = () => { next.disabled = !filled(st); };
      show(2, 'Find your radio', finder(st, update), buttons(btn('Back', password), next));
      update();
    }
    function testing() {
      const result = el('div'), back = btn('Back', radio);
      const check = btn('Test connection', () => test(st, update));
      const next = btn('Continue', you);
      const update = () => {
        if (step !== 3) return;
        result.textContent = ''; result.append(outcome(st, update));
        next.disabled = !passed(st); next.className = `btn${passed(st) ? ' primary' : ''}`;
        check.disabled = !!(st.result && st.result.running); check.className = `btn${passed(st) ? '' : ' primary'}`;
      };
      show(3, 'Test the connection', box('', el('b', { text: describe(target(st)) }), el('div', { text: 'Not saved yet' })), result, el('div', { class: 'rowbtns' }, check), buttons(back, next));
      update();
    }
    function you() {
      const form = personalForm(personal);
      show(4, 'About you', form.node, buttons(btn('Back', testing), busy('Continue', async () => { personal = await putJson('/api/personal', form.read(), 'PATCH'); ui.applyPersonal(personal); done(); })));
    }
    function done() {
      const repeater = S.contacts.find((c) => c.public_key === personal.repeater_key);
      const row = (label, value) => ui.kv(label, value);
      show(5, 'Ready to connect', el('div', { class: 'set-list' }, row('Radio', describe(target(st))), row('My repeater', repeater ? repeater.name || short(repeater.public_key) : 'none chosen'),
        row('Sending', personal.send_enabled ? 'On' : 'Off'), row('Sign-in password', auth.enabled || auth.managed_by_server ? 'On' : 'Off')),
      note('If the radio does not connect, nothing is lost and you stay on this screen.'),
      buttons(btn('Back', you), busy('Save and connect', async () => {
        toast('Connecting to the radio…');
        toast(await connect(st));
        panel.remove(); location.hash = '#/settings/connection'; location.reload();
      })));
    }
    password();
  }
  // at the start: a new install, where nothing is set up yet, gets the guide
  async function offer() {
    if (later()) return;
    let conn;
    try { conn = await get('/api/radio/connection'); } catch (e) { return; }
    if (conn.needs_setup) wizard(conn);
  }

  return { finder, outcome, test, connect, newState, target, filled, passed, describe, personalForm, wizard, offer };
};
})();
