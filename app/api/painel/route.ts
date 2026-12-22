import { NextResponse } from 'next/server';
import { ErroPainel, cookieSessao, entrar, exigirSessao, sair, sessaoAtual, trocarSenha } from '@/lib/painel/auth';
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

  if (acao === 'entrar') {
    if (!post) throw new ErroPainel('Método inválido.', 405);
    const d = await corpo(req);
    const { token } = await entrar(req, String(d.usuario || ''), String(d.senha || ''));
    return json({ ok: true }, 200, { 'Set-Cookie': cookieSessao(token) });
  }
  if (acao === 'eu') {
    const eu = await sessaoAtual(req);
    if (!eu) return json({ erro: 'Sem sessão.', sem_sessao: true }, 401);
    return json({ usuario: { id: eu.id, usuario: eu.usuario, nome: eu.nome }, csrf: eu.csrf, ...A.taxonomiaPainel() });
  }

  const GRAVA = ['sair', 'salvar', 'excluir', 'foto', 'midia', 'anuncio_salvar', 'anuncio_excluir', 'banners_ordem', 'banner_tempo', 'banner_tamanho', 'legenda', 'senha'];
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
