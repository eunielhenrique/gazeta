import { prisma } from './db';
import { classify } from './classifier';
import { slugify, readTimeMin, excerptFrom, cleanSubject, cleanEmailBody } from './format';
import { isAllowedSender, isBlockedSender } from './sender-policy';
import type { Attachment } from './ingest-types';

/**
 * Núcleo da automação: recebe um e-mail cru da SECOM e executa
 * ingestão → classificação → decisão de publicação, gravando
 * ingest_email, classification e (quando aplicável) post.
 *
 * Idempotente por Message-ID. Retorna o que aconteceu para o chamador
 * (webhook, poller IMAP ou seed) reportar.
 */

export type RawEmail = {
  messageId: string;
  fromAddr: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  attachments?: Attachment[];
  rawHeaders?: Record<string, string>;
  receivedAt?: Date;
};

export type IngestOutcome = {
  status: 'created' | 'duplicate' | 'rejected';
  emailId?: string;
  postId?: string;
  postSlug?: string;
  action?: 'publish' | 'review' | 'discard';
  editoria?: string;
  regiao?: string;
  score?: number;
  reason?: string;
};

async function uniqueSlug(base: string): Promise<string> {
  let slug = base || 'noticia';
  let i = 2;
  while (await prisma.post.findUnique({ where: { slug } })) {
    slug = `${base}-${i++}`;
  }
  return slug;
}

export async function ingestEmail(raw: RawEmail): Promise<IngestOutcome> {
  // 1. Blocklist vence a allowlist: remetente bloqueado não gera post nem log.
  if (isBlockedSender(raw.fromAddr)) {
    return { status: 'rejected', reason: 'sender-blocked' };
  }
  if (!isAllowedSender(raw.fromAddr)) {
    return { status: 'rejected', reason: 'sender-not-allowed' };
  }

  // 2. Idempotência por Message-ID. E-mail já com post (ou descartado) é
  // duplicata. E-mail gravado SEM post é uma tentativa anterior que caiu no
  // meio (container reiniciado, timeout do encaminhador): retoma do ponto em
  // que parou em vez de responder "duplicata" e perder a matéria para sempre.
  const existing = await prisma.ingestEmail.findUnique({
    where: { messageId: raw.messageId },
    include: { post: true },
  });
  if (existing && (existing.post || existing.status === 'discarded')) {
    return { status: 'duplicate', emailId: existing.id, postId: existing.post?.id, postSlug: existing.post?.slug };
  }

  // 3. Classifica
  const result = classify({ subject: raw.subject, body: raw.bodyText });
  const { decision } = result;

  // 4. Registra e-mail (auditoria) — ou reaproveita o registro da tentativa anterior
  const email =
    existing ??
    (await prisma.ingestEmail.create({
      data: {
        messageId: raw.messageId,
        fromAddr: raw.fromAddr,
        subject: raw.subject,
        bodyText: raw.bodyText,
        bodyHtml: raw.bodyHtml ?? null,
        attachments: (raw.attachments ?? []) as object[],
        rawHeaders: raw.rawHeaders ?? {},
        status: decision.emailStatus,
        receivedAt: raw.receivedAt ?? new Date(),
      },
    }));
  if (existing) {
    await prisma.ingestEmail.update({
      where: { id: existing.id },
      data: { attachments: (raw.attachments ?? []) as object[], status: decision.emailStatus, error: null },
    });
  }

  // 5. Registra classificação (explicável)
  const classification = {
    editoriaSlug: result.editoria,
    regiaoSlug: result.regiao,
    score: result.score,
    scores: result.scores,
    matchedTerms: result.matched,
    taxonomiaVersao: result.taxonomiaVersao,
    method: 'rules' as const,
  };
  await prisma.classification.upsert({
    where: { emailId: email.id },
    create: { emailId: email.id, ...classification },
    update: classification,
  });

  // 6. Descarte: não gera post publicável, fica só o log
  if (decision.action === 'discard') {
    return {
      status: 'created',
      emailId: email.id,
      action: 'discard',
      editoria: result.editoria,
      regiao: result.regiao,
      score: result.score,
    };
  }

  // 7. Gera o post (auto-publica ou entra em revisão)
  const title = cleanSubject(raw.subject);
  const cleanBody = cleanEmailBody(raw.bodyText, title);
  const excerpt = excerptFrom(cleanBody);

  // Mesmo release chegando por dois caminhos (filtro automático + encaminhamento
  // manual) tem Message-ID diferente; o título limpo é o dedup que resta.
  const samePost = await prisma.post.findUnique({ where: { slug: slugify(title) } });
  if (samePost) {
    await prisma.ingestEmail.update({ where: { id: email.id }, data: { status: 'discarded' } });
    return { status: 'duplicate', emailId: email.id, postId: samePost.id, postSlug: samePost.slug };
  }

  const slug = await uniqueSlug(slugify(title));
  // Sem foto anexa (nota, comunicado) fica null: a capa de fallback por
  // editoria é resolvida na leitura (lib/cover.ts), na marca de cada domínio.
  const cover = raw.attachments?.find((a) => a.mime?.startsWith('image/'))?.url ?? null;
  // painel > Releases: com a publicação automática desligada, tudo entra como "para revisar"
  const modo = await prisma.config.findUnique({ where: { chave: 'releases' } }).catch(() => null);
  const automatico = (modo?.valor as { automatico?: boolean } | null)?.automatico !== false;
  const willPublish = decision.action === 'publish' && automatico;

  const post = await prisma.post.create({
    data: {
      slug,
      title,
      excerpt,
      body: cleanBody,
      editoriaSlug: result.editoria,
      regiaoSlug: result.regiao,
      coverImageUrl: cover,
      readTimeMin: readTimeMin(cleanBody),
      status: willPublish ? decision.postStatus : decision.postStatus === 'published' ? 'review' : decision.postStatus,
      confidence: result.score,
      emailId: email.id,
      publishedAt: willPublish ? (raw.receivedAt ?? new Date()) : null,
    },
  });

  return {
    status: 'created',
    emailId: email.id,
    postId: post.id,
    postSlug: post.slug,
    action: decision.action,
    editoria: result.editoria,
    regiao: result.regiao,
    score: result.score,
  };
}
