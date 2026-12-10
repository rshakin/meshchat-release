// Phone alerts (Web Push), phone layout only. Off until switched on here; the back end decides what alerts this phone
// (muted channels and blocked senders never do). An iPhone allows it only for MeshChat opened over https from the Home Screen.
(() => {
'use strict';
const KINDS = [['direct', 'Direct messages', true], ['mentions', 'Messages that mention you', true], ['channels', 'Every channel message', false]];

window.meshAlerts = (ui) => {
  const { S, C, el, store } = ui;
  const wanted = () => Object.assign(Object.fromEntries(KINDS.map(([k, , on]) => [k, on])), store.get('push-kinds', {}));
  const isOn = () => !!store.get('push-on', false);   // this phone's own memory; the screen checks the real state
  const standalone = () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
  // why this window cannot have alerts, or '' when it can
  function obstacle() {
    if (!window.isSecureContext) return 'insecure';
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return isApple() && !standalone() ? 'install' : 'unsupported';
    return '';
  }
  const SAYS = {
    insecure: 'Alerts need MeshChat’s secure (https) address. Open that address, add it to the Home Screen and switch alerts on there.',
    install: 'On an iPhone, alerts work only from the Home Screen: in Safari tap Share, then Add to Home Screen. Open MeshChat from the new icon and come back here.',
    unsupported: 'This browser cannot receive alerts. An iPhone needs iOS 16.4 or newer.',
    blocked: 'Notifications are blocked for MeshChat. Allow them in the iPhone’s Settings, under Notifications, then MeshChat.',
    server: 'The back end does not offer phone alerts yet.'
  };
  const bytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
  const same = (buffer, want) => { if (!buffer) return true; const have = new Uint8Array(buffer); return have.length === want.length && have.every((v, i) => v === want[i]); };

  // the registration, the server's public key and this phone's subscription, made ready before any tap
  let ready = null;
  async function prepare() {
    await navigator.serviceWorker.register('sw.js');
    const reg = await navigator.serviceWorker.ready;
    const key = bytes((await ui.get('/api/push/key')).public_key);
    let sub = await reg.pushManager.getSubscription();
    if (sub && !same(sub.options && sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }   // made for another server key
    ready = { reg, key, sub };
    return ready;
  }
  function save(sub, kinds) {
    const j = sub.toJSON();
    return ui.post('/api/push/subscribe', { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, label: isApple() ? 'iPhone or iPad' : 'Phone', kinds });
  }
  async function turnOn() {
    // asked first, while the tap still counts: an iPhone refuses the question otherwise
    if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications were not allowed.');
    ready.sub = await ready.reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: ready.key });
    await save(ready.sub, wanted());
    store.set('push-on', true);
  }
  async function turnOff() {
    if (ready.sub) {
      await ui.post('/api/push/unsubscribe', { endpoint: ready.sub.endpoint });
      await ready.sub.unsubscribe(); ready.sub = null;
    }
    store.set('push-on', false);
  }

  async function screen() {
    const body = el('div', { class: 'detail', id: 'alerts' });
    const token = ++S.openToken, stale = () => token !== S.openToken || !body.isConnected;
    ui.setMain(ui.head('Phone alerts', ''), body);
    const note = (text, cls) => el('div', { class: `note${cls ? ` ${cls}` : ''}`, text });
    const about = note('An alert shows the sender and the message. Muted channels and blocked senders never alert. The text travels through the phone maker’s push service, encrypted so that only this phone can read it.');
    let why = obstacle(), state = null;
    const toggle = (label, on, change) => {
      const box = el('input', { type: 'checkbox', role: 'switch', checked: on, onchange: async () => {
        box.disabled = true;
        try { await change(box.checked); } catch (e) { ui.toast(e.message || 'That did not work', true); }
        if (!stale()) refresh();
      } });
      return el('label', { class: 'pli ptoggle' }, el('span', { class: 'grow', text: label }), box);
    };
    function draw() {
      body.textContent = '';
      if (why) { body.append(note(SAYS[why] || why), about); return; }
      const on = !!(state && state.subscribed);
      body.append(el('div', { class: 'plist' }, toggle('Alerts on this phone', on, (v) => (v ? turnOn() : turnOff()))));
      if (on) {
        const kinds = state.kinds;
        body.append(el('div', { class: 'lbl', text: 'ALERT ME ABOUT' }),
          el('div', { class: 'plist' }, KINDS.map(([k, label]) => toggle(label, !!kinds[k], async (v) => {
            const next = Object.assign({}, kinds, { [k]: v });
            await save(ready.sub, next); store.set('push-kinds', next);
          }))),
          el('button', { class: 'btn', type: 'button', text: 'Send a test alert', onclick: async (e) => {
            const b = e.currentTarget; b.disabled = true;
            try { await ui.post('/api/push/test', { endpoint: ready.sub.endpoint }); ui.toast('Test alert sent'); }
            catch (x) { ui.toast(x.message, true); }
            b.disabled = false;
          } }),
          note(`Alerts are on for ${state.phones} device${state.phones === 1 ? '' : 's'}.`));
        if (kinds.mentions && !C.mentionTerms.length) body.append(note('No mention words are set yet (Settings, Personal), so nothing counts as a mention.'));
      } else body.append(note('Off. Nothing is sent to this phone.'));
      body.append(about);
    }
    // the real state: what the phone holds and what the back end knows
    async function refresh() {
      why = obstacle();
      if (!why) {
        try {
          const r = ready || await prepare();
          if (Notification.permission === 'denied') why = 'blocked';
          else {
            state = r.sub && Notification.permission === 'granted' ? await ui.post('/api/push/state', { endpoint: r.sub.endpoint }) : { subscribed: false };
            store.set('push-on', !!state.subscribed);
            if (state.subscribed) store.set('push-kinds', state.kinds);
          }
        } catch (e) { why = /HTTP 404/.test(e.message) ? 'server' : `Phone alerts could not be checked: ${e.message}`; }
      }
      if (!stale()) draw();
    }
    body.append(note('Checking…'));
    await refresh();
  }

  // at start, a phone with alerts on tells the back end again: its address may have changed, and it may have signed in anew
  async function sync() {
    if (!isOn() || obstacle()) return;
    try {
      const r = await prepare();
      if (r.sub && Notification.permission === 'granted') await save(r.sub, wanted()); else store.set('push-on', false);
    } catch (e) { /* tried again at the next start */ }
  }
  // a tapped alert asks the open app to show that conversation
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => {
      const d = e.data || {};
      if (d.type === 'badge') ui.iconBadge();
      if (d.type === 'open' && /^#\/(channel|dm)\/[0-9A-Za-z]+$/.test(d.hash)) ui.go(d.hash);
    });
    if (navigator.serviceWorker.startMessages) navigator.serviceWorker.startMessages();
  }

  // the line under "Phone alerts" on the Radio screen
  const summary = () => { const why = obstacle(); return why === 'insecure' ? 'Needs the secure address' : why === 'install' ? 'Needs the Home Screen app' : why ? 'Not available here' : isOn() ? 'On' : 'Off'; };
  return { screen, sync, summary };
};
})();
