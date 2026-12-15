import { getSetting, prisma, setSetting } from '../db';
import { effectiveCaptureMode, isCaptureMode, type CaptureMode } from './privacy';

export interface CompanyCapturePolicy {
  mode: CaptureMode;
}

export interface EffectiveCapturePolicy {
  companyMode: CaptureMode;
  userMode: CaptureMode | null;
  effectiveMode: CaptureMode;
}

export async function getCompanyCapturePolicy(): Promise<CompanyCapturePolicy> {
  const raw = await getSetting<{ mode?: unknown }>('capturePolicy', { mode: 'full' });
  return { mode: isCaptureMode(raw?.mode) ? raw.mode : 'full' };
}

export async function setCompanyCapturePolicy(mode: unknown): Promise<CompanyCapturePolicy> {
  if (!isCaptureMode(mode)) throw Object.assign(new Error('mode must be summaries or full.'), { status: 400 });
  await setSetting('capturePolicy', { mode });
  return { mode };
}

export async function getEffectiveCapturePolicy(userId?: string | null): Promise<EffectiveCapturePolicy> {
  const companyMode = (await getCompanyCapturePolicy()).mode;
  let userMode: CaptureMode | null = null;
  if (userId) {
    const user = await prisma().user.findUnique({ where: { id: userId }, select: { captureMode: true } });
    if (isCaptureMode(user?.captureMode)) userMode = user.captureMode;
  }
  return { companyMode, userMode, effectiveMode: effectiveCaptureMode(companyMode, userMode) };
}

export async function setUserCapturePreference(userId: string, mode: unknown): Promise<EffectiveCapturePolicy> {
  const companyMode = (await getCompanyCapturePolicy()).mode;
  let next: CaptureMode | null;
  if (mode === null || mode === '' || mode === 'inherit') next = null;
  else if (isCaptureMode(mode)) next = mode;
  else throw Object.assign(new Error('mode must be inherit, summaries or full.'), { status: 400 });
  if (next === 'full' && companyMode === 'summaries') throw Object.assign(new Error('Company policy allows summaries only.'), { status: 400 });
  await prisma().user.update({ where: { id: userId }, data: { captureMode: next } });
  return getEffectiveCapturePolicy(userId);
}
