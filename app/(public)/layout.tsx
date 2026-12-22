import { Suspense } from 'react';
import Script from 'next/script';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { getBrand } from '@/lib/brand';
import { configObter, publicidadeSite } from '@/lib/publicidade';
import { carregarTaxonomia } from '@/lib/taxonomy';
import { rodapeInfo } from '@/lib/posts';
import { Contador, PlantaoBar, Popup } from '@/components/Publicidade';

export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  await carregarTaxonomia();
  const [brand, pub, ga, rodape] = await Promise.all([
    getBrand(),
    publicidadeSite(),
    configObter<{ medicao?: string }>('ga', {}).catch(() => ({ medicao: undefined })),
    rodapeInfo(),
  ]);
  // Google Analytics: o código G-... é salvo no painel (Números > Conectar Google Analytics)
  const medicao = ga.medicao && /^(G|GT|GTM)-[A-Z0-9]{4,16}$/.test(ga.medicao) ? ga.medicao : '';
  const gtm = medicao.startsWith('GTM-');
  return (
    <div style={{ minHeight: '100vh', background: 'var(--canvas)' }}>
      <Suspense fallback={<div style={{ height: 67, borderBottom: '1px solid var(--hairline)' }} />}>
        <Header brand={brand} banner={pub.banner} />
      </Suspense>
      <PlantaoBar itens={pub.plantao} />
      {children}
      <Footer brand={brand} paginas={rodape.paginas} colunistas={rodape.colunistas} />
      <Popup popup={pub.popup} />
      <Suspense fallback={null}>
        <Contador />
      </Suspense>
      {medicao && (
        <>
          {/* tag do Google: GTM-... (contêiner, como o Google entrega hoje) ou G-/GT- (gtag direto) */}
          <Script src={gtm ? `https://www.googletagmanager.com/gtm.js?id=${medicao}` : `https://www.googletagmanager.com/gtag/js?id=${medicao}`} strategy="afterInteractive" />
          <Script id="ga4" strategy="afterInteractive">
            {gtm
              ? `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());`
              : `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${medicao}');`}
          </Script>
        </>
      )}
    </div>
  );
}
