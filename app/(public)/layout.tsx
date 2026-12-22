import { Suspense } from 'react';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { getBrand } from '@/lib/brand';
import { publicidadeSite } from '@/lib/publicidade';
import { Contador, PlantaoBar, Popup } from '@/components/Publicidade';

export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  const [brand, pub] = await Promise.all([getBrand(), publicidadeSite()]);
  return (
    <div style={{ minHeight: '100vh', background: 'var(--canvas)' }}>
      <Suspense fallback={<div style={{ height: 67, borderBottom: '1px solid var(--hairline)' }} />}>
        <Header brand={brand} banner={pub.banner} />
      </Suspense>
      <PlantaoBar itens={pub.plantao} />
      {children}
      <Footer brand={brand} />
      <Popup popup={pub.popup} />
      <Suspense fallback={null}>
        <Contador />
      </Suspense>
    </div>
  );
}
