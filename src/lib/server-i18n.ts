import { cookies } from 'next/headers';
import type { Metadata } from 'next';
import { dict, type Dict } from './i18n';

export async function getT() {
  const lang: 'en' | 'ar' = (await cookies()).get('dc_lang')?.value === 'ar' ? 'ar' : 'en';
  return { t: dict(lang), lang };
}

/** Per-page browser title in the current language (WCAG 2.4.2): `export const generateMetadata = pageTitle('sessions');` */
export const pageTitle = (key: keyof Dict) => async (): Promise<Metadata> => {
  const { t } = await getT();
  return { title: `${t[key]} · DevContinuity` };
};
