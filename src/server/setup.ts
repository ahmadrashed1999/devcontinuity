import { getSetting, prisma, setSetting } from './db';
import { serverMode } from './config';
import { oidcConfigured } from './auth/oidc';
import { smtpConfigured } from './auth/magic';
import { getFeatures } from './features';

export const SETUP_KEYS = {
  companyName: 'companyName',
  signInMethod: 'signInMethod',
  setupCompletedAt: 'setupCompletedAt',
} as const;

export type SignInMethod = 'alb' | 'oidc' | 'magic';
export const SIGN_IN_METHODS: SignInMethod[] = ['alb', 'oidc', 'magic'];

export interface SignInStatus {
  alb: boolean;
  oidc: boolean;
  magicLink: boolean;
}

export function signInStatus(): SignInStatus {
  return {
    alb: !!process.env.DEVCONTINUITY_ALB_ARN?.trim(),
    oidc: oidcConfigured(),
    magicLink: smtpConfigured(),
  };
}

export function signInMethodConfigured(method: SignInMethod, status = signInStatus()): boolean {
  if (method === 'alb') return status.alb;
  if (method === 'oidc') return status.oidc;
  return status.magicLink;
}

export function isSignInMethod(v: unknown): v is SignInMethod {
  return typeof v === 'string' && (SIGN_IN_METHODS as string[]).includes(v);
}

export async function getCompanyName(): Promise<string> {
  const v = await getSetting<string>(SETUP_KEYS.companyName, '');
  return typeof v === 'string' ? v : '';
}

export interface SetupState {
  mode: 'personal' | 'server';
  companyName: string;
  signInMethod: string;
  setupCompletedAt: string | null;
  signIn: SignInStatus;
  publicUrl: string;
  org: { aiOrg: boolean; departments: number; roles: number; people: number };
}

export async function getSetupState(): Promise<SetupState> {
  const db = prisma();
  const [companyName, signInMethod, setupCompletedAt, features, departments, roles, people] = await Promise.all([
    getSetting<string>(SETUP_KEYS.companyName, ''),
    getSetting<string>(SETUP_KEYS.signInMethod, ''),
    getSetting<string | null>(SETUP_KEYS.setupCompletedAt, null),
    getFeatures(),
    db.department.count(),
    db.role.count(),
    db.user.count(),
  ]);
  return {
    mode: serverMode() ? 'server' : 'personal',
    companyName: typeof companyName === 'string' ? companyName : '',
    signInMethod: typeof signInMethod === 'string' ? signInMethod : '',
    setupCompletedAt: typeof setupCompletedAt === 'string' ? setupCompletedAt : null,
    signIn: signInStatus(),
    publicUrl: process.env.DEVCONTINUITY_PUBLIC_URL?.trim() ?? '',
    org: { aiOrg: features.aiOrg, departments, roles, people },
  };
}

export async function updateSetup(input: { companyName?: unknown; signInMethod?: unknown; complete?: unknown }): Promise<SetupState> {
  if (input.companyName !== undefined) {
    if (typeof input.companyName !== 'string') throw Object.assign(new Error('Company name must be text.'), { status: 400 });
    const name = input.companyName.trim().slice(0, 120);
    await setSetting(SETUP_KEYS.companyName, name);
  }
  if (input.signInMethod !== undefined) {
    if (typeof input.signInMethod !== 'string') throw Object.assign(new Error('Invalid sign-in method.'), { status: 400 });
    const method = input.signInMethod.trim();
    if (method) {
      if (!serverMode()) throw Object.assign(new Error('Sign-in methods apply to server mode only.'), { status: 400 });
      if (!isSignInMethod(method)) throw Object.assign(new Error('Invalid sign-in method.'), { status: 400 });
      if (!signInMethodConfigured(method)) throw Object.assign(new Error('That sign-in method is not configured in the environment yet.'), { status: 400 });
      await setSetting(SETUP_KEYS.signInMethod, method);
    } else {
      await setSetting(SETUP_KEYS.signInMethod, '');
    }
  }
  if (input.complete !== undefined) {
    if (typeof input.complete !== 'boolean') throw Object.assign(new Error('complete must be true or false.'), { status: 400 });
    if (input.complete) {
      const state = await getSetupState();
      if (!state.companyName) throw Object.assign(new Error('Enter the company name before completing setup.'), { status: 400 });
      await setSetting(SETUP_KEYS.setupCompletedAt, new Date().toISOString());
    } else {
      await setSetting(SETUP_KEYS.setupCompletedAt, null);
    }
  }
  return getSetupState();
}
