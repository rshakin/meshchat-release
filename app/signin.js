// Optional sign-in: the requests that carry the session, the screen a signed-out device gets, and the recovery code.
(() => {
'use strict';
let api = '', watching = false, checking = false;

function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.filter((c) => c != null && c !== false));
  return n;
}
// null when the back end has no sign-in (an older one) or cannot be asked; the page then carries on as before
async function status() {
  try { const r = await fetch(`${api}/api/auth/status`, { cache: 'no-store', credentials: 'include' }); return r.ok ? await r.json() : null; }
  catch (e) { return null; }
}
// a request was refused, or the live connection closed: if this device is signed out now, start again at the sign-in screen
async function lost() {
  if (!watching || checking) return;
  checking = true;
  const s = await status();
  if (s && s.enabled && !s.signed_in) { watching = false; location.reload(); }
  checking = false;
}
async function meshFetch(url, opts) {
  const r = await fetch(url, Object.assign({ credentials: 'include' }, opts));   // include: also when the page has its own address
  if (r.status === 401) lost();
  return r;
}
async function send(path, body) {
  const r = await fetch(api + path, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch (e) { /* no body */ }
  if (!r.ok) throw new Error(typeof j.detail === 'string' ? j.detail : `The server answered ${r.status}`);
  return j;
}

// ---------- full-screen panels ----------
const input = (label, attrs) => { const i = el('input', Object.assign({ 'aria-label': label, required: true }, attrs)); return [el('label', { class: 'fld' }, el('span', { class: 'lbl', text: label }), i), i]; };
const secret = (label, autocomplete) => input(label, { type: 'password', autocomplete, maxlength: 256 });
function panel(title, kids) {
  const old = document.getElementById('signin'); if (old) old.remove();
  const box = el('div', { id: 'signin', class: 'signin' }, el('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, el('h2', { text: title }), ...kids));
  document.body.append(box);
  return box;
}
// a form that shows what went wrong under its fields
function form(fields, buttons, run) {
  const err = el('div', { class: 'dlg-err', role: 'alert' });
  const go = buttons[buttons.length - 1];
  return el('form', { class: 'dlg-form', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; go.disabled = true;
    try { await run(); } catch (x) { err.textContent = x.message || String(x); go.disabled = false; }
  } }, ...fields, err, el('div', { class: 'dlg-btns' }, ...buttons));
}
const submit = (text) => el('button', { class: 'btn primary', type: 'submit', text });

function signInScreen() {
  const [passwordField, password] = secret('Password', 'current-password');
  const stay = el('input', { type: 'checkbox', checked: true });
  const name = el('input', { type: 'text', autocomplete: 'username', value: 'MeshChat', hidden: true });   // lets a password manager file it
  panel('Sign in to MeshChat', [
    form([name, passwordField, el('label', { class: 'chk' }, stay, el('span', { text: 'Stay signed in on this device for 90 days' }))], [submit('Sign in')], async () => {
      await send('/api/auth/login', { password: password.value, stay: stay.checked }); location.reload();
    }),
    el('button', { class: 'btn link', type: 'button', text: 'Forgot password?', onclick: forgotScreen })]);
  if (!document.body.classList.contains('phone')) password.focus();
}
function forgotScreen() {
  const [codeField, code] = input('Recovery code', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 40 });
  const [newField, fresh] = secret('New password', 'new-password'), [againField, again] = secret('Type it again', 'new-password');
  panel('Forgot password', [
    form([codeField, newField, againField], [el('button', { class: 'btn', type: 'button', text: 'Back', onclick: signInScreen }), submit('Set new password')], async () => {
      checkNew(fresh.value, again.value);
      const r = await send('/api/auth/recover', { recovery_code: code.value, password: fresh.value });
      showCode(r.recovery_code, () => location.reload());
    }),
    el('div', { class: 'hint', text: 'No code? Someone with access to the server can reset the password. That cannot be done from this page.' })]);
}
function checkNew(a, b) {
  if (a.length < 8) throw new Error('Use at least 8 characters');
  if (a !== b) throw new Error('The two passwords are not the same');
}
// shown once, and only closed by its button: it is not stored anywhere in readable form
function showCode(code, done) {
  const box = el('div', { class: 'signin-code', text: code });
  const copy = window.isSecureContext && navigator.clipboard ? el('button', { class: 'btn', type: 'button', text: 'Copy', onclick: () => navigator.clipboard.writeText(code) }) : null;
  const shown = panel('Your recovery code', [box,
    el('div', { class: 'hint', text: 'Shown only now. Keep it somewhere outside MeshChat: it sets a new password if you forget yours, and works once.' }),
    el('div', { class: 'dlg-btns' }, copy, el('button', { class: 'btn primary', type: 'button', text: 'I saved it', onclick: () => { shown.remove(); if (done) done(); } }))]);
}

// called once at the start; true = the sign-in screen is up and the page should not load anything
async function gate(base) {
  api = base;
  const s = await status();
  if (s && s.enabled && !s.signed_in) { signInScreen(); return true; }
  watching = true;
  return false;
}
window.meshFetch = meshFetch;
window.meshAuth = { gate, lost, showCode, checkNew };
})();
