import { createSign } from 'node:crypto';
import { configGravar, configObter } from '../publicidade';
import { ErroPainel } from './auth';

/**
 * Google Analytics na tela Números. A leitura usa uma conta de serviço
 * (o "e-mail robô", config 'ga_conta') que o dono do GA adiciona como
 * Leitor; o painel acha a propriedade sozinho e guarda os números em cache
 * por 1 hora (config 'ga_cache'). Config 'ga' = { medicao, propriedade, nome }.
 */

type Conta = { client_email: string; private_key: string };
export type CfgGA = { medicao?: string; propriedade?: string; nome?: string };
type Linha = { nome: string; n: number };
type Periodo = {
  totais: { usuarios: number; novos: number; sessoes: number; views: number; duracao: number };
  paginas: { caminho: string; titulo: string; views: number; usuarios: number }[];
  origens: Linha[]; cidades: Linha[]; aparelhos: Linha[];
};
type Cache = { propriedade?: string; atualizado?: string; periodos?: Record<string, Periodo>; erro?: string };

const ESCOPO = 'https://www.googleapis.com/auth/analytics.readonly';
let tokenCache: { token: string; ate: number } | null = null;

async function conta(): Promise<Conta | null> {
  const c = await configObter<Partial<Conta>>('ga_conta', {});
  return c.client_email && c.private_key ? (c as Conta) : null;
}

/** Conta Google de quem administra o GA (OAuth, só leitura): dispensa adicionar o robô como Leitor. */
type OAuth = { client_id: string; client_secret: string; refresh_token: string; email?: string };
async function oauth(): Promise<OAuth | null> {
  const o = await configObter<Partial<OAuth>>('ga_oauth', {});
  return o.client_id && o.client_secret && o.refresh_token ? (o as OAuth) : null;
}

async function token(): Promise<string> {
  if (tokenCache && tokenCache.ate > Date.now() + 60_000) return tokenCache.token;
  const o = await oauth();
  if (o) {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: o.client_id, client_secret: o.client_secret, refresh_token: o.refresh_token, grant_type: 'refresh_token' }),
      signal: AbortSignal.timeout(15_000),
    });
    const j = (await r.json()) as { access_token?: string; expires_in?: number; error?: string };
    if (!j.access_token) throw new ErroPainel('A autorização da conta Google expirou: ' + (j.error || r.status));
    tokenCache = { token: j.access_token, ate: Date.now() + (j.expires_in || 3600) * 1000 };
    return j.access_token;
  }
  const c = await conta();
  if (!c) throw new ErroPainel('sem_chave');
  const agora = Math.floor(Date.now() / 1000);
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const corpo = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: c.client_email, scope: ESCOPO, aud: 'https://oauth2.googleapis.com/token', iat: agora, exp: agora + 3600 })}`;
  const assinatura = createSign('RSA-SHA256').update(corpo).sign(c.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${corpo}.${assinatura}` }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = (await r.json()) as { access_token?: string; expires_in?: number; error?: string };
  if (!j.access_token) throw new ErroPainel('Google recusou a chave do painel: ' + (j.error || r.status));
  tokenCache = { token: j.access_token, ate: Date.now() + (j.expires_in || 3600) * 1000 };
  return j.access_token;
}

async function google<T>(url: string, corpo?: unknown): Promise<T> {
  const r = await fetch(url, {
    method: corpo ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${await token()}`, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
    signal: AbortSignal.timeout(25_000),
  });
  const j = (await r.json()) as T & { error?: { message?: string; status?: string } };
  if (!r.ok) throw new ErroPainel(j.error?.status === 'PERMISSION_DENIED' ? 'sem_acesso' : (j.error?.message || `erro ${r.status}`).slice(0, 200));
  return j;
}

export async function gaEstado() {
  const [cfg, c, o, cache] = await Promise.all([configObter<CfgGA>('ga', {}), conta(), oauth(), configObter<Cache>('ga_cache', {})]);
  const google = o?.email ? o.email.replace(/^(.{2}).*@/, '$1***@') : o ? 'conta Google' : '';
  return { cfg, robo: o ? '' : c?.client_email || '', google, cache };
}

export async function gaSalvarMedicao(medicao: unknown) {
  const m = String(medicao || '').trim().toUpperCase();
  if (m && !/^(G|GT|GTM)-[A-Z0-9]{4,16}$/.test(m)) throw new ErroPainel('O código tem o formato G-XXXXXXXXXX ou GTM-XXXXXXX (está em Administrador > Fluxos de dados > Instruções de inclusão de tag).');
  const cfg = await configObter<CfgGA>('ga', {});
  await configGravar('ga', { ...cfg, medicao: m || undefined });
  return { medicao: m };
}

/** Lista as propriedades que o robô já consegue ler. */
export async function gaPropriedades() {
  type R = { accountSummaries?: { displayName?: string; propertySummaries?: { property: string; displayName: string }[] }[] };
  const j = await google<R>('https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200');
  const props = (j.accountSummaries || []).flatMap((a) => (a.propertySummaries || []).map((p) => ({ id: p.property, nome: p.displayName, conta: a.displayName || '' })));
  return { propriedades: props };
}

export async function gaEscolher(id: unknown) {
  const { propriedades } = await gaPropriedades();
  const p = propriedades.find((x) => x.id === id);
  if (!p) throw new ErroPainel('O robô do painel não tem acesso a essa propriedade.');
  const cfg = await configObter<CfgGA>('ga', {});
  await configGravar('ga', { ...cfg, propriedade: p.id, nome: p.nome });
  await configGravar('ga_cache', {});
  return { ok: true };
}

export async function gaDesconectar() {
  const cfg = await configObter<CfgGA>('ga', {});
  await configGravar('ga', { medicao: cfg.medicao });
  await configGravar('ga_cache', {});
  return { ok: true };
}

type Rel = { rows?: { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] }[] };

async function periodo(prop: string, dias: number): Promise<Periodo> {
  const datas = [{ startDate: dias === 1 ? 'today' : `${dias - 1}daysAgo`, endDate: 'today' }];
  const rel = (dims: string[], mets: string[], limit: number, ordem?: string) => ({
    dateRanges: datas, dimensions: dims.map((name) => ({ name })), metrics: mets.map((name) => ({ name })), limit,
    ...(ordem ? { orderBys: [{ metric: { metricName: ordem }, desc: true }] } : {}),
  });
  const j = await google<{ reports?: Rel[] }>(`https://analyticsdata.googleapis.com/v1beta/${prop}:batchRunReports`, {
    requests: [
      rel([], ['activeUsers', 'newUsers', 'sessions', 'screenPageViews', 'averageSessionDuration'], 1),
      rel(['pagePath', 'pageTitle'], ['screenPageViews', 'activeUsers'], 15, 'screenPageViews'),
      rel(['sessionDefaultChannelGroup'], ['sessions'], 10, 'sessions'),
      rel(['city'], ['activeUsers'], 10, 'activeUsers'),
      rel(['deviceCategory'], ['activeUsers'], 5, 'activeUsers'),
    ],
  });
  const [t, pg, or, ci, ap] = j.reports || [];
  const num = (v?: string) => Number(v || 0);
  const tv = t?.rows?.[0]?.metricValues || [];
  const lista = (r?: Rel): Linha[] => (r?.rows || []).map((x) => ({ nome: x.dimensionValues?.[0]?.value || '', n: num(x.metricValues?.[0]?.value) }));
  return {
    totais: { usuarios: num(tv[0]?.value), novos: num(tv[1]?.value), sessoes: num(tv[2]?.value), views: num(tv[3]?.value), duracao: num(tv[4]?.value) },
    paginas: (pg?.rows || []).map((x) => ({ caminho: x.dimensionValues?.[0]?.value || '', titulo: x.dimensionValues?.[1]?.value || '', views: num(x.metricValues?.[0]?.value), usuarios: num(x.metricValues?.[1]?.value) })),
    origens: lista(or), cidades: lista(ci), aparelhos: lista(ap),
  };
}

/** Números do GA para a tela, atualizando o cache se tiver mais de 1 hora. */
export async function gaNumeros() {
  const { cfg, robo, google, cache } = await gaEstado();
  const base = { medicao: cfg.medicao || '', propriedade: cfg.propriedade || '', nome: cfg.nome || '', conta: robo };
  if (!robo && !google) return { ...base, erro: 'sem_chave' };
  if (!cfg.propriedade) return { ...base, erro: 'sem_propriedade' };
  const fresco = cache.propriedade === cfg.propriedade && cache.atualizado && Date.now() - new Date(cache.atualizado).getTime() < 3600_000;
  if (fresco && cache.periodos) return { ...base, atualizado: cache.atualizado, periodos: cache.periodos, erro: cache.erro };
  try {
    const periodos: Record<string, Periodo> = {};
    for (const d of [1, 7, 30, 90]) periodos[String(d)] = await periodo(cfg.propriedade, d);
    const novo: Cache = { propriedade: cfg.propriedade, atualizado: new Date().toISOString(), periodos };
    await configGravar('ga_cache', novo);
    return { ...base, atualizado: novo.atualizado, periodos };
  } catch (e) {
    const erro = e instanceof Error ? e.message : 'erro';
    if (cache.propriedade === cfg.propriedade && cache.periodos) {
      await configGravar('ga_cache', { ...cache, erro });
      return { ...base, atualizado: cache.atualizado, periodos: cache.periodos, erro };
    }
    return { ...base, erro };
  }
}
