import type { Metadata } from 'next';
import Link from 'next/link';
import { prisma } from '@/lib/db';
import { getBrand } from '@/lib/brand';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const brand = await getBrand();
  return { title: `Colunistas — ${brand.name}` };
}

export default async function ColunistasPage() {
  const cs = await prisma.colunista.findMany({ where: { ativo: true }, orderBy: [{ ordem: 'asc' }, { nome: 'asc' }] });
  return (
    <section className="gz-container" style={{ padding: '56px 32px 80px' }}>
      <div style={{ maxWidth: 1040, margin: '0 auto' }}>
        <h1 className="gz-d-section" style={{ fontSize: 44.8, fontWeight: 600, letterSpacing: '-0.8px', color: 'var(--ink)', marginBottom: 32 }}>Colunistas</h1>
        <div className="gz-two-col" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 16 }}>
          {cs.map((c) => (
            <Link key={c.id} href={`/colunista/${c.slug}`} style={{ display: 'flex', gap: 16, alignItems: 'center', padding: 20, border: '1px solid var(--hairline)', borderRadius: 'var(--r-md)' }}>
              {c.foto && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={c.foto} alt="" width={64} height={64} style={{ width: 64, height: 64, borderRadius: '50%', objectFit: 'cover', flex: 'none' }} />
              )}
              <span>
                <span style={{ display: 'block', fontSize: 18, fontWeight: 600, color: 'var(--ink)' }}>{c.nome}</span>
                {c.bio && <span style={{ display: 'block', fontSize: 14, lineHeight: '21px', color: 'var(--body)', marginTop: 4 }}>{c.bio.slice(0, 160)}</span>}
              </span>
            </Link>
          ))}
        </div>
        {!cs.length && <p style={{ fontSize: 16, color: 'var(--mute)' }}>Em breve.</p>}
      </div>
    </section>
  );
}
