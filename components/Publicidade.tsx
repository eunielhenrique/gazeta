'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { PublicidadeSite } from '@/lib/publicidade';

/**
 * Banners (slide), pop-up, faixa de plantão e contador do site — tudo
 * configurado no painel /admin. O contador não usa cookie: manda só
 * "página vista", "banner exibido/clicado" e cliques de menu/rodapé.
 */

// ── contador (fila + sendBeacon) ──
let fila: { t: string; a: string }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
function enviar() {
  timer = null;
  if (!fila.length) return;
  const corpo = JSON.stringify(fila.splice(0, 20));
  try {
    if (!navigator.sendBeacon?.('/api/ev', new Blob([corpo], { type: 'text/plain' }))) {
      fetch('/api/ev', { method: 'POST', body: corpo, keepalive: true }).catch(() => {});
    }
  } catch { /* nunca atrapalha */ }
  if (fila.length) timer = setTimeout(enviar, 300);
}
export function contar(t: string, a: string) {
  fila.push({ t, a: a.slice(0, 190) });
  if (!timer) timer = setTimeout(enviar, 1200);
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', enviar);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') enviar(); });
}

/** Página vista a cada troca de rota + cliques no cabeçalho e no rodapé. */
export function Contador() {
  const pathname = usePathname();
  useEffect(() => {
    if (pathname && !pathname.startsWith('/admin')) contar('pagina', pathname);
  }, [pathname]);
  useEffect(() => {
    const clique = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest('a,button') as HTMLElement | null;
      if (!el || el.closest('[data-pub]')) return;
      const zona = el.closest('header') ? 'Topo' : el.closest('footer') ? 'Rodapé' : '';
      if (!zona) return;
      const nome = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (nome) contar('clique', `${zona}: ${nome}`);
    };
    document.addEventListener('click', clique, true);
    return () => document.removeEventListener('click', clique, true);
  }, []);
  return null;
}

const visto = new Set<string>();
function quandoAparecer(el: Element | null, chave: string, fn: () => void) {
  if (!el || visto.has(chave)) return () => {};
  const io = new IntersectionObserver((es) => {
    if (es.some((x) => x.isIntersecting)) { visto.add(chave); fn(); io.disconnect(); }
  }, { threshold: 0.5 });
  io.observe(el);
  return () => io.disconnect();
}

const Seta = ({ dir }: { dir: -1 | 1 }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={dir < 0 ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'} />
  </svg>
);

/** Slide dos banners: um por vez, troca sozinho, setas para passar. Proporção 728 × 90. */
export function BannerSlide({ banner, lugar, estilo }: { banner: PublicidadeSite['banner']; lugar: string; estilo?: React.CSSProperties }) {
  const itens = banner.itens;
  const [i, setI] = useState(0);
  const [pausa, setPausa] = useState(false);
  const caixa = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const atual = itens[i % Math.max(1, itens.length)];

  useEffect(() => {
    if (itens.length < 2 || pausa) return;
    const id = setTimeout(() => setI((x) => (x + 1) % itens.length), banner.tempo);
    return () => clearTimeout(id);
  }, [i, itens.length, pausa, banner.tempo]);

  useEffect(() => {
    if (!atual) return;
    return quandoAparecer(caixa.current, `${pathname}|${lugar}|${atual.id}`, () => contar('banner_view', String(atual.id)));
  }, [atual, pathname, lugar]);

  if (!atual) return null;
  const passar = (d: number) => setI((x) => (x + d + itens.length) % itens.length);
  const botao: React.CSSProperties = {
    position: 'absolute', top: '50%', transform: 'translateY(-50%)', width: 28, height: 28, borderRadius: 999, border: 0,
    background: 'rgba(8,8,8,.55)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', padding: 0,
  };
  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={atual.imagem} alt={atual.nome || 'Publicidade'} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
  );
  return (
    <div
      ref={caixa}
      data-pub="banner"
      onMouseEnter={() => setPausa(true)}
      onMouseLeave={() => setPausa(false)}
      style={{
        position: 'relative', flex: 1, minWidth: 0, width: '100%', maxWidth: banner.tamanho === 'pequeno' ? 728 : undefined,
        margin: banner.tamanho === 'pequeno' ? '0 auto' : undefined, aspectRatio: '728 / 90', overflow: 'hidden', borderRadius: 'var(--r-sm)', background: '#f2f2f2', ...estilo,
      }}
    >
      {atual.link ? (
        <a href={atual.link} target={atual.novaAba ? '_blank' : undefined} rel="noopener sponsored" onClick={() => contar('banner_click', String(atual.id))} style={{ display: 'block', width: '100%', height: '100%' }}>
          {img}
        </a>
      ) : img}
      {itens.length > 1 && (
        <>
          <button type="button" aria-label="Banner anterior" onClick={() => passar(-1)} style={{ ...botao, left: 6 }}><Seta dir={-1} /></button>
          <button type="button" aria-label="Próximo banner" onClick={() => passar(1)} style={{ ...botao, right: 6 }}><Seta dir={1} /></button>
        </>
      )}
    </div>
  );
}

/** Faixa de plantão embaixo do cabeçalho: um alerta por vez, a cada 6 s. Só aparece com plantão ligado. */
export function PlantaoBar({ itens }: { itens: { titulo: string }[] }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (itens.length < 2) return;
    const id = setInterval(() => setI((x) => (x + 1) % itens.length), 6000);
    return () => clearInterval(id);
  }, [itens.length]);
  if (!itens.length) return null;
  return (
    <div role="status" aria-live="polite" style={{ background: '#080808', color: '#fff' }}>
      <div className="gz-container" style={{ maxWidth: 1240, margin: '0 auto', padding: '9px 32px', display: 'flex', alignItems: 'center', gap: 12, minHeight: 40 }}>
        <span style={{ flexShrink: 0, background: '#D8070C', color: '#fff', fontSize: 12, fontWeight: 700, letterSpacing: '0.6px', padding: '3px 8px', borderRadius: 4 }}>PLANTÃO</span>
        <span key={i} className="gz-hero-fade" style={{ fontSize: 14.5, fontWeight: 500, lineHeight: 1.35, minWidth: 0 }}>{itens[i % itens.length].titulo}</span>
      </div>
    </div>
  );
}

/** Pop-up: um por vez, depois de X segundos, respeitando frequência e onde aparece. */
export function Popup({ popup }: { popup: PublicidadeSite['popup'] }) {
  const pathname = usePathname();
  const [aberto, setAberto] = useState(false);

  useEffect(() => {
    if (!popup || pathname.startsWith('/admin')) return;
    if (popup.onde === 'inicio' && pathname !== '/') return;
    if (popup.onde === 'materias' && !pathname.startsWith('/noticia/')) return;
    const k = popup.chave;
    try {
      if (popup.frequencia === 'uma_vez' && localStorage.getItem(k)) return;
      if (popup.frequencia === 'dia' && localStorage.getItem(k) === new Date().toDateString()) return;
      if (popup.frequencia === 'visita' && sessionStorage.getItem(k)) return;
    } catch { /* navegador sem storage: mostra */ }
    const id = setTimeout(() => {
      setAberto(true);
      contar('popup_view', String(popup.id));
      try {
        if (popup.frequencia === 'uma_vez') localStorage.setItem(k, '1');
        if (popup.frequencia === 'dia') localStorage.setItem(k, new Date().toDateString());
        if (popup.frequencia === 'visita') sessionStorage.setItem(k, '1');
      } catch { /* ok */ }
    }, Math.max(0, popup.atraso) * 1000);
    return () => clearTimeout(id);
    // só na primeira página da visita em que ele cabe
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [popup?.chave]);

  useEffect(() => {
    if (!aberto) return;
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') fechar(); };
    document.addEventListener('keydown', tecla);
    return () => document.removeEventListener('keydown', tecla);
  });

  if (!popup || !aberto) return null;
  function fechar() {
    setAberto(false);
    contar('popup_close', String(popup!.id));
  }
  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={popup.imagem} alt={popup.nome || 'Publicidade'} style={{ display: 'block', maxWidth: '100%', maxHeight: 'calc(100vh - 120px)', width: 'auto', height: 'auto', borderRadius: 8 }} />
  );
  return (
    <div data-pub="popup" role="dialog" aria-modal="true" aria-label="Publicidade" onClick={(e) => { if (e.target === e.currentTarget) fechar(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(8,8,8,.62)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div style={{ position: 'relative', maxWidth: 1100, width: 'auto' }}>
        <button type="button" aria-label="Fechar" onClick={fechar}
          style={{ position: 'absolute', top: -14, right: -14, width: 36, height: 36, borderRadius: 999, border: 0, background: '#fff', color: '#080808', boxShadow: '0 4px 14px rgba(0,0,0,.3)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1 }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
        {popup.link ? (
          <a href={popup.link} target={popup.novaAba ? '_blank' : undefined} rel="noopener sponsored" onClick={() => { contar('popup_click', String(popup.id)); setAberto(false); }}>{img}</a>
        ) : img}
      </div>
    </div>
  );
}
