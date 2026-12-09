/* Usuários da área do vendedor.
   O admin continua entrando com ADMIN_PASSWORD (não é um usuário aqui).
   Senhas: scrypt com salt aleatório; nunca são gravadas nem devolvidas. */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { kvGet, kvSet, kvSadd, kvSmembers } from './store.js';

const scrypt = promisify(crypto.scrypt);
const N = 16384, R = 8, P = 1, KEYLEN = 64;

const USER = id => `capsbr:usr:${id}`;
const BY_EMAIL = email => `capsbr:usr:email:${email}`;
const INDEX = 'capsbr:usrs';

export const SENHA_MIN = 10;

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = await scrypt(String(pw), salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${h.toString('base64url')}`;
}

export async function verifyPassword(pw, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64url');
  const got = await scrypt(String(pw), Buffer.from(salt, 'base64url'), expected.length, { N: +n, r: +r, p: +p });
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

// usado quando o e-mail não existe, para o tempo de resposta não denunciar isso
let dummy = null;
export async function verifyDummy(pw) {
  dummy = dummy || await hashPassword(crypto.randomBytes(12).toString('hex'));
  await verifyPassword(pw, dummy);
  return false;
}

export const normEmail = e => String(e || '').trim().toLowerCase().slice(0, 120);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const cleanNome = s => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60);

/** o que pode sair da API: nunca o hash */
export const publicUser = u => u && ({ id: u.id, nome: u.nome, email: u.email, papel: u.papel, ativo: u.ativo, criadoEm: u.criadoEm, atualizadoEm: u.atualizadoEm });

export function validarSenha(senha) {
  if (typeof senha !== 'string' || senha.length < SENHA_MIN) return `A senha precisa ter pelo menos ${SENHA_MIN} caracteres.`;
  if (senha.length > 200) return 'Senha longa demais.';
  return '';
}

export async function getUser(id) {
  if (!id) return null;
  const v = await kvGet(USER(id));
  return v ? JSON.parse(v) : null;
}

export async function getUserByEmail(email) {
  const id = await kvGet(BY_EMAIL(normEmail(email)));
  return id ? getUser(id) : null;
}

export async function listUsers() {
  const ids = await kvSmembers(INDEX);
  const all = await Promise.all(ids.map(getUser));
  return all.filter(Boolean).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

async function saveUser(u) {
  await kvSet(USER(u.id), JSON.stringify(u));
}

/** cria um vendedor; devolve { user } ou { error } */
export async function createUser({ nome, email, senha }) {
  const n = cleanNome(nome), e = normEmail(email);
  if (n.length < 2) return { error: 'Informe o nome.' };
  if (!EMAIL_RE.test(e)) return { error: 'E-mail inválido.' };
  const errSenha = validarSenha(senha);
  if (errSenha) return { error: errSenha };
  if (await kvGet(BY_EMAIL(e))) return { error: 'Já existe um usuário com este e-mail.' };
  const now = new Date().toISOString();
  const user = { id: 'u_' + crypto.randomBytes(8).toString('base64url'), nome: n, email: e, papel: 'vendedor', ativo: true, senhaHash: await hashPassword(senha), criadoEm: now, atualizadoEm: now };
  await saveUser(user);
  await kvSet(BY_EMAIL(e), user.id);
  await kvSadd(INDEX, user.id);
  return { user };
}

/** altera nome, ativo e/ou senha; devolve { user, mudouAcesso } ou { error } */
export async function updateUser(id, { nome, ativo, senha } = {}) {
  const u = await getUser(id);
  if (!u) return { error: 'Usuário não encontrado.', status: 404 };
  let mudouAcesso = false;
  if (nome !== undefined) {
    const n = cleanNome(nome);
    if (n.length < 2) return { error: 'Informe o nome.' };
    u.nome = n;
  }
  if (senha !== undefined) {
    const errSenha = validarSenha(senha);
    if (errSenha) return { error: errSenha };
    u.senhaHash = await hashPassword(senha);
    mudouAcesso = true;
  }
  if (ativo !== undefined) {
    if (u.ativo && !ativo) mudouAcesso = true;
    u.ativo = !!ativo;
  }
  u.atualizadoEm = new Date().toISOString();
  await saveUser(u);
  return { user: u, mudouAcesso };
}
