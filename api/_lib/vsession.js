/* Sessão da área do vendedor.
   A sessão fica no servidor (Redis), e o cookie só carrega o id assinado com
   VENDEDOR_SESSION_SECRET. Assim dá para encerrar o acesso na hora: desativar
   o vendedor ou trocar a senha apaga as sessões dele.
   Cookie separado do admin (outro nome, outro caminho, outra chave): uma
   sessão de vendedor nunca é aceita em /api/admin. */
import crypto from 'node:crypto';
import { kvGet, kvSet, kvDel, kvSadd, kvSrem, kvSmembers, storeKind } from './store.js';
import { getUser } from './users.js';
import { json } from './auth.js';

const COOKIE = 'capsbr_vend';
export const TTL = 60 * 60 * 8; // 8 horas
const SESS = sid => `capsbr:vsess:${sid}`;
const USER_SESS = uid => `capsbr:usr:${uid}:sess`;

const secret = () => process.env.VENDEDOR_SESSION_SECRET || '';
export const configured = () => secret().length >= 32;
const sign = data => crypto.createHmac('sha256', 'capsbr-vendedor:' + secret()).update(data).digest('base64url');
const safeEq = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

const isLocal = req => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(new URL(req.url).host);
const cookieAttrs = req => `Path=/api/vendedor; HttpOnly; SameSite=Strict${isLocal(req) ? '' : '; Secure'}`;
export const clearCookie = req => `${COOKIE}=; Max-Age=0; ${cookieAttrs(req)}`;

function readSid(req) {
  const raw = (req.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (!raw) return '';
  const [sid, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!sid || !sig || !safeEq(sig, sign(sid))) return '';
  return sid;
}

/** cria a sessão e devolve o cabeçalho Set-Cookie */
export async function createSession(req, user) {
  const sid = crypto.randomBytes(24).toString('base64url');
  await kvSet(SESS(sid), JSON.stringify({ uid: user.id, criadoEm: new Date().toISOString() }), TTL);
  await kvSadd(USER_SESS(user.id), sid);
  return `${COOKIE}=${sid}.${sign(sid)}; Max-Age=${TTL}; ${cookieAttrs(req)}`;
}

/** { user, sid } se a sessão for válida e o vendedor estiver ativo; senão null */
export async function authenticate(req) {
  if (!configured()) return null;
  const sid = readSid(req);
  if (!sid) return null;
  const raw = await kvGet(SESS(sid));
  if (!raw) return null;
  const { uid } = JSON.parse(raw);
  const user = await getUser(uid);
  if (!user || !user.ativo || user.papel !== 'vendedor') { await destroySession(sid, uid); return null; }
  return { user, sid };
}

export async function destroySession(sid, uid) {
  await kvDel(SESS(sid));
  if (uid) await kvSrem(USER_SESS(uid), sid);
}

/** encerra todas as sessões de um usuário (desativação, troca de senha) */
export async function revokeAll(uid) {
  const sids = await kvSmembers(USER_SESS(uid));
  await kvDel(...sids.map(SESS), USER_SESS(uid));
}

/* Proteção contra requisições de outros sites: cabeçalho próprio + mesma origem */
export function sameOrigin(req) {
  if (req.headers.get('x-capsbr-vendedor') !== '1') return false;
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try { return new URL(origin).host === new URL(req.url).host || new URL(origin).host === req.headers.get('x-forwarded-host'); } catch { return false; }
}

export const notConfigured = () => json({ error: 'Área do vendedor sem configuração. Defina VENDEDOR_SESSION_SECRET (mínimo 32 caracteres) nas variáveis de ambiente.' }, 503);

/** envolve um handler exigindo vendedor logado (e mesma origem quando altera dados) */
export const vendedorOnly = (fn, { mutating = false } = {}) => async req => {
  if (!configured()) return notConfigured();
  if (storeKind() === 'none') return json({ error: 'Banco de dados não conectado.' }, 500);
  if (mutating && !sameOrigin(req)) return json({ error: 'Requisição bloqueada.' }, 403);
  try {
    const ctx = await authenticate(req);
    if (!ctx) return json({ error: 'Sessão expirada. Entre novamente.' }, 401, { 'Set-Cookie': clearCookie(req) });
    return await fn(req, ctx);
  } catch (err) {
    console.error('[vendedor]', err);
    return json({ error: 'Erro interno ao processar. Tente de novo.' }, 500);
  }
};
