import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import RelatedCard from '@/components/RelatedCard';
import { getColunista } from '@/lib/posts';
import { getBrand } from '@/lib/brand';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const [d, brand] = await Promise.all([getColunista(slug), getBrand()]);
  return d ? { title: `${d.colunista.nome} — ${brand.name}`, description: d.colunista.bio.slice(0, 160) } : {};
}

export default async function ColunistaPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const d = await getColunista(slug);
  if (!d) notFound();
  const { colunista: c, posts } = d;
  return (
    <section className="gz-container" style={{ padding: '56px 32px 80px' }}>
      <div style={{ maxWidth: 1240, margin: '0 auto' }}>
        <div style={{ display: 'flex', gap: 24, alignItems: 'center', flexWrap: 'wrap', marginBottom: 40 }}>
          {c.foto && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.foto} alt={c.nome} width={112} height={112} style={{ width: 112, height: 112, borderRadius: '50%', objectFit: 'cover' }} />
          )}
          <div style={{ maxWidth: 680 }}>
            <span style={{ display: 'block', fontSize: 13, fontWeight: 600, letterSpacing: '1.2px', textTransform: 'uppercase', color: 'var(--body-mid)' }}>Colunista</span>
            <h1 className="gz-d-section" style={{ fontSize: 40, fontWeight: 600, letterSpacing: '-0.8px', color: 'var(--ink)' }}>{c.nome}</h1>
            {c.bio && <p style={{ fontSize: 17, lineHeight: '27px', color: 'var(--body)', marginTop: 8 }}>{c.bio}</p>}
          </div>
        </div>
        {posts.length ? (
          <div className="gz-related-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 20 }}>
            {posts.map((a) => <RelatedCard key={a.id} article={a} />)}
          </div>
        ) : (
          <p style={{ fontSize: 16, color: 'var(--mute)' }}>Ainda não há colunas publicadas.</p>
        )}
      </div>
    </section>
  );
}
