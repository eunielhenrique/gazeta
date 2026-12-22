import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Contador próprio do site (sem cookie): o navegador manda, via sendBeacon,
 * uma lista de eventos [{t: tipo, a: alvo}] e cada um soma 1 no total do dia.
 * Alimenta a tela Números do painel.
 */

const TIPOS = new Set(['pagina', 'banner_view', 'banner_click', 'popup_view', 'popup_click', 'popup_close', 'clique']);
const ROBO = /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|lighthouse|monitor|curl|wget|python|axios/i;

export async function POST(req: Request) {
  if (ROBO.test(req.headers.get('user-agent') || '')) return new Response(null, { status: 204 });
  let lista: unknown;
  try {
    lista = JSON.parse(await req.text());
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!Array.isArray(lista)) return new Response(null, { status: 400 });
  const dia = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const itens = lista
    .slice(0, 20)
    .map((x) => ({ t: String((x as { t?: unknown }).t || ''), a: String((x as { a?: unknown }).a || '').replace(/\s+/g, ' ').trim().slice(0, 190) }))
    .filter((x) => TIPOS.has(x.t) && x.a);
  try {
    for (const x of itens) {
      await prisma.$executeRaw`INSERT INTO evento_dia (dia, tipo, alvo, n) VALUES (${dia}, ${x.t}, ${x.a}, 1) ON DUPLICATE KEY UPDATE n = n + 1`;
    }
  } catch {
    // contador nunca atrapalha o leitor
  }
  return new Response(null, { status: 204 });
}
