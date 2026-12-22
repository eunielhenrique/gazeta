import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { prisma } from '../db';

/**
 * Login do painel /admin: senha com scrypt, sessão por cookie httpOnly
 * (no banco fica só o hash do token) e CSRF no header X-CSRF para toda
 * ação que grava. Mesmo desenho do painel do JCA.
 */

const scrypt = promisify(scryptCb) as (s: string, salt: Buffer, len: number) => Promise<Buffer>;

export const COOKIE = 'gz_painel';
const SESSAO_DIAS = 14;
const FALHAS_MAX = 8;
const FALHAS_JANELA_MIN = 15;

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

export function ipDe(req: Request): string {
  const h = req.headers;
  return (h.get('cf-connecting-ip') || h.get('x-real-ip') || (h.get('x-forwarded-for') || '').split(',')[0] || '?').trim().slice(0, 64);
}

function lerCookie(req: Request): string {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : '';
}

export function cookieSessao(token: string, apagar = false): string {
  const idade = apagar ? 0 : SESSAO_DIAS * 86400;
  return `${COOKIE}=${apagar ? '' : token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${idade}`;
}

export type Eu = { id: number; usuario: string; nome: string; csrf: string; sessaoId: string };

export async function sessaoAtual(req: Request): Promise<Eu | null> {
  const token = lerCookie(req);
  if (!token || token.length < 20) return null;
  const s = await prisma.painelSessao.findUnique({ where: { id: sha(token) }, include: { usuario: true } });
  if (!s || s.expiraEm < new Date() || !s.usuario.ativo) return null;
  return { id: s.usuario.id, usuario: s.usuario.usuario, nome: s.usuario.nome, csrf: s.csrf, sessaoId: s.id };
}

export async function exigirSessao(req: Request, grava: boolean): Promise<Eu> {
  const eu = await sessaoAtual(req);
  if (!eu) throw new ErroPainel('Sua sessão terminou. Entre de novo.', 401, true);
  if (grava) {
    const csrf = req.headers.get('x-csrf') || '';
    const a = Buffer.from(csrf), b = Buffer.from(eu.csrf);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ErroPainel('Recarregue a página e tente de novo.', 403);
  }
  return eu;
}

export async function entrar(req: Request, usuario: string, senha: string): Promise<{ token: string }> {
  const ip = ipDe(req);
  const desde = new Date(Date.now() - FALHAS_JANELA_MIN * 60_000);
  const falhas = await prisma.painelLoginFalha.count({ where: { ip, em: { gte: desde } } });
  if (falhas >= FALHAS_MAX) throw new ErroPainel(`Muitas tentativas erradas. Espere ${FALHAS_JANELA_MIN} minutos.`, 429);
  const u = await prisma.painelUsuario.findUnique({ where: { usuario: usuario.trim().toLowerCase() } });
  const ok = !!u && u.ativo && (await conferirSenha(senha, u.senhaHash));
  if (!ok || !u) {
    await prisma.painelLoginFalha.create({ data: { ip } });
    throw new ErroPainel('Usuário ou senha incorretos.', 401);
  }
  await prisma.painelLoginFalha.deleteMany({ where: { ip } });
  // faxina: sessões vencidas e falhas antigas
  await prisma.painelSessao.deleteMany({ where: { expiraEm: { lt: new Date() } } });
  await prisma.painelLoginFalha.deleteMany({ where: { em: { lt: desde } } });
  const token = randomBytes(32).toString('base64url');
  await prisma.painelSessao.create({
    data: { id: sha(token), usuarioId: u.id, csrf: randomBytes(24).toString('base64url'), expiraEm: new Date(Date.now() + SESSAO_DIAS * 86400_000) },
  });
  return { token };
}

export async function sair(eu: Eu) {
  await prisma.painelSessao.deleteMany({ where: { id: eu.sessaoId } });
}

export async function trocarSenha(eu: Eu, atual: string, nova: string) {
  if (nova.length < 10) throw new ErroPainel('A nova senha precisa ter pelo menos 10 caracteres.');
  const u = await prisma.painelUsuario.findUniqueOrThrow({ where: { id: eu.id } });
  if (!(await conferirSenha(atual, u.senhaHash))) throw new ErroPainel('A senha atual não confere.');
  await prisma.painelUsuario.update({ where: { id: eu.id }, data: { senhaHash: await hashSenha(nova) } });
  // derruba as outras sessões desse usuário
  await prisma.painelSessao.deleteMany({ where: { usuarioId: eu.id, NOT: { id: eu.sessaoId } } });
}
