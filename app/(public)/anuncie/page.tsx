import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import PaginaFixa from '@/components/PaginaFixa';
import { paginaPublicada } from '@/lib/posts';
import { getBrand } from '@/lib/brand';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const [p, brand] = await Promise.all([paginaPublicada('anuncie'), getBrand()]);
  return p ? { title: `${p.titulo} — ${brand.name}`, description: p.corpo.slice(0, 160) } : {};
}

export default async function Pagina() {
  const p = await paginaPublicada('anuncie');
  if (!p) notFound();
  return <PaginaFixa rotulo="Publicidade" titulo={p.titulo} corpo={p.corpo} />;
}
