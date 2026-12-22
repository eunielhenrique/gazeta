import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { Metadata } from 'next';
import RelatedCard from '@/components/RelatedCard';
import { getExtrasNoticia, getPostBySlug } from '@/lib/posts';
import { regiaoNome } from '@/lib/taxonomy';
import { bodyParagraphs } from '@/lib/format';
import { getBrand } from '@/lib/brand';
import { publicidadeSite } from '@/lib/publicidade';
import { BannerSlide } from '@/components/Publicidade';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const data = await getPostBySlug(slug);
  if (!data) return {};
  const { post } = data;
  const [brand, x] = await Promise.all([getBrand(), getExtrasNoticia(slug)]);
  const titulo = x?.seoTitulo || post.title;
  const descricao = x?.seoDescricao || post.excerpt;
  return {
    title: `${titulo} — ${brand.name}`,
    description: descricao,
    openGraph: { title: titulo, description: descricao, type: 'article', images: post.cover_image_url ? [post.cover_image_url] : [] },
    twitter: { card: 'summary_large_image', title: titulo, description: descricao },
  };
}

export default async function PostPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [data, pub, extras] = await Promise.all([getPostBySlug(slug), publicidadeSite(), getExtrasNoticia(slug)]);
  if (!data) notFound();
  const { post, related } = data;

  const paragraphs = bodyParagraphs(post.body);
  const sourceCity = post.regiao.slug === 'regiao' ? 'Santana de Parnaíba' : regiaoNome(post.regiao.slug);

  return (
    <article>
      <section style={{ background: 'var(--canvas)' }}>
        <div className="gz-container" style={{ maxWidth: 820, margin: '0 auto', padding: '48px 32px 24px' }}>
          <Link href={`/editoria/${post.editoria.slug}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
            <span style={{ display: 'inline-flex', padding: '5px 9px', fontSize: 12.8, fontWeight: 600, borderRadius: 'var(--r-sm)', color: post.editoria.texto_sobre_cor, background: post.editoria.cor }}>{post.editoria.nome}</span>
            <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--body-mid)' }}>{post.regiao.nome}</span>
          </Link>
          <h1 className="gz-d-post" style={{ fontSize: 44.8, fontWeight: 600, lineHeight: '46.6px', letterSpacing: '-0.8px', color: 'var(--ink)', textWrap: 'balance' }}>{post.title}</h1>
          <div style={{ fontSize: 14, color: 'var(--mute)', marginTop: 24, paddingBottom: 24, borderBottom: '1px solid var(--hairline)' }}>
            {extras?.colunista && (
              <Link href={`/colunista/${extras.colunista.slug}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 10, marginRight: 14, verticalAlign: 'middle', color: 'var(--ink)', fontWeight: 600 }}>
                {extras.colunista.foto && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={extras.colunista.foto} alt="" width={32} height={32} style={{ width: 32, height: 32, borderRadius: '50%', objectFit: 'cover' }} />
                )}
                {extras.colunista.nome}
              </Link>
            )}
            {post.date} · {post.read_time_min} min de leitura
          </div>
        </div>
        <div className="gz-container" style={{ maxWidth: 1040, margin: '0 auto', padding: '0 32px' }}>
          <div style={{ aspectRatio: '16/9', borderRadius: 'var(--r-md)', overflow: 'hidden', background: '#eee' }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={post.cover_image_url ?? ''} alt={extras?.legenda || post.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          </div>
          {(extras?.legenda || extras?.credito) && (
            <div style={{ fontSize: 13, color: 'var(--mute)', marginTop: 8, lineHeight: '18px' }}>
              {extras?.legenda}{extras?.legenda && extras?.credito ? ' ' : ''}{extras?.credito && <span>Foto: {extras.credito}</span>}
            </div>
          )}
        </div>
      </section>

      <section className="gz-container" style={{ maxWidth: 820, margin: '0 auto', padding: '40px 32px 24px' }}>
        {paragraphs.map((p, i) => (
          <p key={i} style={{ fontSize: 18, fontWeight: 400, lineHeight: '30px', letterSpacing: '-0.16px', color: 'var(--body)', marginBottom: 24 }}>
            {p}
          </p>
        ))}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8, paddingTop: 24, borderTop: '1px solid var(--hairline)' }}>
          <span style={{ fontSize: 14, color: 'var(--mute)', marginRight: 4 }}>Fonte:</span>
          <span style={{ fontSize: 14, fontWeight: 500, color: 'var(--body)' }}>{post.source || `SECOM · Prefeitura de ${sourceCity}`}</span>
        </div>
        {extras?.colunista && (
          <Link href={`/colunista/${extras.colunista.slug}`} style={{ display: 'flex', gap: 16, alignItems: 'center', marginTop: 28, padding: 20, border: '1px solid var(--hairline)', borderRadius: 'var(--r-md)' }}>
            {extras.colunista.foto && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={extras.colunista.foto} alt="" width={64} height={64} style={{ width: 64, height: 64, borderRadius: '50%', objectFit: 'cover', flex: 'none' }} />
            )}
            <span>
              <span style={{ display: 'block', fontSize: 12, fontWeight: 600, letterSpacing: '0.6px', textTransform: 'uppercase', color: 'var(--mute)' }}>Coluna</span>
              <span style={{ display: 'block', fontSize: 18, fontWeight: 600, color: 'var(--ink)' }}>{extras.colunista.nome}</span>
              {extras.colunista.bio && <span style={{ display: 'block', fontSize: 14, lineHeight: '21px', color: 'var(--body)', marginTop: 4 }}>{extras.colunista.bio}</span>}
            </span>
          </Link>
        )}
        {pub.banner.itens.length > 0 && (
          <div style={{ marginTop: 32 }}>
            <BannerSlide banner={{ ...pub.banner, tamanho: 'grande' }} lugar="materia" />
          </div>
        )}
      </section>

      {related.length > 0 && (
        <section className="gz-container" style={{ background: 'var(--canvas)', borderTop: '1px solid var(--hairline)', padding: '56px 32px 80px' }}>
          <div style={{ maxWidth: 1240, margin: '0 auto' }}>
            <h2 className="gz-d-md" style={{ fontSize: 32, fontWeight: 600, letterSpacing: '-0.4px', color: 'var(--ink)', marginBottom: 28 }}>Mais em {post.editoria.nome}</h2>
            <div className="gz-related-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 20 }}>
              {related.map((a) => (
                <RelatedCard key={a.id} article={a} />
              ))}
            </div>
          </div>
        </section>
      )}
    </article>
  );
}
