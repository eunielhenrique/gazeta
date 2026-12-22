import { configObter } from '../publicidade';

/**
 * E-mails do painel (código de login, link de nova senha, aviso de senha
 * trocada). Envio pela Resend, configurada na chave 'email' do banco:
 * { key, de } — ex.: de = "Gazeta de Alphaville <painel@gazetadealphaville.com.br>".
 */

type CfgEmail = { key?: string; de?: string };

export async function emailAtivo(): Promise<boolean> {
  const c = await configObter<CfgEmail>('email', {});
  return !!(c.key && c.de);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

function modelo(titulo: string, corpo: string): string {
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#1f2733">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border-radius:12px;border:1px solid #e4e4e7">
<tr><td style="padding:28px 28px 8px"><img src="https://gazetadealphaville.com.br/assets/gazeta/logo-ink.png" alt="Gazeta de Alphaville" height="44" style="display:block;height:44px"></td></tr>
<tr><td style="padding:12px 28px 28px"><h1 style="font-size:19px;margin:0 0 12px;color:#080808">${esc(titulo)}</h1>${corpo}</td></tr>
</table>
<p style="font-size:12px;color:#98a2b3;margin:16px 0 0">Painel de publicação da Gazeta de Alphaville. Se não foi você, ignore este e-mail.</p>
</td></tr></table></body></html>`;
}

async function enviar(para: string, assunto: string, html: string, texto: string) {
  const c = await configObter<CfgEmail>('email', {});
  if (!c.key || !c.de) throw new Error('E-mail do painel não configurado.');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: c.de, to: [para], subject: assunto, html, text: texto }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

export function emailCodigo(para: string, nome: string, codigo: string) {
  const p = `<p style="font-size:15px;line-height:1.5;margin:0 0 16px">Olá, ${esc(nome)}. Use este código para entrar no painel:</p>
<p style="font-size:34px;font-weight:700;letter-spacing:8px;margin:0 0 16px;color:#080808">${codigo}</p>
<p style="font-size:13px;color:#667085;margin:0">Vale por 10 minutos. Ninguém da Gazeta vai pedir esse código.</p>`;
  return enviar(para, `${codigo} é o seu código do painel da Gazeta`, modelo('Código de acesso', p),
    `Seu código para entrar no painel da Gazeta: ${codigo}. Vale por 10 minutos.`);
}

export function emailRedefinir(para: string, nome: string, link: string) {
  const p = `<p style="font-size:15px;line-height:1.5;margin:0 0 20px">Olá, ${esc(nome)}. Recebemos um pedido para criar uma nova senha do painel.</p>
<p style="margin:0 0 20px"><a href="${esc(link)}" style="display:inline-block;background:#080808;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Criar nova senha</a></p>
<p style="font-size:13px;color:#667085;margin:0">O link vale por 30 minutos e só funciona uma vez.</p>`;
  return enviar(para, 'Criar nova senha do painel da Gazeta', modelo('Nova senha', p),
    `Para criar uma nova senha do painel da Gazeta, abra: ${link} (vale 30 minutos, uma vez só).`);
}

export function emailSenhaTrocada(para: string, nome: string) {
  const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
  const p = `<p style="font-size:15px;line-height:1.5;margin:0 0 12px">Olá, ${esc(nome)}. A senha do seu acesso ao painel foi trocada em ${quando}.</p>
<p style="font-size:13px;color:#667085;margin:0">Todos os aparelhos foram desconectados. Se não foi você, use "Esqueci minha senha" na tela de login agora.</p>`;
  return enviar(para, 'A senha do painel da Gazeta foi trocada', modelo('Senha trocada', p),
    `A senha do seu acesso ao painel da Gazeta foi trocada em ${quando}. Se não foi você, use "Esqueci minha senha".`);
}

export function emailConvite(para: string, nome: string, quem: string, papel: string, link: string) {
  const p = `<p style="font-size:15px;line-height:1.5;margin:0 0 20px">Olá, ${esc(nome)}. ${esc(quem)} colocou você na equipe do painel da Gazeta de Alphaville como <b>${esc(papel)}</b>.</p>
<p style="margin:0 0 20px"><a href="${esc(link)}" style="display:inline-block;background:#080808;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Criar minha senha</a></p>
<p style="font-size:13px;color:#667085;margin:0">O link vale por 7 dias e só funciona uma vez. Depois, entre em gazetadealphaville.com.br/admin com este e-mail.</p>`;
  return enviar(para, 'Seu acesso ao painel da Gazeta de Alphaville', modelo('Bem-vindo à equipe', p),
    `${quem} colocou você na equipe do painel da Gazeta como ${papel}. Crie sua senha em: ${link} (vale 7 dias).`);
}

/** Newsletter: envia em lotes de até 100 (API batch da Resend). Devolve quantos foram. */
export async function enviarNewsletter(itens: { para: string; assunto: string; html: string; texto: string; sair: string }[]) {
  const c = await configObter<CfgEmail>('email', {});
  if (!c.key || !c.de) throw new Error('E-mail do site não configurado.');
  const de = c.de.replace(/<[^>]+>/, '<newsletter@gazetadealphaville.com.br>');
  let enviados = 0;
  for (let i = 0; i < itens.length; i += 100) {
    const lote = itens.slice(i, i + 100).map((x) => ({
      from: de, to: [x.para], subject: x.assunto, html: x.html, text: x.texto,
      headers: { 'List-Unsubscribe': `<${x.sair}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    }));
    const r = await fetch('https://api.resend.com/emails/batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(lote),
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) throw new Error(`Parou depois de ${enviados} envios: ${(await r.text()).slice(0, 200)}`);
    enviados += lote.length;
  }
  return enviados;
}
