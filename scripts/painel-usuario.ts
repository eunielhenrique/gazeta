/**
 * Cria (ou redefine a senha de) um usuário do painel /admin.
 *   DATABASE_URL=... npx tsx scripts/painel-usuario.ts <usuario> "<Nome>" <arquivo-da-senha> [e-mail]
 * A senha é gerada aqui e gravada só no arquivo indicado (permissão 600), nunca na tela.
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync, chmodSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { hashSenha } from '../lib/painel/auth';

async function main() {
  const [usuario, nome, arquivo, emailArg] = process.argv.slice(2);
  const email = emailArg ? emailArg.trim().toLowerCase() : undefined;
  if (!usuario || !nome || !arquivo) throw new Error('uso: painel-usuario.ts <usuario> "<Nome>" <arquivo-da-senha>');
  const senha = randomBytes(12).toString('base64url');
  const prisma = new PrismaClient();
  const senhaHash = await hashSenha(senha);
  const u = await prisma.painelUsuario.upsert({
    where: { usuario: usuario.toLowerCase() },
    create: { usuario: usuario.toLowerCase(), nome, senhaHash, email },
    update: { nome, senhaHash, ativo: true, ...(email ? { email } : {}) },
  });
  await prisma.painelSessao.deleteMany({ where: { usuarioId: u.id } });
  writeFileSync(arquivo, `usuario=${u.usuario}\nsenha=${senha}\n`, { mode: 0o600 });
  chmodSync(arquivo, 0o600);
  console.log(`usuário "${u.usuario}" pronto; senha gravada em ${arquivo}`);
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
