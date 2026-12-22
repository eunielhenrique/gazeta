import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from './db';

/**
 * Publicidade e plantão — gravados pelo painel /admin, lidos pelo site.
 * Valem para os dois domínios (gazetadealphaville.com.br e aaah.com.br):
 * mesmo app, mesmo banco.
 */

export async function configObter<T>(chave: string, padrao: T): Promise<T> {
  const c = await prisma.config.findUnique({ where: { chave } });
  return c ? (c.valor as T) : padrao;
}

export async function configGravar(chave: string, valor: unknown) {
  const v = valor as Prisma.InputJsonValue;
  await prisma.config.upsert({ where: { chave }, create: { chave, valor: v }, update: { valor: v } });
}

// ── Plantão ──
export const PLANTAO_MAX = 5;
export type Plantao = { titulo: string; ativo: boolean; atualizado_em: string };

export async function plantoesObter(): Promise<Plantao[]> {
  const v = await configObter<Plantao[]>('plantao', []);
  return Array.isArray(v) ? v : [];
}

export async function plantoesGravar(itens: { titulo?: unknown; ativo?: unknown }[]): Promise<Plantao[]> {
  const antes = await plantoesObter();
  const agora = new Date().toISOString();
  const novos = (Array.isArray(itens) ? itens : [])
    .map((x) => ({ titulo: String(x.titulo ?? '').replace(/\s+/g, ' ').trim().slice(0, 160), ativo: !!x.ativo }))
    .filter((x) => x.titulo)
    .slice(0, PLANTAO_MAX)
    .map((x) => {
      const igual = antes.find((a) => a.titulo === x.titulo && a.ativo === x.ativo);
      return { ...x, atualizado_em: igual ? igual.atualizado_em : agora };
    });
  await configGravar('plantao', novos);
  return novos;
}

// ── Banners e pop-ups ──
export type BannerConfig = { tempo: number; tamanho: 'pequeno' | 'grande' };
export const BANNER_PADRAO: BannerConfig = { tempo: 8, tamanho: 'grande' };

export async function bannerConfig(): Promise<BannerConfig> {
  const c = await configObter<Partial<BannerConfig>>('banners', {});
  return {
    tempo: Math.min(30, Math.max(2, Number(c.tempo) || BANNER_PADRAO.tempo)),
    tamanho: c.tamanho === 'pequeno' ? 'pequeno' : 'grande',
  };
}

function noAr(agora: Date): Prisma.AnuncioWhereInput {
  return {
    ativo: true,
    AND: [{ OR: [{ inicio: null }, { inicio: { lte: agora } }] }, { OR: [{ fim: null }, { fim: { gt: agora } }] }],
  };
}

export type BannerSite = { id: number; imagem: string; link: string; novaAba: boolean; nome: string; largura: number; altura: number };
export type PopupSite = BannerSite & { chave: string; atraso: number; frequencia: string; onde: string };
export type PublicidadeSite = {
  banner: { tempo: number; tamanho: 'pequeno' | 'grande'; itens: BannerSite[] };
  popup: PopupSite | null;
  plantao: { titulo: string }[];
};

const VAZIO: PublicidadeSite = { banner: { ...BANNER_PADRAO, tempo: BANNER_PADRAO.tempo * 1000, itens: [] }, popup: null, plantao: [] };

/** O que o site mostra agora. Nunca derruba a página: se o banco falhar, volta vazio. */
export async function publicidadeSite(): Promise<PublicidadeSite> {
  try {
    const agora = new Date();
    const [cfg, banners, popup, plantoes] = await Promise.all([
      bannerConfig(),
      prisma.anuncio.findMany({ where: { tipo: 'banner', ...noAr(agora) }, orderBy: [{ ordem: 'asc' }, { id: 'asc' }] }),
      prisma.anuncio.findFirst({ where: { tipo: 'popup', ...noAr(agora) }, orderBy: [{ atualizadoEm: 'desc' }, { id: 'desc' }] }),
      plantoesObter(),
    ]);
    const b = (a: (typeof banners)[number]): BannerSite => ({
      id: a.id, imagem: a.imagem, link: a.link, novaAba: a.novaAba, nome: a.nome, largura: a.largura, altura: a.altura,
    });
    return {
      banner: { tempo: cfg.tempo * 1000, tamanho: cfg.tamanho, itens: banners.map(b) },
      popup: popup
        ? {
            ...b(popup),
            atraso: popup.atraso,
            frequencia: popup.frequencia,
            onde: popup.onde,
            // muda quando o pop-up é editado: quem já fechou vê de novo a versão nova
            chave: 'gz:popup-' + popup.id + '-' + createHash('md5').update(popup.imagem + popup.link + popup.frequencia).digest('hex').slice(0, 8),
          }
        : null,
      plantao: plantoes.filter((p) => p.ativo).map((p) => ({ titulo: p.titulo })),
    };
  } catch {
    return VAZIO;
  }
}
