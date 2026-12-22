/* =========================================================
   CapsBR · objetivos das fórmulas
   Usado no servidor (api/) e no navegador (Admin e área do vendedor).
   Sem dependências.

   - OBJETIVOS: vitrine por objetivo (site, catálogo, vendedor). "termos" são
     as palavras que o cliente costuma usar; servem só para a busca encontrar
     a fórmula. Nenhuma página promete tratar doença: o texto do produto
     continua o aprovado.
   - PADRAO: classificação inicial de cada fórmula. Vale enquanto o produto
     não tiver o campo "objetivos" salvo pelo Admin; depois de salvo (mesmo
     vazio), vale o que foi salvo.
   ========================================================= */

export const OBJETIVOS = [
  { id: 'emagrecimento', nome: 'Emagrecimento e Definição', curto: 'Emagrecimento',
    termos: ['emagrecer', 'emagrecimento', 'perder peso', 'perda de peso', 'gordura', 'termogenico', 'saciedade', 'barriga', 'dieta', 'secar', 'definicao', 'compulsao por doce', 'metabolismo'] },
  { id: 'energia', nome: 'Energia e Disposição', curto: 'Energia',
    termos: ['energia', 'disposicao', 'cansaco', 'fadiga', 'animo', 'vitalidade', 'desanimo'] },
  { id: 'performance', nome: 'Performance e Treino', curto: 'Performance',
    termos: ['treino', 'academia', 'musculacao', 'forca', 'massa muscular', 'hipertrofia', 'resistencia', 'recuperacao', 'pre treino', 'pre-treino', 'atleta', 'corrida', 'esporte', 'caimbra', 'hidratacao'] },
  { id: 'libido', nome: 'Libido e Saúde Sexual', curto: 'Libido',
    termos: ['libido', 'desejo', 'apetite sexual', 'sexual', 'vigor', 'potencia', 'disposicao sexual'] },
  { id: 'feminino', nome: 'Feminino (TPM e Menopausa)', curto: 'Feminino',
    termos: ['mulher', 'feminino', 'feminina', 'menopausa', 'climaterio', 'tpm', 'colica', 'ciclo menstrual', 'calorao', 'calores', 'hormonal', 'ovario policistico', 'sop'] },
  { id: 'masculino', nome: 'Saúde Masculina', curto: 'Masculino',
    termos: ['homem', 'masculino', 'masculina', 'prostata', 'testosterona'] },
  { id: 'sono', nome: 'Sono e Relaxamento', curto: 'Sono',
    termos: ['sono', 'dormir', 'insonia', 'relaxar', 'relaxamento', 'calma', 'ansiedade', 'estresse', 'stress', 'nervosismo', 'humor'] },
  { id: 'foco', nome: 'Foco e Memória', curto: 'Foco',
    termos: ['foco', 'memoria', 'concentracao', 'estudo', 'estudar', 'cognicao', 'raciocinio', 'cerebro', 'mente'] },
  { id: 'beleza', nome: 'Pele, Cabelo e Unhas', curto: 'Beleza',
    termos: ['pele', 'cabelo', 'unha', 'unhas', 'queda de cabelo', 'rugas', 'beleza', 'flacidez', 'colageno', 'skin', 'hair', 'nails', 'estetica'] },
  { id: 'articulacoes', nome: 'Articulações e Ossos', curto: 'Articulações',
    termos: ['articulacao', 'articulacoes', 'joelho', 'juntas', 'dor nas juntas', 'ossos', 'osteoporose', 'cartilagem', 'coluna', 'artrose', 'tendao', 'mobilidade'] },
  { id: 'imunidade', nome: 'Imunidade', curto: 'Imunidade',
    termos: ['imunidade', 'imunologico', 'resfriado', 'gripe', 'defesa', 'defesas', 'vitamina d', 'vitamina c', 'multivitaminico'] },
  { id: 'antioxidante', nome: 'Antioxidantes e Longevidade', curto: 'Longevidade',
    termos: ['antioxidante', 'longevidade', 'envelhecimento', 'anti idade', 'antienvelhecimento', 'coracao', 'cardiovascular', 'figado', 'detox', 'visao', 'olhos'] },
];

export const OBJ_IDS = OBJETIVOS.map(o => o.id);
const VALIDOS = new Set(OBJ_IDS);

/* classificação inicial (revisável no Admin, produto por produto) */
export const PADRAO = {
  // ativos
  'C-022': ['libido', 'masculino'],
  'C-012': ['libido', 'energia'],
  'C-041': ['emagrecimento', 'energia'],
  'C-011': ['emagrecimento'],
  'C-021': ['foco', 'energia'],
  'C-002': ['sono', 'performance'],
  'C-004': ['emagrecimento', 'antioxidante'],
  'C-006': ['energia', 'antioxidante'],
  'C-035': ['energia', 'antioxidante'],
  'C-007': ['sono', 'antioxidante'],
  'C-008': ['articulacoes'],
  'S-002': ['performance'],
  'S-006': ['performance'],
  'S-003': ['performance'],
  'S-004': ['performance', 'energia'],
  'G-002': ['performance'],
  'G-003': ['performance'],
  'G-004': ['performance'],
  'C-026': ['articulacoes', 'feminino'],
  'C-027': ['articulacoes', 'feminino'],
  'C-028': ['articulacoes'],
  'C-009': ['articulacoes', 'feminino'],
  'L-001': ['libido', 'energia'],
  'G-005': ['beleza'],
  'C-001': ['beleza'],
  'C-014': ['energia', 'performance'],
  'C-015': ['sono', 'performance'],
  'C-016': ['foco', 'sono'],
  'L-002': ['sono'],
  'G-007': ['sono'],
  'C-017': ['performance', 'emagrecimento', 'energia'],
  'L-003': ['beleza', 'antioxidante'],
  'L-004': ['antioxidante', 'beleza'],
  'L-005': ['feminino', 'beleza'],
  'L-006': ['masculino'],
  'G-009': ['performance'],
  'C-018': ['emagrecimento'],
  'L-007': ['energia', 'foco'],
  'L-009': ['imunidade', 'articulacoes'],
  'C-019': ['feminino', 'imunidade', 'energia'],
  'C-020': ['sono'],
  'S-023': ['sono'],
  'S-005': ['performance'],
  'C-023': ['articulacoes', 'antioxidante'],
  'C-024': ['antioxidante', 'imunidade'],
  'C-025': ['beleza'],
  'C-029': ['sono', 'foco'],
  'C-030': ['sono', 'foco'],
  'C-031': ['energia', 'performance'],
  'C-032': ['imunidade', 'articulacoes'],
  'C-033': ['energia', 'foco'],
  'C-034': ['energia', 'foco'],
  'S-014': ['beleza'],
  'S-016': ['performance'],
  'S-018': ['performance', 'energia'],
  // inativos hoje (já classificados para quando voltarem)
  'C-003': ['sono', 'performance'],
  'C-010': ['articulacoes'],
  'C-036': ['beleza'],
  'C-037': ['beleza'],
  'C-038': ['energia', 'emagrecimento'],
  'S-007': ['energia', 'performance'],
  'C-039': ['articulacoes'],
  'S-008': ['performance'],
  'S-009': ['beleza'],
  'S-010': ['performance', 'beleza'],
  'S-011': ['performance', 'beleza'],
  'S-012': ['performance', 'beleza'],
  'S-013': ['beleza'],
  'C-040': ['foco'],
  'S-015': ['performance', 'imunidade'],
  'C-042': ['emagrecimento', 'energia'],
  'C-043': ['emagrecimento'],
  'C-044': ['emagrecimento', 'energia'],
  'C-045': ['energia', 'performance'],
  'C-046': ['emagrecimento'],
  'C-047': ['emagrecimento', 'energia'],
  'C-048': ['energia', 'foco'],
  'S-017': ['performance', 'energia'],
  'G-010': ['performance'],
  'S-019': ['performance'],
  'C-049': ['imunidade'],
  'C-050': ['imunidade'],
  'C-051': ['imunidade'],
  'C-052': ['antioxidante', 'beleza'],
  'C-053': ['antioxidante'],
  'S-020': ['antioxidante', 'imunidade'],
  'C-054': ['imunidade', 'antioxidante'],
  'C-055': ['antioxidante', 'imunidade'],
  'C-056': ['articulacoes', 'feminino'],
  'C-057': ['articulacoes'],
  'C-058': ['articulacoes', 'feminino'],
  'C-059': ['articulacoes'],
  'C-060': ['articulacoes'],
  'C-061': ['articulacoes'],
  'C-062': ['articulacoes', 'feminino'],
  'C-063': ['articulacoes'],
  'C-064': ['imunidade', 'energia'],
  'C-065': ['libido', 'masculino'],
  'S-021': ['libido', 'energia', 'feminino'],
  'C-066': ['sono', 'feminino'],
  'C-067': ['sono'],
  'S-022': ['sono'],
  'C-068': ['sono'],
  'C-069': ['sono'],
  'C-070': ['sono'],
  'C-071': ['antioxidante'],
  'S-024': ['performance'],
};

/** lista limpa: só ids conhecidos, sem repetir, até 4. A ordem importa: o primeiro é o objetivo principal
    (a fórmula aparece antes nos cartões desse objetivo). */
export function limparObjetivos(lista) {
  return [...new Set((Array.isArray(lista) ? lista : []).map(String).filter(id => VALIDOS.has(id)))].slice(0, 4);
}

/** objetivos de um produto: o salvo no Admin ou, se nunca salvo, o padrão */
export function objetivosDe(p) {
  if (!p) return [];
  if (Array.isArray(p.objetivos)) return limparObjetivos(p.objetivos);
  return limparObjetivos(PADRAO[p.id] || []);
}

const semAcento = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** objetivos cujo nome ou palavra-chave combina com o texto buscado ("menopausa" → feminino) */
export function objetivosDaBusca(texto) {
  const q = semAcento(texto);
  if (q.length < 3) return [];
  return OBJETIVOS.filter(o => [o.nome, o.curto, ...o.termos].map(semAcento)
    .some(w => w.startsWith(q) || w.split(/\s+/).some(x => x.startsWith(q)) || (q.length >= 4 && q.includes(w))))
    .map(o => o.id);
}

/** versão pública (sem nada interno) para as páginas */
export const objetivosPublicos = () => OBJETIVOS.map(({ id, nome, curto, termos }) => ({ id, nome, curto, termos }));
