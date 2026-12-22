import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { ErroPainel, cookieSessao, entrar, entrarCodigo, esqueci, exigirSessao, mascarar, reenviarCodigo, redefinir, sair, sairDosOutros, sessaoAtual, trocarSenha, type ResultadoLogin } from '@/lib/painel/auth';
import * as GA from '@/lib/painel/ga';
import * as A from '@/lib/painel/acoes';
import * as X from '@/lib/painel/extra';
import * as IG from '@/lib/painel/ig';
import { carregarTaxonomia } from '@/lib/taxonomy';
import type { Papel } from '@/lib/painel/auth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** API do painel /admin: `?acao=X`, corpo JSON (ou multipart nas imagens), sessão por cookie + X-CSRF. */

const json = (dados: unknown, status = 200, extra?: Record<string, string>) =>
  NextResponse.json(dados, { status, headers: { 'Cache-Control': 'no-store', ...(extra || {}) } });

async function corpo(req: Request): Promise<Record<string, unknown>> {
  try { return (await req.json()) as Record<string, unknown>; } catch { return {}; }
}

/** Quem pode o quê: o que não está aqui vale para toda a equipe. */
const SO_ADMIN = ['equipe', 'equipe_salvar', 'equipe_convite', 'midia', 'anuncios', 'anuncio', 'anuncio_salvar', 'anuncio_excluir', 'banners_ordem', 'banner_tempo', 'banner_tamanho',
  'ga_status', 'ga_medicao', 'ga_propriedades', 'ga_escolher', 'ga_desconectar', 'ig_conectar', 'ig_desconectar'];
const EDITOR = ['excluir', 'plantao', 'capa', 'capa_salvar', 'releases', 'release', 'release_decidir', 'releases_modo', 'historico', 'biblioteca_excluir',
  'colunista_salvar', 'colunista_excluir', 'paginas', 'pagina_salvar', 'taxonomia', 'taxonomia_salvar', 'newsletter', 'newsletter_remover', 'newsletter_exportar',
  'newsletter_previa', 'newsletter_enviar', 'ig_publicar'];
function exigirPapel(acao: string, papel: Papel) {
  if (SO_ADMIN.includes(acao) && papel !== 'admin') throw new ErroPainel('Só o administrador pode fazer isso.', 403);
  if (EDITOR.includes(acao) && papel === 'reporter') throw new ErroPainel('Só editores podem fazer isso.', 403);
}

async function tratar(req: Request): Promise<NextResponse> {
  await carregarTaxonomia();
  const url = new URL(req.url);
  const acao = url.searchParams.get('acao') || '';
  const q = (k: string) => url.searchParams.get(k) || '';
  const post = req.method === 'POST';

  // login: sem sessão ainda
  const PUBLICAS = ['entrar', 'entrar_codigo', 'reenviar_codigo', 'esqueci', 'redefinir'];
  if (PUBLICAS.includes(acao)) {
    if (!post) throw new ErroPainel('Método inválido.', 405);
    const d = await corpo(req);
    const s = (k: string) => String(d[k] ?? '');
    let r: ResultadoLogin;
    if (acao === 'entrar') r = await entrar(req, s('login') || s('usuario'), s('senha'));
    else if (acao === 'entrar_codigo') r = await entrarCodigo(req, s('desafio'), s('codigo'), !!d.confiar);
    else if (acao === 'reenviar_codigo') return json(await reenviarCodigo(s('desafio')));
    else if (acao === 'esqueci') return json(await esqueci(req, s('email')));
    else return json(await redefinir(req, s('token'), s('nova')));
    const res = json(r.resposta);
    for (const c of r.cookies) res.headers.append('Set-Cookie', c);
    return res;
  }
  if (acao === 'eu') {
    const eu = await sessaoAtual(req);
    if (!eu) return json({ erro: 'Sem sessão.', sem_sessao: true }, 401);
    return json({ usuario: { id: eu.id, usuario: eu.usuario, nome: eu.nome, email: eu.email ? mascarar(eu.email) : '', papel: eu.papel }, csrf: eu.csrf, pendentes: eu.papel === 'reporter' ? 0 : await prisma.post.count({ where: { emailId: { not: null }, status: { in: ['review', 'draft'] } } }), ...A.taxonomiaPainel(), colunistas: (await X.colunistas()).colunistas.filter((c) => c.ativo).map((c) => ({ id: c.id, nome: c.nome })) });
  }

  const GRAVA = ['equipe_salvar', 'equipe_convite', 'capa_salvar', 'release_decidir', 'releases_modo', 'biblioteca_editar', 'biblioteca_excluir', 'colunista_salvar', 'colunista_excluir', 'pagina_salvar', 'taxonomia_salvar', 'newsletter_remover', 'newsletter_enviar', 'newsletter_previa', 'ig_conectar', 'ig_desconectar', 'ig_publicar', 'sair', 'sair_outros', 'ga_medicao', 'ga_escolher', 'ga_desconectar', 'salvar', 'excluir', 'foto', 'midia', 'anuncio_salvar', 'anuncio_excluir', 'banners_ordem', 'banner_tempo', 'banner_tamanho', 'legenda', 'senha'];
  if (GRAVA.includes(acao) && !post) throw new ErroPainel('Método inválido.', 405);
  const eu = await exigirSessao(req, post);
  exigirPapel(acao, eu.papel);
  switch (acao) {
    // equipe e histórico
    case 'equipe': return json(await X.equipe());
    case 'equipe_salvar': return json(await X.equipeSalvar(req, await corpo(req), eu));
    case 'equipe_convite': return json(await X.convidar(req, Number((await corpo(req)).id), eu));
    case 'historico': return json(await X.historico(q('tipo'), q('alvo'), q('usuario')));
    case 'historico_materia': return json(await X.historico('materia', q('id'), ''));
    // releases e capa
    case 'releases': return json(await X.releases(q('filtro')));
    case 'release': return json(await X.releaseObter(q('id')));
    case 'release_decidir': return json(await X.releaseDecidir(await corpo(req), eu));
    case 'releases_modo': return json(await X.releasesModo((await corpo(req)).automatico, eu));
    case 'capa': return json(await X.capa());
    case 'capa_salvar': return json(await X.capaSalvar((await corpo(req)).ids, eu));
    // biblioteca, colunistas, páginas, editorias
    case 'biblioteca': return json(await X.biblioteca(q('busca').trim(), Number(q('pagina')) || 1));
    case 'biblioteca_editar': return json(await X.bibliotecaEditar(await corpo(req), eu));
    case 'biblioteca_excluir': return json(await X.bibliotecaExcluir(String((await corpo(req)).id || ''), eu));
    case 'colunistas': return json(await X.colunistas());
    case 'colunista_salvar': return json(await X.colunistaSalvar(await corpo(req), eu));
    case 'colunista_excluir': return json(await X.colunistaExcluir(Number((await corpo(req)).id), eu));
    case 'paginas': return json(await X.paginas());
    case 'pagina_salvar': return json(await X.paginaSalvar(await corpo(req), eu));
    case 'taxonomia': return json(await X.taxonomiaObter());
    case 'taxonomia_salvar': return json(await X.taxonomiaSalvar(await corpo(req), eu));
    // newsletter e Instagram
    case 'newsletter': return json(await X.newsletter());
    case 'newsletter_remover': return json(await X.newsletterRemover(String((await corpo(req)).id || ''), eu));
    case 'newsletter_exportar': return json(await X.newsletterExportar());
    case 'newsletter_previa': return json(await X.newsletterPrevia(await corpo(req)));
    case 'newsletter_enviar': return json(await X.newsletterEnviar(await corpo(req), eu));
    case 'ig_status': return json(await IG.igStatus());
    case 'ig_conectar': return json(await IG.igLinkConectar(req, eu));
    case 'ig_desconectar': return json(await IG.igDesconectar(eu));
    case 'ig_publicar': return json(await IG.igPublicar(await corpo(req), eu));
    case 'sair':
      await sair(eu);
      return json({ ok: true }, 200, { 'Set-Cookie': cookieSessao('', true) });
    case 'listar': return json(await A.listar(q('busca').trim(), q('status')));
    case 'obter': return json(await A.obter(q('id')));
    case 'salvar': return json(await A.salvar(await corpo(req), eu));
    case 'excluir': return json(await A.excluir(String((await corpo(req)).id || ''), eu));
    case 'foto': return json(await A.foto(await req.formData()));
    case 'midia': return json(await A.midia(await req.formData()));
    case 'plantao': { const r = await A.plantao(post ? await corpo(req) : null); if (post) await X.registrar(eu, 'alterou', 'plantao', null, ''); return json(r); }
    case 'anuncios': return json(await A.anuncios(q('tipo')));
    case 'anuncio': return json(await A.anuncio(Number(q('id'))));
    case 'anuncio_salvar': { const d = await corpo(req); const r = await A.anuncioSalvar(d); await X.registrar(eu, d.id ? 'editou' : 'criou', String(d.tipo || 'anuncio'), (r as { id?: number }).id ?? (d.id as number) ?? null, String(d.nome || '')); return json(r); }
    case 'anuncio_excluir': { const id = Number((await corpo(req)).id); const r = await A.anuncioExcluir(id); await X.registrar(eu, 'excluiu', 'anuncio', id, ''); return json(r); }
    case 'banners_ordem': return json(await A.bannersOrdem((await corpo(req)).ids));
    case 'banner_tempo': return json(await A.bannerTempo((await corpo(req)).segundos));
    case 'banner_tamanho': return json(await A.bannerTamanho((await corpo(req)).tamanho));
    case 'numeros': return json(await A.numeros(Number(q('dias'))));
    case 'ga_status': { const e = await GA.gaEstado(); return json({ ...e.cfg, robo: e.robo, google: e.google }); }
    case 'ga_medicao': return json(await GA.gaSalvarMedicao((await corpo(req)).medicao));
    case 'ga_propriedades': return json(await GA.gaPropriedades());
    case 'ga_escolher': return json(await GA.gaEscolher((await corpo(req)).propriedade));
    case 'ga_desconectar': return json(await GA.gaDesconectar());
    case 'sair_outros': await sairDosOutros(eu); return json({ ok: true });
    case 'legenda': return json(await A.legenda(await corpo(req)));
    case 'senha': {
      const d = await corpo(req);
      await trocarSenha(eu, String(d.atual || ''), String(d.nova || ''));
      return json({ ok: true });
    }
    default:
      throw new ErroPainel('Ação desconhecida.', 404);
  }
}

async function handler(req: Request) {
  try {
    return await tratar(req);
  } catch (e) {
    if (e instanceof ErroPainel) return json({ erro: e.message, ...(e.semSessao ? { sem_sessao: true } : {}) }, e.status);
    console.error('[painel]', e);
    return json({ erro: 'Erro inesperado no servidor. Tente de novo.' }, 500);
  }
}

export const GET = handler;
export const POST = handler;
