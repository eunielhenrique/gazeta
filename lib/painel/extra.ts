import { createHmac, randomBytes } from 'node:crypto';
import { prisma } from '../db';
import { slugify } from '../format';
import { configGravar, configObter } from '../publicidade';
import { sanitizeStoredPost } from '../serialize';
import { EDITORIAS, REGIOES, TODAS_EDITORIAS, TODAS_REGIOES, carregarTaxonomia, editoriaBySlug, regiaoNome, type TaxonomiaPainel } from '../taxonomy';
import { ErroPainel, criarConvite, senhaAleatoriaHash, type Eu, type Papel } from './auth';
import { emailAtivo, emailConvite, enviarNewsletter } from './email';

/** Recursos de portal: equipe, histórico, releases, capa, biblioteca, colunistas, páginas, newsletter, editorias. */

type Dados = Record<string, unknown>;
const txt = (v: unknown, max = 100000) => String(v ?? '').trim().slice(0, max);
export const NOME_PAPEL: Record<Papel, string> = { admin: 'Administrador', editor: 'Editor', reporter: 'Repórter' };

// ── Histórico ──
export async function registrar(eu: Eu | null, acao: string, tipo: string, alvoId: string | number | null, titulo = '') {
  try {
    await prisma.painelLog.create({ data: { usuarioId: eu?.id ?? null, nome: eu?.nome || 'Sistema', acao, tipo, alvoId: alvoId == null ? null : String(alvoId), titulo: titulo.slice(0, 300) } });
  } catch (e) { console.error('[painel] histórico', e); }
}

export async function historico(tipo: string, alvo: string, usuario: string) {
  const where: Record<string, unknown> = {};
  if (tipo) where.tipo = tipo;
  if (alvo) where.alvoId = alvo;
  if (usuario) where.usuarioId = Number(usuario);
  const itens = await prisma.painelLog.findMany({ where, orderBy: { em: 'desc' }, take: alvo ? 50 : 300 });
  return { itens: itens.map((x) => ({ id: x.id, nome: x.nome, acao: x.acao, tipo: x.tipo, alvo: x.alvoId, titulo: x.titulo, em: x.em.toISOString() })) };
}

// ── Equipe ──
function usuarioPainel(u: { id: number; usuario: string; nome: string; email: string | null; papel: string; ativo: boolean; criadoEm: Date }) {
  return { id: u.id, usuario: u.usuario, nome: u.nome, email: u.email ?? '', papel: u.papel, ativo: u.ativo, criado_em: u.criadoEm.toISOString() };
}

export async function equipe() {
  const us = await prisma.painelUsuario.findMany({ orderBy: [{ ativo: 'desc' }, { nome: 'asc' }] });
  const ultimos = await prisma.painelSessao.groupBy({ by: ['usuarioId'], _max: { criadoEm: true } });
  const visto = new Map(ultimos.map((x) => [x.usuarioId, x._max.criadoEm]));
  return { usuarios: us.map((u) => ({ ...usuarioPainel(u), ultimo_acesso: visto.get(u.id)?.toISOString() ?? '' })), email_ativo: await emailAtivo() };
}

async function adminsAtivos(exceto?: number) {
  return prisma.painelUsuario.count({ where: { papel: 'admin', ativo: true, ...(exceto ? { NOT: { id: exceto } } : {}) } });
}

export async function equipeSalvar(req: Request, d: Dados, eu: Eu) {
  const id = Number(d.id) || 0;
  const nome = txt(d.nome, 120).replace(/\s+/g, ' ');
  const email = txt(d.email, 191).toLowerCase();
  const papel = (['admin', 'editor', 'reporter'].includes(txt(d.papel)) ? txt(d.papel) : 'reporter') as Papel;
  const ativo = d.ativo === undefined ? true : !!d.ativo;
  if (!nome) throw new ErroPainel('Escreva o nome.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new ErroPainel('Escreva um e-mail válido.');
  const outro = await prisma.painelUsuario.findFirst({ where: { email, ...(id ? { NOT: { id } } : {}) } });
  if (outro) throw new ErroPainel('Já existe alguém na equipe com esse e-mail.');
  if (id) {
    const u = await prisma.painelUsuario.findUnique({ where: { id } });
    if (!u) throw new ErroPainel('Pessoa não encontrada.', 404);
    if (id === eu.id && (papel !== u.papel || !ativo)) throw new ErroPainel('Você não pode mudar o próprio papel nem se desativar.');
    if (u.papel === 'admin' && (papel !== 'admin' || !ativo) && (await adminsAtivos(id)) === 0) throw new ErroPainel('A equipe precisa de pelo menos um administrador.');
    const novo = await prisma.painelUsuario.update({ where: { id }, data: { nome, email, papel, ativo } });
    if (!ativo) await prisma.$transaction([prisma.painelSessao.deleteMany({ where: { usuarioId: id } }), prisma.painelAparelho.deleteMany({ where: { usuarioId: id } })]);
    await registrar(eu, ativo ? 'editou' : 'desativou', 'usuario', id, nome);
    return { usuario: usuarioPainel(novo) };
  }
  let base = slugify(email.split('@')[0]).slice(0, 50) || 'usuario', usuario = base;
  for (let i = 2; await prisma.painelUsuario.findUnique({ where: { usuario } }); i++) usuario = `${base}${i}`;
  const novo = await prisma.painelUsuario.create({ data: { usuario, nome, email, papel, senhaHash: await senhaAleatoriaHash() } });
  await registrar(eu, 'convidou', 'usuario', novo.id, nome);
  return { usuario: usuarioPainel(novo), ...(await convidar(req, novo.id, eu)) };
}

export async function convidar(req: Request, id: number, eu: Eu) {
  const u = await prisma.painelUsuario.findUnique({ where: { id } });
  if (!u || !u.email) throw new ErroPainel('Pessoa não encontrada.', 404);
  const link = await criarConvite(req, id);
  let enviado = false;
  if (await emailAtivo()) {
    try { await emailConvite(u.email, u.nome, eu.nome, NOME_PAPEL[u.papel as Papel] ?? u.papel, link); enviado = true; } catch (e) { console.error('[painel] convite', e); }
  }
  return { link, enviado };
}

// ── Releases (e-mails da SECOM) ──
export async function releases(filtro: string) {
  const where: Record<string, unknown> = {};
  if (filtro === 'revisar') where.post = { status: { in: ['review', 'draft'] } };
  else if (filtro === 'publicados') where.post = { status: 'published' };
  else if (filtro === 'descartados') where.status = 'discarded';
  const itens = await prisma.ingestEmail.findMany({
    where, orderBy: { receivedAt: 'desc' }, take: 100,
    select: { id: true, subject: true, fromAddr: true, status: true, receivedAt: true, classification: { select: { editoriaSlug: true, score: true } }, post: { select: { id: true, slug: true, status: true, title: true } } },
  });
  const cfg = await configObter<{ automatico?: boolean }>('releases', {});
  const revisar = await prisma.post.count({ where: { emailId: { not: null }, status: { in: ['review', 'draft'] } } });
  return {
    automatico: cfg.automatico !== false, revisar,
    itens: itens.map((x) => ({
      id: x.id, assunto: x.subject, de: x.fromAddr, situacao: x.status, recebido_em: x.receivedAt.toISOString(),
      editoria: x.classification ? (editoriaBySlug(x.classification.editoriaSlug)?.nome ?? x.classification.editoriaSlug) : '',
      confianca: x.classification ? Math.round(x.classification.score * 100) : null,
      post: x.post ? { id: x.post.id, slug: x.post.slug, status: x.post.status, titulo: sanitizeStoredPost({ ...x.post, excerpt: '', body: '' } as never).title } : null,
    })),
  };
}

export async function releaseObter(id: string) {
  const e = await prisma.ingestEmail.findUnique({ where: { id }, select: { subject: true, fromAddr: true, bodyText: true, receivedAt: true } });
  if (!e) throw new ErroPainel('Release não encontrado.', 404);
  return { assunto: e.subject, de: e.fromAddr, texto: e.bodyText.slice(0, 30000), recebido_em: e.receivedAt.toISOString() };
}

export async function releaseDecidir(d: Dados, eu: Eu) {
  const id = txt(d.id, 40);
  const acao = txt(d.acao, 20);
  const e = await prisma.ingestEmail.findUnique({ where: { id }, include: { post: true } });
  if (!e) throw new ErroPainel('Release não encontrado.', 404);
  if (acao === 'publicar') {
    if (!e.post) throw new ErroPainel('Esse release não virou matéria.');
    await prisma.$transaction([
      prisma.post.update({ where: { id: e.post.id }, data: { status: 'published', publishedAt: new Date() } }),
      prisma.ingestEmail.update({ where: { id }, data: { status: 'published' } }),
    ]);
    await registrar(eu, 'publicou', 'materia', e.post.id, e.post.title);
  } else if (acao === 'descartar') {
    await prisma.$transaction([
      ...(e.post ? [prisma.post.update({ where: { id: e.post.id }, data: { status: 'archived' } })] : []),
      prisma.ingestEmail.update({ where: { id }, data: { status: 'discarded' } }),
    ]);
    await registrar(eu, 'descartou', 'release', id, e.subject);
  } else throw new ErroPainel('Ação inválida.');
  return { ok: true };
}

export async function releasesModo(automatico: unknown, eu: Eu) {
  await configGravar('releases', { automatico: !!automatico });
  await registrar(eu, automatico ? 'ligou publicação automática' : 'desligou publicação automática', 'release', null, '');
  return { automatico: !!automatico };
}

// ── Capa (matérias fixadas, na ordem) ──
export const CAPA_MAX = 9;
export async function capaIds(): Promise<string[]> {
  const c = await configObter<{ fixas?: string[] }>('capa', {});
  return Array.isArray(c.fixas) ? c.fixas.filter((x) => typeof x === 'string').slice(0, CAPA_MAX) : [];
}

export async function capa() {
  const ids = await capaIds();
  const posts = ids.length ? await prisma.post.findMany({ where: { id: { in: ids } } }) : [];
  const recentes = await prisma.post.findMany({ where: { status: 'published', publishedAt: { lte: new Date() }, NOT: { id: { in: ids } } }, orderBy: { publishedAt: 'desc' }, take: 30 });
  const resumo = (p: (typeof posts)[number]) => {
    const l = sanitizeStoredPost(p);
    return { id: p.id, titulo: l.title, editoria: editoriaBySlug(p.editoriaSlug)?.nome ?? p.editoriaSlug, cidade: regiaoNome(p.regiaoSlug), status: p.status, no_ar: p.status === 'published' && !!p.publishedAt && p.publishedAt <= new Date(), publicado_em: (p.publishedAt ?? p.createdAt).toISOString(), slug: p.slug };
  };
  return {
    max: CAPA_MAX,
    fixas: ids.map((id) => posts.find((p) => p.id === id)).filter(Boolean).map((p) => resumo(p!)),
    recentes: recentes.map(resumo),
  };
}

export async function capaSalvar(ids: unknown, eu: Eu | null) {
  const lista = [...new Set((Array.isArray(ids) ? ids : []).map((x) => txt(x, 40)).filter(Boolean))].slice(0, CAPA_MAX);
  await configGravar('capa', { fixas: lista });
  // compatibilidade: a primeira fixada é o "destaque principal"
  await prisma.$transaction([
    prisma.post.updateMany({ where: { featured: true, ...(lista[0] ? { NOT: { id: lista[0] } } : {}) }, data: { featured: false } }),
    ...(lista[0] ? [prisma.post.updateMany({ where: { id: lista[0] }, data: { featured: true } })] : []),
  ]);
  if (eu) await registrar(eu, 'organizou', 'capa', null, `${lista.length} fixada(s)`);
  return capa();
}

/** Lugar na capa de uma matéria, para o editor: normal | fixa | manchete. */
export async function lugarNaCapa(id: string) {
  const ids = await capaIds();
  const i = ids.indexOf(id);
  return i === 0 ? 'manchete' : i > 0 ? 'fixa' : 'normal';
}

export async function definirLugarNaCapa(id: string, lugar: string) {
  let ids = (await capaIds()).filter((x) => x !== id);
  if (lugar === 'manchete') ids = [id, ...ids];
  else if (lugar === 'fixa') ids = [...ids, id];
  await capaSalvar(ids, null);
}

// ── Biblioteca de fotos ──
export async function biblioteca(busca: string, pagina: number) {
  const take = 48, skip = Math.max(0, (pagina || 1) - 1) * take;
  const where = busca ? { OR: [{ filename: { contains: busca } }, { credito: { contains: busca } }, { legenda: { contains: busca } }] } : {};
  const [itens, total] = await Promise.all([
    prisma.mediaAsset.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip, select: { id: true, filename: true, mime: true, credito: true, legenda: true, largura: true, altura: true, createdAt: true } }),
    prisma.mediaAsset.count({ where }),
  ]);
  return {
    total, pagina: pagina || 1, mais: skip + take < total,
    itens: itens.map((m) => ({ id: m.id, url: `/api/media/${m.id}`, mini: `/api/media/${m.id}?w=360`, nome: m.filename ?? '', tipo: m.mime, credito: m.credito ?? '', legenda: m.legenda ?? '', largura: m.largura, altura: m.altura, em: m.createdAt.toISOString() })),
  };
}

export async function bibliotecaEditar(d: Dados, eu: Eu) {
  const id = txt(d.id, 40);
  const m = await prisma.mediaAsset.update({ where: { id }, data: { credito: txt(d.credito, 160) || null, legenda: txt(d.legenda, 300) || null }, select: { id: true, filename: true } }).catch(() => null);
  if (!m) throw new ErroPainel('Foto não encontrada.', 404);
  await registrar(eu, 'editou', 'foto', id, m.filename ?? '');
  return { ok: true };
}

export async function bibliotecaExcluir(id: string, eu: Eu) {
  const url = `/api/media/${id}`;
  const [posts, anuncios, cols] = await Promise.all([
    prisma.post.count({ where: { coverImageUrl: { contains: url } } }),
    prisma.anuncio.count({ where: { imagem: { contains: url } } }),
    prisma.colunista.count({ where: { foto: { contains: url } } }),
  ]);
  if (posts + anuncios + cols) throw new ErroPainel(`Essa foto está em uso (${[posts && `${posts} matéria(s)`, anuncios && `${anuncios} anúncio(s)`, cols && 'colunista'].filter(Boolean).join(', ')}). Troque antes de excluir.`);
  await prisma.mediaAsset.delete({ where: { id } }).catch(() => { throw new ErroPainel('Foto não encontrada.', 404); });
  await registrar(eu, 'excluiu', 'foto', id, '');
  return { ok: true };
}

// ── Colunistas ──
export async function colunistas() {
  const cs = await prisma.colunista.findMany({ orderBy: [{ ativo: 'desc' }, { ordem: 'asc' }, { nome: 'asc' }] });
  const contagem = await prisma.post.groupBy({ by: ['colunistaId'], where: { colunistaId: { not: null } }, _count: { _all: true } });
  const n = new Map(contagem.map((x) => [x.colunistaId, x._count._all]));
  return { colunistas: cs.map((c) => ({ id: c.id, slug: c.slug, nome: c.nome, foto: c.foto, bio: c.bio, ativo: c.ativo, materias: n.get(c.id) ?? 0 })) };
}

export async function colunistaSalvar(d: Dados, eu: Eu) {
  const id = Number(d.id) || 0;
  const nome = txt(d.nome, 120).replace(/\s+/g, ' ');
  if (!nome) throw new ErroPainel('Escreva o nome do colunista.');
  const foto = txt(d.foto, 512);
  if (foto && !/^(\/|https:\/\/)/.test(foto)) throw new ErroPainel('Foto inválida.');
  const dados = { nome, foto, bio: txt(d.bio, 1200), ativo: d.ativo === undefined ? true : !!d.ativo };
  if (id) {
    const c = await prisma.colunista.update({ where: { id }, data: dados }).catch(() => null);
    if (!c) throw new ErroPainel('Colunista não encontrado.', 404);
    await registrar(eu, 'editou', 'colunista', id, nome);
    return { id };
  }
  let base = slugify(nome) || 'colunista', slug = base;
  for (let i = 2; await prisma.colunista.findUnique({ where: { slug } }); i++) slug = `${base}-${i}`;
  const c = await prisma.colunista.create({ data: { ...dados, slug } });
  await registrar(eu, 'criou', 'colunista', c.id, nome);
  return { id: c.id };
}

export async function colunistaExcluir(id: number, eu: Eu) {
  const n = await prisma.post.count({ where: { colunistaId: id } });
  if (n) throw new ErroPainel(`Esse colunista assina ${n} matéria(s). Desative em vez de excluir.`);
  const c = await prisma.colunista.delete({ where: { id } }).catch(() => null);
  if (!c) throw new ErroPainel('Colunista não encontrado.', 404);
  await registrar(eu, 'excluiu', 'colunista', id, c.nome);
  return { ok: true };
}

// ── Páginas fixas ──
export const PAGINAS: { slug: string; titulo: string; url: string; dica: string }[] = [
  { slug: 'sobre', titulo: 'Quem somos / Expediente', url: '/sobre', dica: 'Quem faz a Gazeta: direção, redação, contato da redação. Se ficar em branco, o site mostra o texto padrão de hoje.' },
  { slug: 'anuncie', titulo: 'Anuncie', url: '/anuncie', dica: 'Formatos de publicidade, alcance e como falar com o comercial.' },
  { slug: 'contato', titulo: 'Fale conosco', url: '/contato', dica: 'E-mail, WhatsApp e endereço da redação; como mandar pauta e correção.' },
  { slug: 'privacidade', titulo: 'Política de privacidade', url: '/privacidade', dica: 'Como o site usa cookies, newsletter e dados de leitores (LGPD).' },
];

export async function paginas() {
  const ps = await prisma.pagina.findMany();
  return { paginas: PAGINAS.map((b) => { const p = ps.find((x) => x.slug === b.slug); return { ...b, titulo_pagina: p?.titulo ?? b.titulo.split(' / ')[0], corpo: p?.corpo ?? '', publicada: p?.publicada ?? false, atualizado_em: p?.atualizadoEm.toISOString() ?? '' }; }) };
}

export async function paginaSalvar(d: Dados, eu: Eu) {
  const slug = txt(d.slug, 60);
  if (!PAGINAS.some((p) => p.slug === slug)) throw new ErroPainel('Página inválida.');
  const titulo = txt(d.titulo, 160) || PAGINAS.find((p) => p.slug === slug)!.titulo;
  const corpo = txt(d.corpo).replace(/\r\n/g, '\n');
  const publicada = !!d.publicada && !!corpo;
  await prisma.pagina.upsert({ where: { slug }, create: { slug, titulo, corpo, publicada }, update: { titulo, corpo, publicada } });
  await registrar(eu, publicada ? 'publicou' : 'salvou', 'pagina', slug, titulo);
  return { ok: true, publicada };
}

// ── Editorias e cidades ──
export async function taxonomiaObter() {
  await carregarTaxonomia(true);
  const [porEd, porCid] = await Promise.all([
    prisma.post.groupBy({ by: ['editoriaSlug'], _count: { _all: true } }),
    prisma.post.groupBy({ by: ['regiaoSlug'], _count: { _all: true } }),
  ]);
  const cfg = await configObter<TaxonomiaPainel>('taxonomia', {});
  const ativoEd = (slug: string) => (cfg.editorias?.length ? cfg.editorias.find((e) => e.slug === slug)?.ativo !== false && !!cfg.editorias.find((e) => e.slug === slug) : true);
  const ativoReg = (slug: string) => (cfg.regioes?.length ? cfg.regioes.find((e) => e.slug === slug)?.ativo !== false && !!cfg.regioes.find((e) => e.slug === slug) : true);
  return {
    editorias: TODAS_EDITORIAS.map((e) => ({ slug: e.slug, nome: e.nome, cor: e.cor, texto: e.texto_sobre_cor, ativo: ativoEd(e.slug), materias: porEd.find((x) => x.editoriaSlug === e.slug)?._count._all ?? 0 })),
    cidades: TODAS_REGIOES.map((r) => ({ slug: r.slug, nome: r.nome, ativo: ativoReg(r.slug), materias: porCid.find((x) => x.regiaoSlug === r.slug)?._count._all ?? 0 })),
  };
}

export async function taxonomiaSalvar(d: Dados, eu: Eu) {
  const usados = new Set<string>();
  const novoSlug = (nome: string) => { let b = slugify(nome) || 'item', s = b; for (let i = 2; usados.has(s); i++) s = `${b}-${i}`; usados.add(s); return s; };
  const eds = (Array.isArray(d.editorias) ? d.editorias : []).slice(0, 30).map((x: Dados) => {
    const nome = txt(x.nome, 40); if (!nome) throw new ErroPainel('Toda editoria precisa de nome.');
    const cor = /^#[0-9a-f]{6}$/i.test(txt(x.cor)) ? txt(x.cor) : '#0f172a';
    const slug = txt(x.slug, 40) && !usados.has(txt(x.slug, 40)) ? (usados.add(txt(x.slug, 40)), txt(x.slug, 40)) : novoSlug(nome);
    // texto branco ou preto, o que ler melhor sobre a cor
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(cor.slice(i, i + 2), 16));
    const atual = TODAS_EDITORIAS.find((e) => e.slug === txt(x.slug, 40));
    const texto = atual && atual.cor.toLowerCase() === cor.toLowerCase() ? atual.texto_sobre_cor : (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#111111' : '#ffffff';
    return { slug, nome, cor, texto_sobre_cor: texto, ativo: x.ativo !== false };
  });
  usados.clear();
  const regs = (Array.isArray(d.cidades) ? d.cidades : []).slice(0, 40).map((x: Dados) => {
    const nome = txt(x.nome, 60); if (!nome) throw new ErroPainel('Toda cidade precisa de nome.');
    const slug = txt(x.slug, 60) && !usados.has(txt(x.slug, 60)) ? (usados.add(txt(x.slug, 60)), txt(x.slug, 60)) : novoSlug(nome);
    return { slug, nome, ativo: x.ativo !== false };
  });
  if (!eds.some((e) => e.ativo)) throw new ErroPainel('Deixe pelo menos uma editoria ligada.');
  if (!regs.some((r) => r.ativo)) throw new ErroPainel('Deixe pelo menos uma cidade ligada.');
  // quem tem matéria não some: só pode ser escondido
  const [porEd, porCid] = await Promise.all([prisma.post.groupBy({ by: ['editoriaSlug'] }), prisma.post.groupBy({ by: ['regiaoSlug'] })]);
  for (const x of porEd) if (!eds.some((e) => e.slug === x.editoriaSlug)) { const e = TODAS_EDITORIAS.find((y) => y.slug === x.editoriaSlug); if (e) eds.push({ slug: e.slug, nome: e.nome, cor: e.cor, texto_sobre_cor: e.texto_sobre_cor, ativo: false }); }
  for (const x of porCid) if (!regs.some((r) => r.slug === x.regiaoSlug)) { const r = TODAS_REGIOES.find((y) => y.slug === x.regiaoSlug); if (r) regs.push({ slug: r.slug, nome: r.nome, ativo: false }); }
  await configGravar('taxonomia', { editorias: eds, regioes: regs });
  await carregarTaxonomia(true);
  await registrar(eu, 'editou', 'editorias', null, `${eds.filter((e) => e.ativo).length} editorias, ${regs.filter((r) => r.ativo).length} cidades`);
  return { ok: true, editorias: EDITORIAS.length, cidades: REGIOES.length };
}

// ── Newsletter ──
async function segredo() {
  const c = await configObter<{ s?: string }>('segredo_newsletter', {});
  if (c.s) return c.s;
  const s = randomBytes(32).toString('hex');
  await configGravar('segredo_newsletter', { s });
  return s;
}
export async function linkSair(email: string, base = 'https://gazetadealphaville.com.br') {
  const t = createHmac('sha256', await segredo()).update(email).digest('base64url').slice(0, 32);
  return `${base}/api/newsletter/sair?e=${encodeURIComponent(email)}&t=${t}`;
}
export async function conferirSair(email: string, t: string) {
  const ok = createHmac('sha256', await segredo()).update(email).digest('base64url').slice(0, 32);
  return t.length === ok.length && t === ok;
}

export async function newsletter() {
  const [total, ultimos] = await Promise.all([
    prisma.newsletterSubscriber.count(),
    prisma.newsletterSubscriber.findMany({ orderBy: { createdAt: 'desc' }, take: 300 }),
  ]);
  const envios = await configObter<{ itens?: unknown[] }>('newsletter_envios', {});
  return { total, inscritos: ultimos.map((x) => ({ id: x.id, email: x.email, em: x.createdAt.toISOString() })), envios: envios.itens ?? [], email_ativo: await emailAtivo(), limite_dia: 100 };
}

export async function newsletterRemover(id: string, eu: Eu) {
  const x = await prisma.newsletterSubscriber.delete({ where: { id } }).catch(() => null);
  if (!x) throw new ErroPainel('Inscrito não encontrado.', 404);
  await registrar(eu, 'removeu', 'newsletter', id, x.email);
  return { ok: true };
}

export async function newsletterExportar() {
  const xs = await prisma.newsletterSubscriber.findMany({ orderBy: { createdAt: 'asc' } });
  return { csv: 'email,inscrito_em\n' + xs.map((x) => `${x.email},${x.createdAt.toISOString()}`).join('\n') };
}

async function edicao(horas: number) {
  const desde = new Date(Date.now() - Math.min(Math.max(horas, 6), 168) * 3600_000);
  const posts = await prisma.post.findMany({ where: { status: 'published', publishedAt: { gte: desde, lte: new Date() } }, orderBy: { publishedAt: 'desc' }, take: 12 });
  return posts.map((p) => { const l = sanitizeStoredPost(p); return { titulo: l.title, resumo: l.excerpt, slug: p.slug, editoria: editoriaBySlug(p.editoriaSlug)?.nome ?? '', cor: editoriaBySlug(p.editoriaSlug)?.cor ?? '#080808' }; });
}

const escH = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
function htmlEdicao(assunto: string, abertura: string, itens: Awaited<ReturnType<typeof edicao>>, sair: string) {
  const SITE = 'https://gazetadealphaville.com.br';
  const blocos = itens.map((x) => `<tr><td style="padding:0 0 22px"><div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${x.cor};margin:0 0 4px">${escH(x.editoria)}</div>
<a href="${SITE}/noticia/${x.slug}?utm_source=newsletter&utm_medium=email" style="font-size:18px;line-height:1.3;font-weight:700;color:#080808;text-decoration:none">${escH(x.titulo)}</a>
<div style="font-size:14px;line-height:1.5;color:#475467;margin-top:6px">${escH(x.resumo.slice(0, 220))}</div></td></tr>`).join('');
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:12px;border:1px solid #e4e4e7">
<tr><td style="padding:26px 28px 6px"><a href="${SITE}"><img src="${SITE}/assets/gazeta/logo-ink.png" alt="Gazeta de Alphaville" height="46" style="display:block;height:46px"></a></td></tr>
<tr><td style="padding:10px 28px 4px"><h1 style="font-size:21px;margin:0 0 8px;color:#080808">${escH(assunto)}</h1>${abertura ? `<p style="font-size:15px;line-height:1.5;color:#344054;margin:0 0 8px">${escH(abertura)}</p>` : ''}</td></tr>
<tr><td style="padding:14px 28px 8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${blocos}</table></td></tr>
<tr><td style="padding:0 28px 26px"><a href="${SITE}?utm_source=newsletter&utm_medium=email" style="display:inline-block;background:#080808;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Ver todas as notícias</a></td></tr>
</table>
<p style="font-size:12px;color:#98a2b3;margin:16px 0 0">Você recebe este e-mail porque se inscreveu na newsletter da Gazeta de Alphaville. <a href="${sair}" style="color:#667085">Cancelar inscrição</a></p>
</td></tr></table></body></html>`;
}

export async function newsletterPrevia(d: Dados) {
  const itens = await edicao(Number(d.horas) || 24);
  const assunto = txt(d.assunto, 150) || `Gazeta de Alphaville: as notícias de ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'long' })}`;
  return { assunto, itens, html: htmlEdicao(assunto, txt(d.abertura, 600), itens, '#') };
}

export async function newsletterEnviar(d: Dados, eu: Eu) {
  if (!(await emailAtivo())) throw new ErroPainel('O envio de e-mail do site não está ligado.');
  const { assunto, itens } = await newsletterPrevia(d);
  if (!itens.length) throw new ErroPainel('Não há matérias publicadas nesse período.');
  const abertura = txt(d.abertura, 600);
  const teste = !!d.teste;
  const destinos = teste ? (eu.email ? [eu.email] : []) : (await prisma.newsletterSubscriber.findMany({ select: { email: true } })).map((x) => x.email);
  if (!destinos.length) throw new ErroPainel(teste ? 'Seu acesso não tem e-mail cadastrado.' : 'Ainda não há inscritos.');
  if (!teste && destinos.length > 100) throw new ErroPainel(`São ${destinos.length} inscritos e o plano grátis de e-mail manda 100 por dia. Fale com o Euniel para ampliar o plano antes de enviar.`);
  const lote = await Promise.all(destinos.map(async (para) => {
    const sair = await linkSair(para);
    return { para, assunto: (teste ? '[Teste] ' : '') + assunto, html: htmlEdicao(assunto, abertura, itens, sair), texto: `${assunto}\n\n` + itens.map((x) => `${x.titulo}\nhttps://gazetadealphaville.com.br/noticia/${x.slug}`).join('\n\n') + `\n\nCancelar inscrição: ${sair}`, sair };
  }));
  const n = await enviarNewsletter(lote);
  if (!teste) {
    const envios = await configObter<{ itens?: unknown[] }>('newsletter_envios', {});
    await configGravar('newsletter_envios', { itens: [{ em: new Date().toISOString(), assunto, enviados: n, materias: itens.length, quem: eu.nome }, ...(envios.itens ?? [])].slice(0, 30) });
    await registrar(eu, 'enviou', 'newsletter', null, `${assunto} (${n} e-mails)`);
  }
  return { enviados: n, teste };
}
