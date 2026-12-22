import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { conferirSair } from '@/lib/painel/extra';

export const dynamic = 'force-dynamic';

async function sair(req: Request) {
  const u = new URL(req.url);
  const email = (u.searchParams.get('e') || '').toLowerCase();
  const ok = email && (await conferirSair(email, u.searchParams.get('t') || ''));
  if (ok) await prisma.newsletterSubscriber.deleteMany({ where: { email } });
  return ok;
}

export async function GET(req: Request) {
  const ok = await sair(req);
  const msg = ok ? 'Pronto: você não vai mais receber a newsletter da Gazeta de Alphaville.' : 'Link inválido. Responda qualquer newsletter pedindo para sair que a gente tira você da lista.';
  return new NextResponse(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Newsletter</title></head>
<body style="font-family:Arial,sans-serif;background:#f4f4f5;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center"><div style="background:#fff;border:1px solid #e4e4e7;border-radius:12px;padding:32px;max-width:420px;text-align:center">
<img src="/assets/gazeta/logo-ink.png" alt="Gazeta de Alphaville" height="44"><p style="font-size:16px;line-height:1.5;color:#1f2733">${msg}</p><a href="/" style="color:#080808;font-weight:700">Voltar para o site</a></div></body></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

// cancelamento com um clique (List-Unsubscribe-Post)
export async function POST(req: Request) {
  await sair(req);
  return NextResponse.json({ ok: true });
}
