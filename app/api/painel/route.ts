import { NextResponse } from 'next/server';
import { ErroPainel, cookieSessao, entrar, entrarCodigo, esqueci, exigirSessao, mascarar, reenviarCodigo, redefinir, sair, sairDosOutros, sessaoAtual, trocarSenha, type ResultadoLogin } from '@/lib/painel/auth';
import * as GA from '@/lib/painel/ga';
import * as A from '@/lib/painel/acoes';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** API do painel /admin: `?acao=X`, corpo JSON (ou multipart nas imagens), sessão por cookie + X-CSRF. */

const json = (dados: unknown, status = 200, extra?: Record<string, string>) =>
  NextResponse.json(dados, { status, headers: { 'Cache-Control': 'no-store', ...(extra || {}) } });

async function corpo(req: Request): Promise<Record<string, unknown>> {
  try { return (await req.json()) as Record<string, unknown>; } catch { return {}; }
}

async function tratar(req: Request): Promise<NextResponse> {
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
    return json({ usuario: { id: eu.id, usuario: eu.usuario, nome: eu.nome, email: eu.email ? mascarar(eu.email) : '' }, csrf: eu.csrf, ...A.taxonomiaPainel() });
  }

  const GRAVA = ['sair', 'sair_outros', 'ga_medicao', 'ga_escolher', 'ga_desconectar', 'salvar', 'excluir', 'foto', 'midia', 'anuncio_salvar', 'anuncio_excluir', 'banners_ordem', 'banner_tempo', 'banner_tamanho', 'legenda', 'senha'];
  if (GRAVA.includes(acao) && !post) throw new ErroPainel('Método inválido.', 405);
  const eu = await exigirSessao(req, post);
  switch (acao) {
    case 'sair':
      await sair(eu);
      return json({ ok: true }, 200, { 'Set-Cookie': cookieSessao('', true) });
    case 'listar': return json(await A.listar(q('busca').trim(), q('status')));
    case 'obter': return json(await A.obter(q('id')));
    case 'salvar': return json(await A.salvar(await corpo(req), eu));
    case 'excluir': return json(await A.excluir(String((await corpo(req)).id || '')));
    case 'foto': return json(await A.foto(await req.formData()));
    case 'midia': return json(await A.midia(await req.formData()));
    case 'plantao': return json(await A.plantao(post ? await corpo(req) : null));
    case 'anuncios': return json(await A.anuncios(q('tipo')));
    case 'anuncio': return json(await A.anuncio(Number(q('id'))));
    case 'anuncio_salvar': return json(await A.anuncioSalvar(await corpo(req)));
    case 'anuncio_excluir': return json(await A.anuncioExcluir(Number((await corpo(req)).id)));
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
