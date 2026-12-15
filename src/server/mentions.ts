import { prisma } from './db';
import { redactSecrets } from './security/redact';

/** Extracts @mention tokens: @email@domain, @localpart, @name-with-dashes (ids too). */
export function mentionTokens(text: string): string[] {
  const out: string[] = [];
  const re = /@([A-Za-z0-9._%+-]+(?:@[A-Za-z0-9.-]+\.[A-Za-z]{2,})?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text ?? ''))) {
    const raw = m[1].replace(/[.,;:!?)]+$/, '').toLowerCase();
    if (raw.length >= 2 && !out.includes(raw)) out.push(raw);
    if (out.length >= 30) break;
  }
  return out;
}

export async function resolveMentionedUsers(text: string, authorUserId?: string | null) {
  const tokens = mentionTokens(text);
  if (!tokens.length) return [];
  const users = await prisma().user.findMany({ where: { status: 'active' }, select: { id: true, email: true, name: true } });
  const seen = new Set<string>();
  const out: { id: string; email: string; name: string }[] = [];
  for (const token of tokens) {
    for (const u of users) {
      if (u.id === authorUserId || seen.has(u.id)) continue;
      const email = u.email.toLowerCase();
      const local = email.split('@')[0];
      const name = u.name.toLowerCase();
      const compact = name.replace(/\s+/g, '');
      const dotted = name.replace(/\s+/g, '.');
      const dashed = name.replace(/\s+/g, '-');
      if (token === email || (email.includes('@') && token === email.split('@')[0]) || token === local || token === u.id.toLowerCase() || token === name || token === compact || token === dotted || token === dashed) {
        seen.add(u.id);
        out.push(u);
        break;
      }
    }
  }
  return out;
}

/** Creates one inbox mention per mentioned active person (never the author). */
export async function recordMentions(input: { text: string; authorUserId?: string | null; threadId?: string | null; messageId?: string | null }): Promise<string[]> {
  const users = await resolveMentionedUsers(input.text, input.authorUserId);
  const snippet = redactSecrets(input.text).replace(/\s+/g, ' ').trim().slice(0, 300);
  const created: string[] = [];
  for (const u of users) {
    await prisma().inboxMention.create({ data: { userId: u.id, threadId: input.threadId ?? null, messageId: input.messageId ?? null, snippet } });
    created.push(u.id);
  }
  return created;
}
