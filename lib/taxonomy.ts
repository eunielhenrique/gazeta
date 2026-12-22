import taxonomiaJson from './taxonomia.json';

/**
 * Fonte da verdade das editorias e regiões — carregada de `taxonomia.json`
 * (o mesmo arquivo que alimenta o classificador). Cor, escopo, keywords e
 * limiares vivem aqui; o front e o backend leem daqui, nunca hardcodam.
 */

export type Editoria = {
  slug: string;
  nome: string;
  cor: string;
  cor_token: string;
  texto_sobre_cor: string;
  escopo: string;
  keywords: string[];
  regex: string[];
  peso: number;
};

export type Regiao = { slug: string; nome: string };

export type Taxonomia = {
  versao: string;
  atualizado_em: string;
  descricao: string;
  regioes: Regiao[];
  regiao_padrao: string;
  editorias: Editoria[];
  fallback: { editoria: string; descricao: string };
  limiares: {
    auto_publicar: number;
    revisao_manual: number;
    descartar_abaixo_de: number;
    observacao: string;
  };
};

export const taxonomia = taxonomiaJson as Taxonomia;

export const EDITORIAS = taxonomia.editorias;
export const REGIOES = taxonomia.regioes;
export const LIMIARES = taxonomia.limiares;
export const TAXONOMIA_VERSAO = taxonomia.versao;

const bySlug = new Map(EDITORIAS.map((e) => [e.slug, e]));
const byNome = new Map(EDITORIAS.map((e) => [e.nome, e]));
const regiaoBySlug = new Map(REGIOES.map((r) => [r.slug, r]));
const regiaoByNome = new Map(REGIOES.map((r) => [r.nome, r]));

export function editoriaBySlug(slug: string): Editoria | undefined {
  return bySlug.get(slug);
}
export function editoriaByNome(nome: string): Editoria | undefined {
  return byNome.get(nome);
}
export function regiaoNome(slug: string): string {
  return regiaoBySlug.get(slug)?.nome ?? slug;
}
export function regiaoSlug(nome: string): string {
  return regiaoByNome.get(nome)?.slug ?? taxonomia.regiao_padrao;
}

/** Ordem de exibição das editorias na navegação/footer. */
export const EDITORIA_SLUGS = EDITORIAS.map((e) => e.slug);
export const NAV = [{ slug: 'tudo', nome: 'Últimas' }, ...EDITORIAS.map((e) => ({ slug: e.slug, nome: e.nome }))];

/**
 * Editorias e cidades editáveis pelo painel (config 'taxonomia' no banco).
 * As listas acima são atualizadas NO LUGAR (mesmo array), então quem já
 * importou EDITORIAS/REGIOES/NAV enxerga a versão nova. Cache de 60 s.
 */
export type EditoriaPainel = { slug: string; nome: string; cor: string; texto_sobre_cor: string; ativo?: boolean };
export type TaxonomiaPainel = { editorias?: EditoriaPainel[]; regioes?: (Regiao & { ativo?: boolean })[] };

const BASE_EDITORIAS = taxonomia.editorias.map((e) => ({ ...e }));
const BASE_REGIOES = taxonomia.regioes.map((r) => ({ ...r }));
/** Todas, inclusive as escondidas (para nomes de matérias antigas). */
export const TODAS_EDITORIAS: Editoria[] = [...BASE_EDITORIAS];
export const TODAS_REGIOES: Regiao[] = [...BASE_REGIOES];
let carregadoEm = 0;

export function aplicarTaxonomia(t: TaxonomiaPainel) {
  const eds: Editoria[] = [];
  const todasEds: Editoria[] = [];
  const lista = t.editorias?.length ? t.editorias : BASE_EDITORIAS.map((e) => ({ ...e, ativo: true }));
  for (const x of lista) {
    const base = BASE_EDITORIAS.find((b) => b.slug === x.slug);
    const ed: Editoria = {
      ...(base ?? { cor_token: '', escopo: '', keywords: [], regex: [], peso: 1 }),
      slug: x.slug, nome: x.nome, cor: x.cor || base?.cor || '#0f172a', texto_sobre_cor: x.texto_sobre_cor || base?.texto_sobre_cor || '#ffffff',
    } as Editoria;
    todasEds.push(ed);
    if (x.ativo !== false) eds.push(ed);
  }
  // matéria antiga numa editoria apagada continua com nome
  for (const b of BASE_EDITORIAS) if (!todasEds.some((e) => e.slug === b.slug)) todasEds.push(b);
  const regs = (t.regioes?.length ? t.regioes : BASE_REGIOES.map((r) => ({ ...r, ativo: true })));
  const todasRegs: Regiao[] = regs.map((r) => ({ slug: r.slug, nome: r.nome }));
  for (const b of BASE_REGIOES) if (!todasRegs.some((r) => r.slug === b.slug)) todasRegs.push(b);

  EDITORIAS.splice(0, EDITORIAS.length, ...eds);
  TODAS_EDITORIAS.splice(0, TODAS_EDITORIAS.length, ...todasEds);
  REGIOES.splice(0, REGIOES.length, ...regs.filter((r) => r.ativo !== false).map((r) => ({ slug: r.slug, nome: r.nome })));
  TODAS_REGIOES.splice(0, TODAS_REGIOES.length, ...todasRegs);
  bySlug.clear(); byNome.clear(); regiaoBySlug.clear(); regiaoByNome.clear();
  for (const e of TODAS_EDITORIAS) { bySlug.set(e.slug, e); byNome.set(e.nome, e); }
  for (const r of TODAS_REGIOES) { regiaoBySlug.set(r.slug, r); regiaoByNome.set(r.nome, r); }
  EDITORIA_SLUGS.splice(0, EDITORIA_SLUGS.length, ...EDITORIAS.map((e) => e.slug));
  NAV.splice(1, NAV.length - 1, ...EDITORIAS.map((e) => ({ slug: e.slug, nome: e.nome })));
}

/** Lê a taxonomia do banco (no máximo a cada 60 s; force para já). */
export async function carregarTaxonomia(force = false) {
  if (!force && Date.now() - carregadoEm < 60_000) return;
  carregadoEm = Date.now();
  try {
    const { prisma } = await import('./db');
    const c = await prisma.config.findUnique({ where: { chave: 'taxonomia' } });
    aplicarTaxonomia((c?.valor as TaxonomiaPainel) ?? {});
  } catch (e) {
    console.error('[taxonomia]', e);
  }
}
