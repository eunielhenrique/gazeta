import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** Serve uma foto anexa ingerida pelo webhook (capa das notícias). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const asset = await prisma.mediaAsset.findUnique({ where: { id } });
  if (!asset) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  // miniatura para a biblioteca do painel
  const w = Number(new URL(req.url).searchParams.get('w'));
  if ([180, 360, 720].includes(w) && asset.mime !== 'image/gif') {
    const mini = await sharp(Buffer.from(asset.bytes), { failOn: 'none' }).resize({ width: w, withoutEnlargement: true }).webp({ quality: 74 }).toBuffer().catch(() => null);
    if (mini) return new NextResponse(new Uint8Array(mini), { headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' } });
  }
  return new NextResponse(Buffer.from(asset.bytes), {
    headers: {
      'Content-Type': asset.mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}
