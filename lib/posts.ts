import { prisma } from './db';
import { toPostDTO } from './serialize';
import type { PostDTO, HomeResponse, HeroSlide } from './types';
import type { Prisma } from '@prisma/client';
import { carregarTaxonomia } from './taxonomy';
import { configObter } from './publicidade';

/** No ar = publicada e com data já chegada (matéria agendada pelo painel só aparece na hora marcada). */
const noAr = () => ({ status: 'published' as const, publishedAt: { lte: new Date() } });

/** Quantas matérias recentes alimentam o carrossel de destaque (5 slides de 3). */
const SLIDE_POOL_SIZE = 15;

/**
 * Home: até 5 slides (1 destaque + 2 secundários cada), montados com as
 * últimas 15 matérias publicadas — o carrossel troca de slide sozinho no
 * front (ver components/Hero.tsx). O destaque marcado como featured, se
 * houver, sempre abre o primeiro slide.
 */
export async function getHome(): Promise<HomeResponse> {
  await carregarTaxonomia();
  const [published, capa] = await Promise.all([
    prisma.post.findMany({ where: noAr(), orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }] }),
    configObter<{ fixas?: string[] }>('capa', {}),
  ]);
  if (published.length === 0) return { slides: [], latest: [] };

  // capa montada no painel: as fixadas abrem, na ordem escolhida; o resto segue por data
  const fixas = (capa.fixas ?? []).map((id) => published.find((p) => p.id === id)).filter((p): p is (typeof published)[number] => !!p);
  const featuredIdx = fixas.length ? -1 : published.findIndex((p) => p.featured);
  const ordered = fixas.length
    ? [...fixas, ...published.filter((p) => !fixas.includes(p))]
    : featuredIdx > 0 ? [published[featuredIdx], ...published.filter((_, i) => i !== featuredIdx)] : published;

  const pool = ordered.slice(0, SLIDE_POOL_SIZE).map(toPostDTO);
  const slides: HeroSlide[] = [];
  for (let i = 0; i < pool.length; i += 3) {
    slides.push({ hero: pool[i], secondary: pool.slice(i + 1, i + 3) });
  }

  return {
    slides,
    latest: ordered.slice(SLIDE_POOL_SIZE).map(toPostDTO),
  };
}

export type ListParams = {
  editoria?: string;
  regiao?: string;
  q?: string;
  page?: number;
  limit?: number;
};

export async function listPosts(params: ListParams): Promise<{
  items: PostDTO[];
  page: number;
  total: number;
  has_more: boolean;
}> {
  await carregarTaxonomia();
  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(48, Math.max(1, params.limit ?? 12));

  const where: Prisma.PostWhereInput = { ...noAr() };
  if (params.editoria && params.editoria !== 'tudo') where.editoriaSlug = params.editoria;
  if (params.regiao) where.regiaoSlug = params.regiao;
  if (params.q) {
    // MySQL: a collation padrão já ignora maiúsculas/minúsculas
    where.OR = [
      { title: { contains: params.q } },
      { excerpt: { contains: params.q } },
      { body: { contains: params.q } },
    ];
  }

  const [rows, total] = await Promise.all([
    prisma.post.findMany({
      where,
      orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.post.count({ where }),
  ]);

  return { items: rows.map(toPostDTO), page, total, has_more: page * limit < total };
}

export async function getPostBySlug(
  slug: string,
): Promise<{ post: PostDTO; related: PostDTO[] } | null> {
  await carregarTaxonomia();
  const post = await prisma.post.findFirst({ where: { slug, ...noAr() } });
  if (!post) return null;
  const related = await prisma.post.findMany({
    where: { editoriaSlug: post.editoriaSlug, ...noAr(), NOT: { id: post.id } },
    orderBy: [{ publishedAt: 'desc' }],
    take: 3,
  });
  return { post: toPostDTO(post), related: related.map(toPostDTO) };
}

/** Contagem de posts publicados por editoria (para os cards de editoria). */
export async function countsByEditoria(): Promise<Record<string, number>> {
  const grouped = await prisma.post.groupBy({
    by: ['editoriaSlug'],
    where: noAr(),
    _count: { _all: true },
  });
  return Object.fromEntries(grouped.map((g) => [g.editoriaSlug, g._count._all]));
}

/** O que a matéria tem além do DTO: SEO, colunista e crédito da foto. */
export async function getExtrasNoticia(slug: string) {
  const p = await prisma.post.findFirst({ where: { slug, ...noAr() }, select: { seoTitulo: true, seoDescricao: true, colunistaId: true, coverImageUrl: true } });
  if (!p) return null;
  const mid = p.coverImageUrl?.match(/\/api\/media\/([\w-]+)/)?.[1];
  const [colunista, foto] = await Promise.all([
    p.colunistaId ? prisma.colunista.findUnique({ where: { id: p.colunistaId } }) : null,
    mid ? prisma.mediaAsset.findUnique({ where: { id: mid }, select: { credito: true, legenda: true } }) : null,
  ]);
  return {
    seoTitulo: p.seoTitulo, seoDescricao: p.seoDescricao,
    colunista: colunista ? { slug: colunista.slug, nome: colunista.nome, foto: colunista.foto, bio: colunista.bio } : null,
    credito: foto?.credito ?? null, legenda: foto?.legenda ?? null,
  };
}

export async function getColunista(slug: string) {
  const c = await prisma.colunista.findUnique({ where: { slug } });
  if (!c || !c.ativo) return null;
  const posts = await prisma.post.findMany({ where: { colunistaId: c.id, ...noAr() }, orderBy: { publishedAt: 'desc' }, take: 30 });
  return { colunista: c, posts: posts.map(toPostDTO) };
}

export async function paginaPublicada(slug: string) {
  const p = await prisma.pagina.findUnique({ where: { slug } }).catch(() => null);
  return p && p.publicada && p.corpo.trim() ? p : null;
}

/** Links do rodapé: páginas publicadas e se há colunistas. */
export async function rodapeInfo() {
  try {
    const [ps, cols] = await Promise.all([
      prisma.pagina.findMany({ where: { publicada: true }, select: { slug: true } }),
      prisma.colunista.count({ where: { ativo: true } }),
    ]);
    return { paginas: ps.map((x) => x.slug), colunistas: cols > 0 };
  } catch {
    return { paginas: [] as string[], colunistas: false };
  }
}
