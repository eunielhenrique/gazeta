import sharp from 'sharp';
import type { Post, PostStatus } from '@prisma/client';
import { prisma } from '../db';
import { EDITORIAS, REGIOES, editoriaBySlug, regiaoNome } from '../taxonomy';
import { excerptFrom, readTimeMin, slugify } from '../format';
import { sanitizeStoredPost } from '../serialize';
import { resolveCoverUrl } from '../cover';
import {
  PLANTAO_MAX, bannerConfig, configGravar, configObter, plantoesGravar, plantoesObter,
} from '../publicidade';
import { ErroPainel, type Eu } from './auth';
import { gaNumeros } from './ga';
import { definirLugarNaCapa, lugarNaCapa, registrar } from './extra';

/** Ações do painel /admin — espelho do api.php do JCA, sobre o banco da Gazeta. */

type Dados = Record<string, unknown>;
const txt = (v: unknown, max = 100000) => String(v ?? '').trim().slice(0, max);
const SITE = 'https://gazetadealphaville.com.br';

// ── Matérias ──
const STATUS_PAINEL: Record<PostStatus, string> = { published: 'publicado', draft: 'rascunho', review: 'revisao', archived: 'arquivada' };
const STATUS_BANCO: Record<string, PostStatus> = { publicado: 'published', rascunho: 'draft', revisao: 'review', arquivada: 'archived' };

// foto do próprio site vira caminho relativo: abre igual na Gazeta e no aaah! (e a arte consegue usar)
const local = (u: string) => u.replace(/^https?:\/\/(www\.)?(gazetadealphaville\.com\.br|aaah\.com\.br)(?=\/)/i, '');

function postPainel(p: Post, completo: boolean) {
  const limpo = sanitizeStoredPost(p);
  return {
    id: p.id,
    slug: p.slug,
    titulo: limpo.title,
    linha_fina: limpo.excerpt,
    ...(completo ? { corpo: limpo.body } : {}),
    editoria: p.editoriaSlug,
    editoria_nome: editoriaBySlug(p.editoriaSlug)?.nome ?? p.editoriaSlug,
    cidade: p.regiaoSlug,
    cidade_nome: regiaoNome(p.regiaoSlug),
    autor: p.author,
    fonte: p.source,
    imagem: local(p.coverImageUrl ?? ''),
    capa: local(resolveCoverUrl(p.coverImageUrl, p.editoriaSlug)),
    destaque: p.featured ? 'principal' : 'normal',
    status: STATUS_PAINEL[p.status],
    publicado_em: (p.publishedAt ?? p.createdAt).toISOString(),
    seo_titulo: p.seoTitulo ?? '',
    seo_descricao: p.seoDescricao ?? '',
    colunista: p.colunistaId ?? 0,
    criado_por: p.criadoPorId ?? 0,
    release: !!p.emailId,
  };
}

export async function listar(busca: string, status: string) {
  const where: Record<string, unknown> = {};
  if (status && STATUS_BANCO[status]) where.status = STATUS_BANCO[status];
  if (busca) where.OR = [{ title: { contains: busca } }, { author: { contains: busca } }];
  const posts = await prisma.post.findMany({
    where,
    orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
    take: 200,
  });
  return { posts: posts.map((p) => postPainel(p, false)) };
}

export async function obter(id: string) {
  const p = await prisma.post.findUnique({ where: { id } });
  if (!p) throw new ErroPainel('Matéria não encontrada.', 404);
  const mid = p.coverImageUrl?.match(/\/api\/media\/([\w-]+)/)?.[1];
  const m = mid ? await prisma.mediaAsset.findUnique({ where: { id: mid }, select: { credito: true } }) : null;
  return { post: { ...postPainel(p, true), lugar_capa: await lugarNaCapa(id), credito: m?.credito ?? '' } };
}

/** Repórter: só mexe nas próprias matérias que ainda não estão no ar. */
function podeEditar(eu: Eu, p: Post) {
  if (eu.papel !== 'reporter') return;
  if (p.criadoPorId !== eu.id) throw new ErroPainel('Repórter só edita as próprias matérias.', 403);
  if (p.status === 'published') throw new ErroPainel('Esta matéria já foi publicada. Peça a um editor para alterar.', 403);
}

async function slugUnico(base: string): Promise<string> {
  const raiz = base || 'noticia';
  let slug = raiz;
  for (let i = 2; await prisma.post.findUnique({ where: { slug } }); i++) slug = `${raiz}-${i}`;
  return slug;
}

export async function salvar(d: Dados, eu: Eu) {
  const id = txt(d.id, 40);
  const titulo = txt(d.titulo, 200).replace(/\s+/g, ' ');
  const corpo = txt(d.corpo).replace(/\r\n/g, '\n');
  const editoria = txt(d.editoria, 40);
  const cidade = txt(d.cidade, 40);
  if (!titulo) throw new ErroPainel('Escreva o título.');
  if (!EDITORIAS.some((e) => e.slug === editoria)) throw new ErroPainel('Escolha a editoria.');
  if (!REGIOES.some((r) => r.slug === cidade)) throw new ErroPainel('Escolha a cidade.');
  let status = STATUS_BANCO[txt(d.status, 20)] ?? 'published';
  // repórter não publica: manda para revisão do editor
  if (eu.papel === 'reporter' && status !== 'draft') status = 'review';
  const quando = d.publicado_em ? new Date(String(d.publicado_em)) : new Date();
  if (Number.isNaN(quando.getTime())) throw new ErroPainel('Data e hora inválidas.');
  const imagem = txt(d.imagem, 1000);
  if (imagem && !/^(\/|https:\/\/)/.test(imagem)) throw new ErroPainel('Foto inválida.');
  const linhaFina = txt(d.linha_fina, 400);
  const lugar = eu.papel === 'reporter' ? null : ['normal', 'fixa', 'manchete'].includes(txt(d.lugar_capa, 20)) ? txt(d.lugar_capa, 20) : null;
  const colunista = Number(d.colunista) || null;
  if (colunista && !(await prisma.colunista.findUnique({ where: { id: colunista } }))) throw new ErroPainel('Colunista não encontrado.');

  const dados = {
    title: titulo,
    excerpt: linhaFina || excerptFrom(corpo),
    body: corpo,
    editoriaSlug: editoria,
    regiaoSlug: cidade,
    coverImageUrl: imagem || null,
    author: txt(d.autor, 80) || eu.nome || 'Redação Gazeta',
    source: txt(d.fonte, 120) || 'Redação',
    readTimeMin: readTimeMin(corpo || titulo),
    status,
    publishedAt: quando,
    seoTitulo: txt(d.seo_titulo, 120) || null,
    seoDescricao: txt(d.seo_descricao, 320) || null,
    colunistaId: colunista,
  };

  let antes: Post | null = null;
  if (id) {
    antes = await prisma.post.findUnique({ where: { id } });
    if (!antes) throw new ErroPainel('Matéria não encontrada.', 404);
    podeEditar(eu, antes);
  }
  const post = id
    ? await prisma.post.update({ where: { id }, data: dados })
    : await prisma.post.create({ data: { ...dados, criadoPorId: eu.id, slug: await slugUnico(slugify(titulo)) } });
  if (lugar) await definirLugarNaCapa(post.id, lugar);
  const acao = !antes ? (status === 'published' ? 'publicou' : status === 'review' ? 'enviou para revisão' : 'criou')
    : antes.status !== 'published' && status === 'published' ? 'publicou'
    : antes.status !== 'review' && status === 'review' ? 'enviou para revisão'
    : antes.status === 'published' && status !== 'published' ? 'tirou do ar' : 'editou';
  await registrar(eu, acao, 'materia', post.id, titulo);
  return { post: { ...postPainel(post, true), lugar_capa: await lugarNaCapa(post.id) } };
}

export async function excluir(id: string, eu: Eu) {
  const p = await prisma.post.findUnique({ where: { id } });
  if (!p) throw new ErroPainel('Matéria não encontrada.', 404);
  podeEditar(eu, p);
  await prisma.post.delete({ where: { id } });
  await definirLugarNaCapa(id, 'normal');
  await registrar(eu, 'excluiu', 'materia', id, p.title);
  return { ok: true };
}

// ── Imagens (guardadas no banco, servidas em /api/media/{id}) ──
const TIPOS_FOTO = /^image\/(jpeg|png|webp)$/;
const TIPOS_MIDIA = /^image\/(jpeg|png|gif|webp)$/;

async function lerArquivo(form: FormData, campo: string, tipos: RegExp, maxMb: number): Promise<{ bytes: Buffer; mime: string; nome: string }> {
  const f = form.get(campo);
  if (!f || typeof f === 'string') throw new ErroPainel('Nenhum arquivo recebido.');
  if (!tipos.test(f.type)) throw new ErroPainel('Formato de imagem não aceito.');
  if (f.size > maxMb * 1024 * 1024) throw new ErroPainel(`A imagem passou de ${maxMb} MB.`);
  return { bytes: Buffer.from(await f.arrayBuffer()), mime: f.type, nome: (f.name || 'imagem').slice(0, 200) };
}

export async function foto(form: FormData) {
  const a = await lerArquivo(form, 'foto', TIPOS_FOTO, 15);
  let bytes: Buffer;
  try {
    bytes = await sharp(a.bytes, { failOn: 'none', limitInputPixels: 50e6 })
      .rotate()
      .resize({ width: 1600, withoutEnlargement: true })
      .jpeg({ quality: 84, mozjpeg: true })
      .toBuffer();
  } catch {
    throw new ErroPainel('Não consegui abrir essa foto. Tente outra.');
  }
  const meta = await sharp(bytes).metadata().catch(() => ({ width: undefined, height: undefined }));
  const credito = txt(form.get('credito'), 160) || null;
  const legenda = txt(form.get('legenda'), 300) || null;
  const m = await prisma.mediaAsset.create({ data: { filename: a.nome, mime: 'image/jpeg', bytes: new Uint8Array(bytes), credito, legenda, largura: meta.width ?? null, altura: meta.height ?? null } });
  return { imagem: `/api/media/${m.id}`, id: m.id };
}

export async function midia(form: FormData) {
  const a = await lerArquivo(form, 'imagem', TIPOS_MIDIA, 8);
  let largura = 0, altura = 0, bytes = a.bytes, mime = a.mime;
  try {
    const meta = await sharp(a.bytes, { animated: true, failOn: 'none' }).metadata();
    largura = meta.width ?? 0;
    altura = meta.pageHeight ?? meta.height ?? 0;
    // GIF fica como veio (animado); foto pesada vira WEBP de tela
    if (mime !== 'image/gif' && a.bytes.length > 1.5 * 1024 * 1024) {
      bytes = await sharp(a.bytes, { failOn: 'none' }).rotate().resize({ width: 2400, withoutEnlargement: true }).webp({ quality: 86 }).toBuffer();
      mime = 'image/webp';
      const m2 = await sharp(bytes).metadata();
      largura = m2.width ?? largura;
      altura = m2.height ?? altura;
    }
  } catch {
    throw new ErroPainel('Não consegui abrir essa imagem. Tente outra.');
  }
  const m = await prisma.mediaAsset.create({ data: { filename: a.nome, mime, bytes: new Uint8Array(bytes) } });
  return { imagem: `/api/media/${m.id}`, largura, altura };
}

// ── Plantão ──
export async function plantao(d: Dados | null) {
  const itens = d ? await plantoesGravar((d.itens as { titulo?: unknown; ativo?: unknown }[]) || []) : await plantoesObter();
  return { itens, max: PLANTAO_MAX };
}

// ── Banners e pop-ups ──
const FREQ = ['dia', 'visita', 'sempre', 'uma_vez'];
const ONDE = ['todas', 'inicio', 'materias'];

function anuncioPainel(a: Awaited<ReturnType<typeof prisma.anuncio.findFirstOrThrow>>) {
  return {
    id: a.id, tipo: a.tipo, nome: a.nome, imagem: a.imagem, largura: a.largura, altura: a.altura, link: a.link,
    nova_aba: a.novaAba ? 1 : 0, ativo: a.ativo ? 1 : 0, inicio: a.inicio?.toISOString() ?? '', fim: a.fim?.toISOString() ?? '',
    ordem: a.ordem, atraso: a.atraso, frequencia: a.frequencia, onde: a.onde, atualizado_em: a.atualizadoEm.toISOString(),
  };
}

export async function anuncios(tipo: string) {
  if (tipo !== 'banner' && tipo !== 'popup') throw new ErroPainel('Tipo inválido.');
  const itens = await prisma.anuncio.findMany({
    where: { tipo },
    orderBy: tipo === 'banner' ? [{ ordem: 'asc' }, { id: 'asc' }] : [{ atualizadoEm: 'desc' }, { id: 'desc' }],
  });
  const cfg = await bannerConfig();
  return { itens: itens.map(anuncioPainel), agora: new Date().toISOString(), tempo: cfg.tempo, tamanho: cfg.tamanho };
}

export async function anuncio(id: number) {
  const a = await prisma.anuncio.findUnique({ where: { id } });
  if (!a) throw new ErroPainel('Não encontrado.', 404);
  return { item: anuncioPainel(a) };
}

const dataOuNull = (v: unknown) => {
  if (!v) return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new ErroPainel('Data inválida.');
  return d;
};

export async function anuncioSalvar(d: Dados) {
  const tipo = txt(d.tipo, 10);
  if (tipo !== 'banner' && tipo !== 'popup') throw new ErroPainel('Tipo inválido.');
  const imagem = txt(d.imagem, 512);
  if (!imagem || !/^(\/|https:\/\/)/.test(imagem)) throw new ErroPainel('Envie a imagem.');
  const link = txt(d.link, 500);
  if (link && !/^https?:\/\//i.test(link)) throw new ErroPainel('O link precisa começar com https://');
  const inicio = dataOuNull(d.inicio), fim = dataOuNull(d.fim);
  if (inicio && fim && fim <= inicio) throw new ErroPainel('O fim precisa ser depois do começo.');
  const id = Number(d.id) || 0;
  // dimensões: as que o envio da imagem mediu (guardadas na edição anterior quando a imagem não mudou)
  let largura = 0, altura = 0;
  const antes = id ? await prisma.anuncio.findUnique({ where: { id } }) : null;
  if (id && !antes) throw new ErroPainel('Não encontrado.', 404);
  if (antes && antes.imagem === imagem) { largura = antes.largura; altura = antes.altura; }
  else if (Number(d.largura) > 0) { largura = Math.round(Number(d.largura)); altura = Math.round(Number(d.altura) || 0); }
  else {
    const m = imagem.match(/^\/api\/media\/([\w-]+)$/);
    if (m) {
      const a = await prisma.mediaAsset.findUnique({ where: { id: m[1] } });
      if (a) try { const meta = await sharp(Buffer.from(a.bytes), { animated: true }).metadata(); largura = meta.width ?? 0; altura = meta.pageHeight ?? meta.height ?? 0; } catch { /* sem medida */ }
    }
  }
  const dados = {
    tipo, nome: txt(d.nome, 80), imagem, largura, altura, link, novaAba: !!d.nova_aba, ativo: !!d.ativo, inicio, fim,
    atraso: Math.min(60, Math.max(0, Math.round(Number(d.atraso) || 0))),
    frequencia: FREQ.includes(String(d.frequencia)) ? String(d.frequencia) : 'dia',
    onde: ONDE.includes(String(d.onde)) ? String(d.onde) : 'todas',
  };
  let a;
  if (antes) a = await prisma.anuncio.update({ where: { id }, data: dados });
  else {
    const ultimo = await prisma.anuncio.aggregate({ where: { tipo }, _max: { ordem: true } });
    a = await prisma.anuncio.create({ data: { ...dados, ordem: (ultimo._max.ordem ?? 0) + 1 } });
  }
  return { item: anuncioPainel(a) };
}

export async function anuncioExcluir(id: number) {
  await prisma.anuncio.deleteMany({ where: { id } });
  return { ok: true };
}

export async function bannersOrdem(ids: unknown) {
  const lista = (Array.isArray(ids) ? ids : []).map(Number).filter((n) => n > 0);
  await prisma.$transaction(lista.map((id, i) => prisma.anuncio.updateMany({ where: { id, tipo: 'banner' }, data: { ordem: i + 1 } })));
  return { ok: true };
}

export async function bannerTempo(segundos: unknown) {
  const s = Math.round(Number(segundos));
  if (!(s >= 2 && s <= 30)) throw new ErroPainel('O tempo precisa ficar entre 2 e 30 segundos.');
  const c = await bannerConfig();
  await configGravar('banners', { ...c, tempo: s });
  return { tempo: s };
}

export async function bannerTamanho(tamanho: unknown) {
  if (tamanho !== 'pequeno' && tamanho !== 'grande') throw new ErroPainel('Tamanho inválido.');
  const c = await bannerConfig();
  await configGravar('banners', { ...c, tamanho });
  return { tamanho };
}

// ── Números (contador próprio) ──
const diaSP = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }); // YYYY-MM-DD

export async function numeros(diasPedido: number) {
  const dias = [1, 7, 30, 90].includes(diasPedido) ? diasPedido : 7;
  const fim = diaSP(new Date());
  const fimD = new Date(fim + 'T00:00:00Z');
  const iniD = new Date(fimD.getTime() - (dias - 1) * 86400_000);
  const inicio = iniD.toISOString().slice(0, 10);
  const ev = await prisma.eventoDia.findMany({ where: { dia: { gte: iniD, lte: fimD } } });

  const totais: Record<string, number> = { pagina: 0, banner_view: 0, banner_click: 0, popup_view: 0, popup_click: 0, popup_close: 0, clique: 0 };
  const porDia = new Map<string, number>();
  const soma = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) || 0) + n);
  const paginas = new Map<string, number>(), botoes = new Map<string, number>();
  const porAnuncio = new Map<string, number>(); // `${tipo}:${id}`
  let home = 0;
  for (const e of ev) {
    totais[e.tipo] = (totais[e.tipo] || 0) + e.n;
    if (e.tipo === 'pagina') {
      soma(porDia, e.dia.toISOString().slice(0, 10), e.n);
      if (e.alvo === '/') home += e.n;
      if (e.alvo.startsWith('/noticia/')) soma(paginas, e.alvo.slice(9), e.n);
    } else if (e.tipo === 'clique') soma(botoes, e.alvo, e.n);
    else soma(porAnuncio, `${e.tipo}:${e.alvo}`, e.n);
  }
  const serie = [];
  for (let t = iniD.getTime(); t <= fimD.getTime(); t += 86400_000) {
    const dia = new Date(t).toISOString().slice(0, 10);
    serie.push({ dia, n: porDia.get(dia) || 0 });
  }
  const todos = await prisma.anuncio.findMany({ orderBy: [{ tipo: 'asc' }, { ordem: 'asc' }] });
  const n = (t: string, id: number) => porAnuncio.get(`${t}:${id}`) || 0;
  const banners = todos.filter((a) => a.tipo === 'banner')
    .map((a) => ({ id: a.id, nome: a.nome || 'Sem nome', ativo: a.ativo, vistos: n('banner_view', a.id), cliques: n('banner_click', a.id) }))
    .filter((a) => a.ativo || a.vistos || a.cliques);
  const popups = todos.filter((a) => a.tipo === 'popup')
    .map((a) => ({ id: a.id, nome: a.nome || 'Sem nome', vistos: n('popup_view', a.id), cliques: n('popup_click', a.id), fechados: n('popup_close', a.id) }))
    .filter((a) => a.vistos || a.cliques || a.fechados);
  const topo = [...paginas.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
  const achados = await prisma.post.findMany({ where: { slug: { in: topo.map(([s]) => s) } }, select: { slug: true, title: true } });
  const materias = topo.map(([slug, vistas]) => {
    const p = achados.find((x) => x.slug === slug);
    return { slug, titulo: p ? sanitizeStoredPost({ title: p.title, body: '', excerpt: '', readTimeMin: 1 } as Post).title : slug, existe: !!p, n: vistas };
  });
  const ga = await gaNumeros().catch((e) => ({ erro: e instanceof Error ? e.message : 'erro' }));
  return {
    dias, inicio, fim, totais, serie, home, banners, popups, materias, ga,
    botoes: [...botoes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([nome, v]) => ({ nome, n: v })),
  };
}

// ── Legenda do post (só IA gratuita, em rodízio; sem IA, texto montado) ──
const hashtag = (s: string) => '#' + s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');

export async function legenda(d: Dados) {
  let titulo = txt(d.titulo, 300), apoio = txt(d.apoio, 600), cidade = txt(d.cidade, 60), editoria = txt(d.editoria, 60);
  let corpo = '', link = '';
  const id = txt(d.id, 40);
  if (id) {
    const p = await prisma.post.findUnique({ where: { id } });
    if (p) {
      const l = sanitizeStoredPost(p);
      titulo ||= l.title;
      apoio ||= l.excerpt;
      cidade ||= regiaoNome(p.regiaoSlug);
      editoria ||= editoriaBySlug(p.editoriaSlug)?.nome ?? '';
      corpo = l.body.replace(/\s+/g, ' ').trim();
      if (corpo.length > 1800) corpo = corpo.slice(0, 1800) + '...';
      if (p.status === 'published') link = `${SITE}/noticia/${p.slug}`;
    }
  }
  if (!titulo) throw new ErroPainel('Escreva o título ou vincule uma matéria.');
  // cidade/editoria podem vir como slug (selo do gerador) ou nome
  cidade = REGIOES.find((r) => r.slug === cidade)?.nome ?? cidade;
  editoria = EDITORIAS.find((e) => e.slug === editoria)?.nome ?? editoria;
  const tags = [...new Set([cidade && cidade !== 'Região' ? hashtag(cidade) : '', editoria ? hashtag(editoria) : '', '#GazetaDeAlphaville', '#Alphaville', '#Noticias'].filter(Boolean))];

  const cfg = await configObter<{ url?: string; key?: string; filas?: string[] }>('ia', {});
  if (cfg.url && cfg.key) {
    const sistema = 'Você escreve legendas de Instagram para a Gazeta de Alphaville, portal de notícias de Alphaville, Barueri e Santana de Parnaíba. '
      + 'Escreva em português do Brasil, tom jornalístico e direto. Regras: não use emoji; não invente fatos, números, nomes ou datas que não estejam no material; '
      + '3 parágrafos curtos: (1) o fato principal em uma ou duas frases que prendam a atenção, (2) o detalhe mais útil para o leitor (o que muda, prazo, onde, quem), '
      + `(3) uma chamada para ler a matéria completa pelo link na bio. Depois, uma linha só com 5 a 8 hashtags sem acento, incluindo estas: ${tags.join(' ')}. `
      + 'Responda apenas com a legenda, sem título nem comentários.';
    const material = `Título: ${titulo}\n` + (apoio ? `Linha fina: ${apoio}\n` : '') + (cidade ? `Cidade: ${cidade}\n` : '')
      + (editoria ? `Editoria: ${editoria}\n` : '') + (corpo ? `Texto da matéria: ${corpo}\n` : '');
    // as filas do gateway já giram entre IAs gratuitas; resposta de modelo pago é descartada
    for (const fila of cfg.filas?.length ? cfg.filas : ['texto', 'resposta']) {
      try {
        const r = await fetch(cfg.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
          body: JSON.stringify({ model: fila, max_tokens: 700, temperature: 0.6, messages: [{ role: 'system', content: sistema }, { role: 'user', content: material }] }),
          signal: AbortSignal.timeout(30_000),
        });
        if (!r.ok) continue;
        if (/claude|pago|openai|anthropic/i.test(r.headers.get('x-litellm-model-id') || '')) continue;
        const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
        let t = String(j.choices?.[0]?.message?.content ?? '');
        t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
        if (t.length > 60) return { texto: t, origem: 'ia', link };
      } catch { /* próxima fila */ }
    }
  }
  const partes = [titulo + (cidade && cidade !== 'Região' && !titulo.toLowerCase().includes(cidade.toLowerCase()) ? ` (${cidade})` : '')];
  if (apoio) partes.push(apoio);
  else { const m = corpo.match(/^(.{40,260}?[.!?])(\s|$)/); if (m) partes.push(m[1]); }
  partes.push('Leia a matéria completa no site da Gazeta de Alphaville: link na bio.');
  partes.push(tags.join(' '));
  return { texto: partes.join('\n\n'), origem: 'modelo', link };
}

export function taxonomiaPainel() {
  return {
    editorias: EDITORIAS.map((e) => ({ slug: e.slug, nome: e.nome, cor: e.cor, texto: e.texto_sobre_cor })),
    cidades: REGIOES.map((r) => ({ slug: r.slug, nome: r.nome })),
  };
}
