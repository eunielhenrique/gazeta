import { randomBytes } from 'node:crypto';
import { prisma } from '../db';
import { configGravar, configObter } from '../publicidade';
import { ErroPainel, baseDe, type Eu } from './auth';
import { registrar } from './extra';

/**
 * Publicar a arte no Instagram da Gazeta (igual ao JCA). App da Meta em
 * config 'meta_app' {app_id, app_secret, config_id?}; conexão em 'instagram'.
 */
const GRAPH = 'https://graph.facebook.com/v23.0';
type App = { app_id: string; app_secret: string; config_id?: string };
type Conexao = { page_nome: string; token: string; ig_id: string; ig_user: string; quem: string; em: string; caiu?: string };

async function app(): Promise<App | null> {
  const a = await configObter<Partial<App>>('meta_app', {});
  return a.app_id && a.app_secret ? (a as App) : null;
}

async function graph(metodo: 'GET' | 'POST', caminho: string, campos: Record<string, string>) {
  const q = new URLSearchParams(campos);
  const r = await fetch(`${GRAPH}${caminho}${metodo === 'GET' ? '?' + q : ''}`, {
    method: metodo, body: metodo === 'POST' ? q : undefined, signal: AbortSignal.timeout(40_000),
    headers: metodo === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {},
  });
  const j = (await r.json().catch(() => ({}))) as Record<string, any>;
  if (j.error) {
    if (Number(j.error.code) === 190) {
      const c = await configObter<Partial<Conexao>>('instagram', {});
      if (c.ig_id) await configGravar('instagram', { ...c, caiu: new Date().toISOString() });
      throw new ErroPainel('A conexão com o Instagram caiu (senha trocada ou acesso removido). Conecte de novo.');
    }
    throw new ErroPainel('O Instagram recusou: ' + String(j.error.error_user_msg || j.error.message || 'erro desconhecido'));
  }
  return j;
}

const retorno = (req: Request) => `${baseDe(req)}/api/painel/ig-retorno`;

export async function igStatus() {
  const [a, c] = await Promise.all([app(), configObter<Partial<Conexao>>('instagram', {})]);
  return { app: !!a, conta: c.ig_id && !c.caiu ? { usuario: c.ig_user, pagina: c.page_nome, quem: c.quem, em: c.em } : null, caiu: !!c.caiu };
}

export async function igLinkConectar(req: Request, eu: Eu) {
  const a = await app();
  if (!a) throw new ErroPainel('O app da Meta da Gazeta ainda não foi configurado no servidor.');
  const state = randomBytes(16).toString('hex');
  await configGravar('ig_state', { state, ate: Date.now() + 15 * 60_000, quem: eu.nome });
  const q = new URLSearchParams({ client_id: a.app_id, redirect_uri: retorno(req), state, response_type: 'code' });
  if (a.config_id) { q.set('config_id', a.config_id); q.set('prompt', 'login'); }
  else q.set('scope', 'instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement,business_management');
  return { link: `https://www.facebook.com/v23.0/dialog/oauth?${q}` };
}

export async function igConcluir(req: Request, code: string, state: string, eu: Eu) {
  const s = await configObter<{ state?: string; ate?: number; quem?: string }>('ig_state', {});
  await configGravar('ig_state', {});
  if (!s.state || s.state !== state || Date.now() > (s.ate ?? 0)) throw new ErroPainel('Esse link de conexão expirou. Volte ao painel e clique em Conectar de novo.');
  const a = await app();
  if (!a) throw new ErroPainel('O app da Meta não está configurado.');
  const t = await graph('GET', '/oauth/access_token', { client_id: a.app_id, client_secret: a.app_secret, redirect_uri: retorno(req), code });
  let c: Conexao;
  if (a.config_id) {
    const contas = await graph('GET', '/me/assigned_instagram_accounts', { fields: 'id,username', limit: '100', access_token: t.access_token });
    const x = (contas.data || [])[0];
    if (!x) throw new ErroPainel('Nenhuma conta do Instagram foi escolhida na autorização.');
    c = { page_nome: '', token: t.access_token, ig_id: x.id, ig_user: x.username || '', quem: s.quem || eu.nome, em: new Date().toISOString() };
  } else {
    const longo = await graph('GET', '/oauth/access_token', { grant_type: 'fb_exchange_token', client_id: a.app_id, client_secret: a.app_secret, fb_exchange_token: t.access_token });
    const pags = await graph('GET', '/me/accounts', { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: '100', access_token: longo.access_token });
    const achadas = (pags.data || []).filter((p: any) => p.instagram_business_account?.id);
    achadas.sort((x: any, y: any) => Number(!/gazeta/i.test(x.instagram_business_account.username || '')) - Number(!/gazeta/i.test(y.instagram_business_account.username || '')));
    const p = achadas[0];
    if (!p) throw new ErroPainel('Não achei Instagram profissional ligado às páginas autorizadas. O Instagram da Gazeta precisa ser conta Profissional, ligada à Página do Facebook, e essa página precisa ser marcada na autorização.');
    c = { page_nome: p.name, token: p.access_token, ig_id: p.instagram_business_account.id, ig_user: p.instagram_business_account.username || '', quem: s.quem || eu.nome, em: new Date().toISOString() };
  }
  await configGravar('instagram', c);
  await registrar(eu, 'conectou', 'instagram', null, '@' + c.ig_user);
  return c;
}

export async function igDesconectar(eu: Eu) {
  await configGravar('instagram', {});
  await registrar(eu, 'desconectou', 'instagram', null, '');
  return { ok: true };
}

export async function igPublicar(d: Record<string, unknown>, eu: Eu) {
  const c = await configObter<Partial<Conexao>>('instagram', {});
  if (!c.ig_id || !c.token || c.caiu) throw new ErroPainel('Conecte o Instagram da Gazeta antes de publicar.');
  const leg = String(d.legenda ?? '').trim();
  if (!leg) throw new ErroPainel('Escreva ou gere a legenda antes de publicar.');
  if (leg.length > 2200) throw new ErroPainel('A legenda passou de 2.200 caracteres, o limite do Instagram.');
  if ((leg.match(/#[\p{L}\p{N}_]+/gu) || []).length > 30) throw new ErroPainel('O Instagram aceita no máximo 30 hashtags.');
  const m = String(d.imagem ?? '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
  const bin = m ? Buffer.from(m[1], 'base64') : null;
  if (!bin || bin.length < 1000 || bin.length > 8 * 1024 * 1024 || bin[0] !== 0xff || bin[1] !== 0xd8) throw new ErroPainel('A arte não chegou. Tente de novo.');
  const asset = await prisma.mediaAsset.create({ data: { filename: 'instagram.jpg', mime: 'image/jpeg', bytes: new Uint8Array(bin), legenda: 'Arte publicada no Instagram' } });
  const url = `https://gazetadealphaville.com.br/api/media/${asset.id}`;
  const cont = await graph('POST', `/${c.ig_id}/media`, { image_url: url, caption: leg, access_token: c.token });
  for (let i = 0; i < 15; i++) {
    const st = await graph('GET', `/${cont.id}`, { fields: 'status_code', access_token: c.token });
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR') throw new ErroPainel('O Instagram não aceitou a imagem. Tente de novo.');
    await new Promise((r) => setTimeout(r, 2000));
  }
  const pub = await graph('POST', `/${c.ig_id}/media_publish`, { creation_id: cont.id, access_token: c.token });
  let link = '';
  try { link = String((await graph('GET', `/${pub.id}`, { fields: 'permalink', access_token: c.token })).permalink || ''); } catch { /* sem link */ }
  await registrar(eu, 'publicou no Instagram', 'instagram', String(d.postId || ''), link);
  return { ok: true, link };
}
