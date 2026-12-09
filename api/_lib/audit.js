/* Log de auditoria: quem fez o quê, em qual registro e com qual resultado.
   Nunca registrar senhas, tokens, cookies ou dados pessoais desnecessários. */
import { kvLpush, kvLrange } from './store.js';

const KEY = 'capsbr:audit';
const MAX = 20000;

export const ADMIN = { tipo: 'admin', id: 'admin', nome: 'Admin' };
export const ANONIMO = { tipo: 'anonimo', id: '', nome: '' };
export const atorDe = u => ({ tipo: u.papel, id: u.id, nome: u.nome });

/** grava uma entrada; falha no log não derruba a ação (só vai para o console) */
export async function audit({ ator, acao, alvo = '', resultado = 'ok', detalhe = '' }) {
  const entry = { ts: new Date().toISOString(), ator: ator || ANONIMO, acao, alvo: String(alvo || ''), resultado };
  if (detalhe) entry.detalhe = String(detalhe).slice(0, 200);
  try { await kvLpush(KEY, JSON.stringify(entry), MAX); }
  catch (err) { console.error('[auditoria]', acao, err.message); }
}

/** página do log (mais recente primeiro). Filtro simples por texto em ação/ator/registro. */
export async function listAudit({ offset = 0, limit = 100, q = '' } = {}) {
  const JANELA = 1000;
  const raw = await kvLrange(KEY, offset, offset + JANELA - 1);
  const termo = String(q || '').trim().toLowerCase();
  const itens = [];
  let lidos = 0;
  for (const s of raw) {
    lidos++;
    let e; try { e = JSON.parse(s); } catch { continue; }
    if (termo && ![e.acao, e.alvo, e.ator && e.ator.nome, e.ator && e.ator.id, e.resultado].some(v => String(v || '').toLowerCase().includes(termo))) continue;
    itens.push(e);
    if (itens.length >= limit) break;
  }
  const fim = raw.length < JANELA && lidos >= raw.length;
  return { itens, proximo: fim ? null : offset + lidos };
}
