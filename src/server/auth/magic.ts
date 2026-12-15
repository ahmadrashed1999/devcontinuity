import { prisma } from '../db';
import { generateMagicToken, hashToken } from './crypto';
import { allowAutoJoin, ensureUserFromIdentity, isValidEmail, normalizeEmail } from './users';
import { checkRateLimit } from './rate-limit';

export const MAGIC_LINK_TTL_MS = 15 * 60_000;
export const MAGIC_LIMIT_PER_EMAIL = 3;
export const MAGIC_LIMIT_PER_IP = 20;
export const MAGIC_WINDOW_MS = 15 * 60_000;

export function smtpConfigured(): boolean {
  return !!process.env.DEVCONTINUITY_SMTP_HOST?.trim() && !!smtpFrom();
}

export function smtpFrom(): string {
  return process.env.DEVCONTINUITY_SMTP_FROM?.trim() || process.env.DEVCONTINUITY_SMTP_USER?.trim() || '';
}

/** Stores a hashed single-use token valid for 15 minutes; returns the raw token for the email link only. */
export async function issueMagicLink(emailInput: unknown, now = new Date()): Promise<{ token: string; email: string; expiresAt: Date }> {
  const email = normalizeEmail(emailInput);
  if (!isValidEmail(email)) throw Object.assign(new Error('Enter a valid email address.'), { status: 400 });
  const token = generateMagicToken();
  const expiresAt = new Date(now.getTime() + MAGIC_LINK_TTL_MS);
  await prisma().magicLinkToken.create({ data: { tokenHash: hashToken(token), email, expiresAt } });
  return { token, email, expiresAt };
}

export type MagicConsumeResult = { ok: true; email: string } | { ok: false; reason: 'invalid' | 'disabled' | 'not_invited' };

/**
 * Single use: the row is marked used atomically (updateMany with usedAt: null and expiresAt > now).
 * Only an existing active user, or an email allowed to auto-join (admin list / domain / AUTO_JOIN),
 * gets an account; everyone else gets the same "invalid" outcome.
 */
export async function consumeMagicLink(tokenInput: unknown, now = new Date()): Promise<MagicConsumeResult> {
  const token = typeof tokenInput === 'string' ? tokenInput.trim() : '';
  if (!token || token.length > 200) return { ok: false, reason: 'invalid' };
  const db = prisma();
  const row = await db.magicLinkToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || row.usedAt || row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'invalid' };
  const consumed = await db.magicLinkToken.updateMany({
    where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (consumed.count !== 1) return { ok: false, reason: 'invalid' };
  const email = normalizeEmail(row.email);
  const existing = await db.user.findUnique({ where: { email } });
  if (existing && existing.status !== 'active') return { ok: false, reason: 'disabled' };
  if (!existing && !allowAutoJoin(email)) return { ok: false, reason: 'not_invited' };
  return { ok: true, email };
}

/** Resolves the User after a magic link was consumed (creates the account when allowed). */
export async function userForMagicLink(email: string) {
  return ensureUserFromIdentity({ email });
}

export interface MagicRequestResult {
  status: number;
  body: { ok: boolean; error?: string };
  sent: boolean;
}

/**
 * Handles "email me a sign-in link". The response is identical whether or not the email exists.
 * Rate limited per email and per IP (database buckets) to stop mail bombing and enumeration.
 */
export async function requestMagicLink(input: { email: unknown; ip?: string | null; baseUrl: string; send: (msg: { to: string; url: string }) => Promise<void>; now?: Date }): Promise<MagicRequestResult> {
  if (!smtpConfigured()) return { status: 503, body: { ok: false, error: 'Email sign-in is not configured.' }, sent: false };
  const email = normalizeEmail(input.email);
  if (!isValidEmail(email)) return { status: 400, body: { ok: false, error: 'Enter a valid email address.' }, sent: false };
  const now = input.now ?? new Date();
  const ip = (input.ip ?? 'unknown').slice(0, 80);
  const byEmail = await checkRateLimit(`magic:email:${email}`, MAGIC_LIMIT_PER_EMAIL, MAGIC_WINDOW_MS, now);
  const byIp = await checkRateLimit(`magic:ip:${ip}`, MAGIC_LIMIT_PER_IP, MAGIC_WINDOW_MS, now);
  if (!byEmail.allowed || !byIp.allowed) {
    return { status: 429, body: { ok: false, error: 'Too many sign-in emails. Try again later.' }, sent: false };
  }
  const db = prisma();
  const user = await db.user.findUnique({ where: { email } });
  const eligible = user ? user.status === 'active' : allowAutoJoin(email);
  if (!eligible) return { status: 200, body: { ok: true }, sent: false };
  const { token } = await issueMagicLink(email, now);
  const url = new URL('/api/auth/magic/verify', input.baseUrl);
  url.searchParams.set('token', token);
  try {
    await input.send({ to: email, url: url.toString() });
  } catch {
    // A mail server failure must not reveal whether the address has an account; the caller retries.
  }
  return { status: 200, body: { ok: true }, sent: true };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function magicLinkEmail(url: string): { subject: string; text: string; html: string } {
  const safe = escapeHtml(url);
  return {
    subject: 'Sign in to DevContinuity',
    text: `Sign in to DevContinuity with this link (valid for 15 minutes, single use):\n\n${url}\n\nIf you did not ask for this email, ignore it.`,
    html: `<p>Sign in to DevContinuity with this link (valid for 15 minutes, single use):</p><p><a href="${safe}">Sign in to DevContinuity</a></p><p>If you did not ask for this email, ignore it.</p>`,
  };
}

/** Sends one generic email through SMTP (loaded only when configured). */
export async function sendSmtpMessage(msg: { to: string; subject: string; text: string; html?: string }): Promise<void> {
  const host = process.env.DEVCONTINUITY_SMTP_HOST?.trim();
  const from = smtpFrom();
  if (!host || !from) throw new Error('SMTP is not configured.');
  const port = Number(process.env.DEVCONTINUITY_SMTP_PORT) || 587;
  const secure = process.env.DEVCONTINUITY_SMTP_SECURE === '1' || process.env.DEVCONTINUITY_SMTP_SECURE === 'true' || port === 465;
  const user = process.env.DEVCONTINUITY_SMTP_USER?.trim();
  const pass = process.env.DEVCONTINUITY_SMTP_PASS;
  const nodemailer = await import('nodemailer');
  const transport = nodemailer.createTransport({
    host,
    port,
    secure,
    ...(user ? { auth: { user, pass: pass ?? '' } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  await transport.sendMail({ from, to: msg.to, subject: msg.subject, text: msg.text, ...(msg.html ? { html: msg.html } : {}) });
}

/** Sends one sign-in email through SMTP (loaded only when configured). */
export async function sendSmtpMail(msg: { to: string; url: string }): Promise<void> {
  const content = magicLinkEmail(msg.url);
  await sendSmtpMessage({ to: msg.to, ...content });
}
