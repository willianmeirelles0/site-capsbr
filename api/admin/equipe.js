/* Equipe e auditoria (somente admin).
   GET  /api/admin/equipe?r=usuarios                      → { usuarios }
   POST /api/admin/equipe?r=usuarios  { nome, email, senha } → cria vendedor
   PUT  /api/admin/equipe?r=usuarios&id=xx { nome?, ativo?, senha? } → altera; desativar ou trocar a senha encerra as sessões dele
   GET  /api/admin/equipe?r=auditoria&offset=0&q=texto   → { itens, proximo }

   Usuários não são apagados: desativar mantém o histórico (vendas, comissões, log). */
import { guarded, json } from '../_lib/auth.js';
import { listUsers, createUser, updateUser, publicUser } from '../_lib/users.js';
import { revokeAll } from '../_lib/vsession.js';
import { audit, listAudit, ADMIN } from '../_lib/audit.js';

const rota = req => new URL(req.url).searchParams;
const naoEncontrada = () => json({ error: 'Rota não encontrada.' }, 404);
async function lerJson(req) { try { return await req.json(); } catch { return null; } }

export const GET = guarded(async req => {
  const p = rota(req);
  if (p.get('r') === 'usuarios') return json({ usuarios: (await listUsers()).map(publicUser) });
  if (p.get('r') === 'auditoria') {
    const offset = Math.max(0, parseInt(p.get('offset') || '0', 10) || 0);
    return json(await listAudit({ offset, limit: 100, q: (p.get('q') || '').slice(0, 60) }));
  }
  return naoEncontrada();
});

export const POST = guarded(async req => {
  if (rota(req).get('r') !== 'usuarios') return naoEncontrada();
  const body = await lerJson(req);
  if (!body) return json({ error: 'JSON inválido.' }, 400);
  const r = await createUser(body);
  if (r.error) {
    await audit({ ator: ADMIN, acao: 'usuario.criar', resultado: 'erro', detalhe: r.error });
    return json({ error: r.error }, 422);
  }
  await audit({ ator: ADMIN, acao: 'usuario.criar', alvo: r.user.id });
  return json({ usuario: publicUser(r.user) }, 201);
}, { mutating: true });

export const PUT = guarded(async req => {
  const p = rota(req);
  if (p.get('r') !== 'usuarios') return naoEncontrada();
  const id = p.get('id');
  if (!id) return json({ error: 'Falta o id do usuário.' }, 400);
  const body = await lerJson(req);
  if (!body) return json({ error: 'JSON inválido.' }, 400);
  const patch = {};
  if (typeof body.nome === 'string') patch.nome = body.nome;
  if (typeof body.ativo === 'boolean') patch.ativo = body.ativo;
  if (typeof body.senha === 'string') patch.senha = body.senha;
  const r = await updateUser(id, patch);
  if (r.error) return json({ error: r.error }, r.status || 422);
  if (r.mudouAcesso) await revokeAll(id);
  const acoes = [];
  if ('ativo' in patch) acoes.push(patch.ativo ? 'usuario.reativar' : 'usuario.desativar');
  if ('senha' in patch) acoes.push('usuario.redefinir_senha');
  if ('nome' in patch) acoes.push('usuario.editar');
  for (const acao of acoes) await audit({ ator: ADMIN, acao, alvo: id });
  return json({ usuario: publicUser(r.user) });
}, { mutating: true });
