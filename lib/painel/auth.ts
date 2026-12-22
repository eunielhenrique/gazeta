import { createHash, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { prisma } from '../db';
import { emailAtivo, emailCodigo, emailRedefinir, emailSenhaTrocada } from './email';

/**
 * Login do painel /admin, no padrão de hoje:
 *  1. e-mail (ou usuário) + senha;
 *  2. código de 6 dígitos por e-mail (pulado em aparelho de confiança, 30 dias);
 *  3. "esqueci minha senha" com link de uso único (30 min);
 *  4. aviso por e-mail quando a senha muda (e todos os aparelhos saem).
 * Senha com scrypt; sessão por cookie httpOnly (no banco só o hash); CSRF no header X-CSRF.
 */

const scrypt = promisify(scryptCb) as (s: string, salt: Buffer, len: number) => Promise<Buffer>;

export const COOKIE = 'gz_painel';
const COOKIE_APARELHO = 'gz_aparelho';
const SESSAO_DIAS = 14;
const APARELHO_DIAS = 30;
const FALHAS_MAX = 8;
const FALHAS_JANELA_MIN = 15;
const CODIGO_MIN = 10;
const CODIGO_TENTATIVAS = 5;
const REENVIO_SEG = 60;
const RESET_MIN = 30;
const SENHA_MIN = 10;

export class ErroPainel extends Error {
  constructor(msg: string, public status = 400, public semSessao = false) {
    super(msg);
  }
}

export async function hashSenha(senha: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(senha, salt, 64);
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}

export async function conferirSenha(senha: string, guardado: string): Promise<boolean> {
  const [alg, s, h] = guardado.split('$');
  if (alg !== 'scrypt' || !s || !h) return false;
  const esperado = Buffer.from(h, 'base64');
  const calc = await scrypt(senha, Buffer.from(s, 'base64'), esperado.length);
  return calc.length === esperado.length && timingSafeEqual(calc, esperado);
}

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const igual = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export function ipDe(req: Request): string {
  const h = req.headers;
  return (h.get('cf-connecting-ip') || h.get('x-real-ip') || (h.get('x-forwarded-for') || '').split(',')[0] || '?').trim().slice(0, 64);
}

function lerCookie(req: Request, nome: string): string {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${nome}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : '';
}

function cookie(nome: string, valor: string, dias: number): string {
  return `${nome}=${valor}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.round(dias * 86400)}`;
}
export const cookieSessao = (token: string, apagar = false) => cookie(COOKIE, apagar ? '' : token, apagar ? 0 : SESSAO_DIAS);
const cookieAparelho = (token: string) => cookie(COOKIE_APARELHO, token, APARELHO_DIAS);

/** e-mail parcialmente escondido para a tela do código: eu***@gmail.com */
export function mascarar(email: string): string {
  const [u, d] = email.split('@');
  return (u.length <= 2 ? u[0] + '*' : u.slice(0, 2) + '***') + '@' + d;
}

export type Papel = 'admin' | 'editor' | 'reporter';
export type Eu = { id: number; usuario: string; nome: string; email: string | null; papel: Papel; csrf: string; sessaoId: string };

export async function sessaoAtual(req: Request): Promise<Eu | null> {
  const token = lerCookie(req, COOKIE);
  if (!token || token.length < 20) return null;
  const s = await prisma.painelSessao.findUnique({ where: { id: sha(token) }, include: { usuario: true } });
  if (!s || s.expiraEm < new Date() || !s.usuario.ativo) return null;
  const papel = (['admin', 'editor', 'reporter'].includes(s.usuario.papel) ? s.usuario.papel : 'reporter') as Papel;
  return { id: s.usuario.id, usuario: s.usuario.usuario, nome: s.usuario.nome, email: s.usuario.email, papel, csrf: s.csrf, sessaoId: s.id };
}

export async function exigirSessao(req: Request, grava: boolean): Promise<Eu> {
  const eu = await sessaoAtual(req);
  if (!eu) throw new ErroPainel('Sua sessão terminou. Entre de novo.', 401, true);
  if (grava && !igual(req.headers.get('x-csrf') || '', eu.csrf)) throw new ErroPainel('Recarregue a página e tente de novo.', 403);
  return eu;
}

async function travaPorIp(req: Request) {
  const ip = ipDe(req);
  const desde = new Date(Date.now() - FALHAS_JANELA_MIN * 60_000);
  const falhas = await prisma.painelLoginFalha.count({ where: { ip, em: { gte: desde } } });
  if (falhas >= FALHAS_MAX) throw new ErroPainel(`Muitas tentativas erradas. Espere ${FALHAS_JANELA_MIN} minutos.`, 429);
  return { ip, falhou: () => prisma.painelLoginFalha.create({ data: { ip } }) };
}

async function abrirSessao(usuarioId: number): Promise<string[]> {
  await prisma.painelSessao.deleteMany({ where: { expiraEm: { lt: new Date() } } });
  const token = randomBytes(32).toString('base64url');
  await prisma.painelSessao.create({
    data: { id: sha(token), usuarioId, csrf: randomBytes(24).toString('base64url'), expiraEm: new Date(Date.now() + SESSAO_DIAS * 86400_000) },
  });
  return [cookieSessao(token)];
}

async function aparelhoDeConfianca(req: Request, usuarioId: number): Promise<boolean> {
  const t = lerCookie(req, COOKIE_APARELHO);
  if (!t || t.length < 20) return false;
  const a = await prisma.painelAparelho.findUnique({ where: { id: sha(t) } });
  return !!a && a.usuarioId === usuarioId && a.expiraEm > new Date();
}

export type ResultadoLogin = { cookies: string[]; resposta: Record<string, unknown> };

/** Passo 1: e-mail/usuário + senha. Pede o código, ou já entra em aparelho de confiança. */
export async function entrar(req: Request, login: string, senha: string): Promise<ResultadoLogin> {
  const trava = await travaPorIp(req);
  const l = login.trim().toLowerCase();
  const u = l.includes('@')
    ? await prisma.painelUsuario.findUnique({ where: { email: l } })
    : await prisma.painelUsuario.findUnique({ where: { usuario: l } });
  const ok = !!u && u.ativo && (await conferirSenha(senha, u.senhaHash));
  if (!ok || !u) {
    await trava.falhou();
    throw new ErroPainel('E-mail ou senha incorretos.', 401);
  }
  await prisma.painelLoginFalha.deleteMany({ where: { ip: trava.ip } });
  // sem e-mail cadastrado (ou envio desligado) não há como mandar código: entra direto
  if (!u.email || !(await emailAtivo()) || (await aparelhoDeConfianca(req, u.id))) {
    return { cookies: await abrirSessao(u.id), resposta: { ok: true } };
  }
  const desafio = randomBytes(32).toString('base64url');
  const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await prisma.painelCodigo.deleteMany({ where: { usuarioId: u.id, tipo: 'login' } });
  await prisma.painelCodigo.create({
    data: { id: sha(desafio), usuarioId: u.id, tipo: 'login', codigoHash: sha(desafio + codigo), expiraEm: new Date(Date.now() + CODIGO_MIN * 60_000) },
  });
  try { await emailCodigo(u.email, u.nome, codigo); } catch (e) {
    console.error('[painel] e-mail do código', e);
    throw new ErroPainel('Não consegui enviar o código por e-mail agora. Tente de novo em instantes.', 503);
  }
  return { cookies: [], resposta: { etapa: 'codigo', desafio, email: mascarar(u.email), reenvio: REENVIO_SEG } };
}

/** Passo 2: código de 6 dígitos. */
export async function entrarCodigo(req: Request, desafio: string, codigo: string, confiar: boolean): Promise<ResultadoLogin> {
  const trava = await travaPorIp(req);
  const c = desafio ? await prisma.painelCodigo.findUnique({ where: { id: sha(desafio) }, include: { usuario: true } }) : null;
  if (!c || c.tipo !== 'login' || c.usadoEm || c.expiraEm < new Date() || !c.usuario.ativo) {
    throw new ErroPainel('O código venceu. Entre de novo para receber outro.', 410);
  }
  if (c.tentativas >= CODIGO_TENTATIVAS) throw new ErroPainel('Muitas tentativas com esse código. Entre de novo para receber outro.', 429);
  const limpo = codigo.replace(/\D/g, '');
  if (!igual(sha(desafio + limpo), c.codigoHash || '')) {
    await prisma.painelCodigo.update({ where: { id: c.id }, data: { tentativas: { increment: 1 } } });
    await trava.falhou();
    const resta = CODIGO_TENTATIVAS - c.tentativas - 1;
    throw new ErroPainel(resta > 0 ? `Código incorreto. ${resta === 1 ? 'Resta 1 tentativa' : `Restam ${resta} tentativas`}.` : 'Código incorreto. Entre de novo para receber outro.', 401);
  }
  await prisma.painelCodigo.update({ where: { id: c.id }, data: { usadoEm: new Date() } });
  const cookies = await abrirSessao(c.usuarioId);
  if (confiar) {
    const t = randomBytes(32).toString('base64url');
    await prisma.painelAparelho.deleteMany({ where: { expiraEm: { lt: new Date() } } });
    await prisma.painelAparelho.create({
      data: { id: sha(t), usuarioId: c.usuarioId, nome: (req.headers.get('user-agent') || '').slice(0, 190), expiraEm: new Date(Date.now() + APARELHO_DIAS * 86400_000) },
    });
    cookies.push(cookieAparelho(t));
  }
  return { cookies, resposta: { ok: true } };
}

/** Reenvia o código (no máximo 1 por minuto); troca o código, mantém o desafio. */
export async function reenviarCodigo(desafio: string) {
  const c = desafio ? await prisma.painelCodigo.findUnique({ where: { id: sha(desafio) }, include: { usuario: true } }) : null;
  if (!c || c.tipo !== 'login' || c.usadoEm || c.expiraEm < new Date() || !c.usuario.email) throw new ErroPainel('O código venceu. Entre de novo.', 410);
  const espera = Math.ceil((c.enviadoEm.getTime() + REENVIO_SEG * 1000 - Date.now()) / 1000);
  if (espera > 0) throw new ErroPainel(`Espere ${espera} segundos para pedir outro código.`, 429);
  const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await prisma.painelCodigo.update({
    where: { id: c.id },
    data: { codigoHash: sha(desafio + codigo), tentativas: 0, enviadoEm: new Date(), expiraEm: new Date(Date.now() + CODIGO_MIN * 60_000) },
  });
  await emailCodigo(c.usuario.email, c.usuario.nome, codigo);
  return { ok: true, reenvio: REENVIO_SEG };
}

/** "Esqueci minha senha": sempre responde igual (não revela se o e-mail existe). */
export async function esqueci(req: Request, email: string) {
  const trava = await travaPorIp(req);
  const e = email.trim().toLowerCase();
  const u = e.includes('@') ? await prisma.painelUsuario.findUnique({ where: { email: e } }) : null;
  if (!u || !u.ativo || !u.email) { await trava.falhou(); return { ok: true }; }
  const recente = await prisma.painelCodigo.findFirst({ where: { usuarioId: u.id, tipo: 'reset', enviadoEm: { gt: new Date(Date.now() - REENVIO_SEG * 1000) } } });
  if (recente) return { ok: true };
  const token = randomBytes(32).toString('base64url');
  await prisma.painelCodigo.deleteMany({ where: { usuarioId: u.id, tipo: 'reset' } });
  await prisma.painelCodigo.create({ data: { id: sha(token), usuarioId: u.id, tipo: 'reset', expiraEm: new Date(Date.now() + RESET_MIN * 60_000) } });
  const base = baseDe(req);
  try { await emailRedefinir(u.email, u.nome, `${base}/admin#redefinir=${token}`); } catch (err) { console.error('[painel] e-mail de nova senha', err); }
  return { ok: true };
}

/** Cria a nova senha pelo link do e-mail. Derruba todas as sessões e aparelhos. */
export async function redefinir(req: Request, token: string, nova: string) {
  const trava = await travaPorIp(req);
  if (nova.length < SENHA_MIN) throw new ErroPainel(`A nova senha precisa ter pelo menos ${SENHA_MIN} caracteres.`);
  const c = token ? await prisma.painelCodigo.findUnique({ where: { id: sha(token) }, include: { usuario: true } }) : null;
  if (!c || !['reset', 'convite'].includes(c.tipo) || c.usadoEm || c.expiraEm < new Date() || !c.usuario.ativo) {
    await trava.falhou();
    throw new ErroPainel('Este link venceu ou já foi usado. Peça outro em "Esqueci minha senha".', 410);
  }
  await prisma.$transaction([
    prisma.painelCodigo.update({ where: { id: c.id }, data: { usadoEm: new Date() } }),
    prisma.painelUsuario.update({ where: { id: c.usuarioId }, data: { senhaHash: await hashSenha(nova) } }),
    prisma.painelSessao.deleteMany({ where: { usuarioId: c.usuarioId } }),
    prisma.painelAparelho.deleteMany({ where: { usuarioId: c.usuarioId } }),
  ]);
  if (c.usuario.email) emailSenhaTrocada(c.usuario.email, c.usuario.nome).catch(() => {});
  return { ok: true };
}

export async function sair(eu: Eu) {
  await prisma.painelSessao.deleteMany({ where: { id: eu.sessaoId } });
}

/** Sai de todos os outros aparelhos (sessões e confiança). */
export async function sairDosOutros(eu: Eu) {
  await prisma.painelSessao.deleteMany({ where: { usuarioId: eu.id, NOT: { id: eu.sessaoId } } });
  await prisma.painelAparelho.deleteMany({ where: { usuarioId: eu.id } });
}

export async function trocarSenha(eu: Eu, atual: string, nova: string) {
  if (nova.length < SENHA_MIN) throw new ErroPainel(`A nova senha precisa ter pelo menos ${SENHA_MIN} caracteres.`);
  const u = await prisma.painelUsuario.findUniqueOrThrow({ where: { id: eu.id } });
  if (!(await conferirSenha(atual, u.senhaHash))) throw new ErroPainel('A senha atual não confere.');
  await prisma.painelUsuario.update({ where: { id: eu.id }, data: { senhaHash: await hashSenha(nova) } });
  await sairDosOutros(eu);
  if (u.email) emailSenhaTrocada(u.email, u.nome).catch(() => {});
}

export function baseDe(req: Request) {
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || 'gazetadealphaville.com.br';
  return /^(gazetadealphaville\.com\.br|aaah\.com\.br|localhost:\d+)$/.test(host) ? `${host.startsWith('localhost') ? 'http' : 'https'}://${host}` : 'https://gazetadealphaville.com.br';
}

/** Convite para a equipe: link de uso único (7 dias) para a pessoa criar a própria senha. */
export async function criarConvite(req: Request, usuarioId: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await prisma.painelCodigo.deleteMany({ where: { usuarioId, tipo: { in: ['reset', 'convite'] } } });
  await prisma.painelCodigo.create({ data: { id: sha(token), usuarioId, tipo: 'convite', expiraEm: new Date(Date.now() + 7 * 24 * 3600_000) } });
  return `${baseDe(req)}/admin#redefinir=${token}`;
}

/** Senha aleatória que ninguém sabe (até a pessoa usar o convite). */
export async function senhaAleatoriaHash() {
  return hashSenha(randomBytes(24).toString('base64url'));
}
