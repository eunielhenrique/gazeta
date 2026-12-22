import { NextResponse } from 'next/server';
import { ErroPainel, sessaoAtual } from '@/lib/painel/auth';
import { igConcluir } from '@/lib/painel/ig';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Volta da autorização da Meta: grava a conexão e devolve para o painel com um aviso. */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const volta = (msg: string) => NextResponse.redirect(new URL(`/admin#instagram=${encodeURIComponent(msg)}`, req.url), 303);
  const eu = await sessaoAtual(req);
  if (!eu) return volta('Entre no painel e clique em Conectar de novo.');
  if (u.searchParams.get('error')) return volta('A conexão foi cancelada na tela da Meta.');
  try {
    const c = await igConcluir(req, u.searchParams.get('code') || '', u.searchParams.get('state') || '', eu);
    return volta(`ok:Instagram @${c.ig_user} conectado. Já dá para publicar as artes pelo painel.`);
  } catch (e) {
    return volta(e instanceof ErroPainel ? e.message : 'Não foi possível conectar. Tente de novo.');
  }
}
