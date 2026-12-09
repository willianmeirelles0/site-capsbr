/* GET    /api/vendedor/session                         → { configured, authed, user }
   POST   /api/vendedor/session  { email, senha }       → entra (cookie de sessão)
   PUT    /api/vendedor/session  { senhaAtual, novaSenha } → troca a própria senha
   DELETE /api/vendedor/session                         → sai */
import crypto from 'node:crypto';
import { json } from '../_lib/auth.js';
import { kvGet, kvDel, kvIncr, storeKind } from '../_lib/store.js';
import { getUserByEmail, verifyPassword, verifyDummy, publicUser, updateUser, normEmail } from '../_lib/users.js';
import { configured, notConfigured, authenticate, createSession, destroySession, revokeAll, clearCookie, sameOrigin, vendedorOnly } from '../_lib/vsession.js';
import { audit, atorDe, ANONIMO } from '../_lib/audit.js';

const IP_JANELA = 10 * 60, IP_MAX = 8;       // por IP: 8 tentativas a cada 10 min
const EMAIL_BLOQUEIO = 15 * 60, EMAIL_MAX = 5; // por e-mail: 5 erros seguidos bloqueiam por 15 min
const ipOf = req => (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
const hashKey = s => crypto.createHash('sha256').update(s).digest('base64url').slice(0, 24);
const IP_KEY = req => `capsbr:vlogin:ip:${hashKey(ipOf(req))}`;
const FALHAS_KEY = email => `capsbr:vlogin:falhas:${hashKey(email)}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ERRO_LOGIN = 'E-mail ou senha incorretos.';

export async function GET(req) {
  if (!configured()) return json({ configured: false, authed: false });
  try {
    const ctx = await authenticate(req);
    return json({ configured: true, authed: !!ctx, user: ctx ? publicUser(ctx.user) : null });
  } catch (err) {
    console.error('[vendedor]', err);
    return json({ configured: true, authed: false, error: 'Banco de dados indisponível.' }, 500);
  }
}

export async function POST(req) {
  if (!sameOrigin(req)) return json({ error: 'Requisição bloqueada.' }, 403);
  if (!configured()) return notConfigured();
  if (storeKind() === 'none') return json({ error: 'Banco de dados não conectado.' }, 500);
  let body = {};
  try { body = await req.json(); } catch { }
  const email = normEmail(body.email);
  const senha = typeof body.senha === 'string' ? body.senha.slice(0, 200) : '';

  if (await kvIncr(IP_KEY(req), IP_JANELA) > IP_MAX) {
    await audit({ ator: ANONIMO, acao: 'vendedor.login', resultado: 'negado', detalhe: 'limite de tentativas por IP' });
    return json({ error: 'Muitas tentativas. Aguarde 10 minutos e tente de novo.' }, 429);
  }
  if (Number(await kvGet(FALHAS_KEY(email))) >= EMAIL_MAX) {
    await audit({ ator: ANONIMO, acao: 'vendedor.login', resultado: 'negado', detalhe: 'e-mail bloqueado temporariamente' });
    return json({ error: 'Acesso bloqueado temporariamente por muitas tentativas. Aguarde 15 minutos.' }, 429);
  }

  const user = email ? await getUserByEmail(email) : null;
  const ok = user ? await verifyPassword(senha, user.senhaHash) : await verifyDummy(senha);
  if (!ok || !user.ativo || user.papel !== 'vendedor') {
    await kvIncr(FALHAS_KEY(email), EMAIL_BLOQUEIO);
    await audit({ ator: ANONIMO, acao: 'vendedor.login', alvo: user ? user.id : '', resultado: 'negado', detalhe: ok && user && !user.ativo ? 'usuário desativado' : 'senha ou e-mail incorretos' });
    await sleep(700);
    return json({ error: ERRO_LOGIN }, 401);
  }

  await kvDel(FALHAS_KEY(email), IP_KEY(req));
  const cookie = await createSession(req, user);
  await audit({ ator: atorDe(user), acao: 'vendedor.login', alvo: user.id });
  return json({ ok: true, user: publicUser(user) }, 200, { 'Set-Cookie': cookie });
}

export const PUT = vendedorOnly(async (req, { user }) => {
  let body = {};
  try { body = await req.json(); } catch { }
  const atual = typeof body.senhaAtual === 'string' ? body.senhaAtual.slice(0, 200) : '';
  if (!await verifyPassword(atual, user.senhaHash)) {
    await audit({ ator: atorDe(user), acao: 'vendedor.trocar_senha', alvo: user.id, resultado: 'negado', detalhe: 'senha atual incorreta' });
    await sleep(700);
    return json({ error: 'A senha atual está incorreta.' }, 401);
  }
  const r = await updateUser(user.id, { senha: body.novaSenha });
  if (r.error) return json({ error: r.error }, r.status || 422);
  await revokeAll(user.id);
  const cookie = await createSession(req, r.user);
  await audit({ ator: atorDe(user), acao: 'vendedor.trocar_senha', alvo: user.id });
  return json({ ok: true }, 200, { 'Set-Cookie': cookie });
}, { mutating: true });

export async function DELETE(req) {
  if (!sameOrigin(req)) return json({ error: 'Requisição bloqueada.' }, 403);
  if (configured() && storeKind() !== 'none') {
    try {
      const ctx = await authenticate(req);
      if (ctx) {
        await destroySession(ctx.sid, ctx.user.id);
        await audit({ ator: atorDe(ctx.user), acao: 'vendedor.logout', alvo: ctx.user.id });
      }
    } catch (err) { console.error('[vendedor]', err); }
  }
  return json({ ok: true }, 200, { 'Set-Cookie': clearCookie(req) });
}
