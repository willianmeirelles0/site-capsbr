/* CapsBR · área do vendedor (Fase 1: entrar, sair, trocar senha) */
const $ = (s, el = document) => el.querySelector(s);

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'x-capsbr-vendedor': '1', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { }
  return { ok: res.ok, status: res.status, data };
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' toast--' + kind : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, kind === 'err' ? 5000 : 2800);
}
const showErr = (el, msg) => { el.hidden = !msg; el.textContent = msg || ''; };

function showLogin(msg = '', lock = false) {
  $('#app').hidden = true;
  $('#login').hidden = false;
  showErr($('#loginErr'), msg);
  $('#loginEmail').disabled = lock; $('#loginPw').disabled = lock; $('#loginBtn').disabled = lock;
  if (!lock) setTimeout(() => ($('#loginEmail').value ? $('#loginPw') : $('#loginEmail')).focus(), 30);
}

function showApp(user) {
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#userName').textContent = user.nome;
  $('#hello').textContent = `Olá, ${user.nome.split(/\s+/)[0]}!`;
}

async function boot() {
  const r = await api('/api/vendedor/session').catch(() => ({ data: {} }));
  if (r.data.configured === false) return showLogin('A área do vendedor ainda não foi configurada. Fale com a CapsBR.', true);
  if (r.data.authed && r.data.user) return showApp(r.data.user);
  showLogin(r.data.error || '');
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#loginBtn');
  btn.disabled = true; btn.textContent = 'Entrando…';
  const r = await api('/api/vendedor/session', { method: 'POST', body: { email: $('#loginEmail').value, senha: $('#loginPw').value } }).catch(() => ({ ok: false, data: {} }));
  btn.disabled = false; btn.textContent = 'Entrar';
  if (!r.ok) { $('#loginPw').value = ''; return showLogin(r.data.error || 'Não foi possível entrar. Tente de novo.'); }
  $('#loginPw').value = '';
  showApp(r.data.user);
});

$('#logoutBtn').addEventListener('click', async () => {
  await api('/api/vendedor/session', { method: 'DELETE' }).catch(() => {});
  showLogin();
});

$('#pwForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#pwErr');
  const nova = $('#pwNova').value, nova2 = $('#pwNova2').value;
  if (nova !== nova2) return showErr(err, 'As duas senhas novas não são iguais.');
  if (nova.length < 10) return showErr(err, 'A nova senha precisa ter pelo menos 10 caracteres.');
  showErr(err, '');
  const btn = $('#pwBtn'); btn.disabled = true;
  const r = await api('/api/vendedor/session', { method: 'PUT', body: { senhaAtual: $('#pwAtual').value, novaSenha: nova } }).catch(() => ({ ok: false, data: {} }));
  btn.disabled = false;
  if (r.status === 401 && !r.data.error?.includes('senha atual')) return showLogin('Sua sessão expirou. Entre de novo.');
  if (!r.ok) return showErr(err, r.data.error || 'Não foi possível trocar a senha.');
  $('#pwForm').reset();
  toast('Senha alterada. As outras sessões foram encerradas.', 'ok');
});

boot();
