/* GET /api/proposta?id=xx[&a=1][&interno=1] → { cliente, mostrarPrecos, produtos, atualizadoEm }
   a=1 conta a abertura pelo cliente (só data e contagem); interno=1 não conta.
   Público (sem login): o link da proposta é a própria proteção, como o do
   catálogo. Os produtos aqui já vêm "congelados" (ver api/admin/propostas.js),
   então esta rota não toca no catálogo publicado nem no banco de propostas
   além de uma leitura. */
import { getProposta, storeKind } from './_lib/store.js';
import { registrarAbertura } from './_lib/atividade.js';
import { linkLiberado } from './_lib/propvendedor.js';
import { objetivosDe, objetivosPublicos } from '../admin/objetivos.js';

const cache = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cache } });

export async function GET(req) {
  const sp = new URL(req.url).searchParams;
  const id = (sp.get('id') || '').trim();
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(id)) return json({ error: 'not_found' }, 404);
  try {
    const doc = await getProposta(id);
    if (!doc) return json({ error: 'not_found' }, 404);
    // proposta de vendedor com desconto aguardando aprovação do Admin: link ainda fechado
    if (!linkLiberado(doc)) return json({ error: 'not_found' }, 404);
    // a página manda a=1 só no primeiro carregamento; interno=1 quando quem abre é da CapsBR
    if (sp.get('a') === '1' && sp.get('interno') !== '1' && storeKind() !== 'none') {
      try { await registrarAbertura({ tipo: 'proposta', ref: doc.id, vendedorId: doc.vendedorId || null }); } catch (err) { console.error('[proposta] abertura', err.message); }
    }
    const produtos = (doc.produtos || []).map(p => ({ ...p, objetivos: objetivosDe(p) }));
    return json({ cliente: doc.cliente, mostrarPrecos: doc.mostrarPrecos, produtos, objetivos: objetivosPublicos(), atualizadoEm: doc.atualizadoEm });
  } catch (err) {
    console.error('[proposta]', err);
    return json({ error: 'server_error' }, 500);
  }
}
