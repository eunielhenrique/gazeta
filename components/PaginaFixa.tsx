import { bodyParagraphs } from '@/lib/format';

/** Página institucional escrita no painel (Páginas fixas): título + parágrafos. Linha que começa com "## " vira subtítulo. */
export default function PaginaFixa({ rotulo, titulo, corpo }: { rotulo: string; titulo: string; corpo: string }) {
  return (
    <section className="gz-container" style={{ maxWidth: 820, margin: '0 auto', padding: '64px 32px 80px' }}>
      <span style={{ display: 'block', fontSize: 15, fontWeight: 500, letterSpacing: '1.5px', textTransform: 'uppercase', color: 'var(--body-mid)', marginBottom: 16 }}>{rotulo}</span>
      <h1 className="gz-d-section" style={{ fontSize: 44.8, fontWeight: 600, lineHeight: '46.6px', letterSpacing: '-0.8px', color: 'var(--ink)' }}>{titulo}</h1>
      <div style={{ marginTop: 28, display: 'flex', flexDirection: 'column', gap: 20 }}>
        {bodyParagraphs(corpo).map((p, i) =>
          p.startsWith('## ') ? (
            <h2 key={i} style={{ fontSize: 24, fontWeight: 600, letterSpacing: '-0.4px', color: 'var(--ink)', marginTop: 16 }}>{p.slice(3)}</h2>
          ) : (
            <p key={i} style={{ fontSize: 18, fontWeight: 400, lineHeight: '30px', letterSpacing: '-0.16px', color: 'var(--body)', whiteSpace: 'pre-line' }}>{p}</p>
          ),
        )}
      </div>
    </section>
  );
}
