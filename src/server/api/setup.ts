import type { NextRequest } from 'next/server';
import { audit } from '../audit';
import { getSetupState, updateSetup } from '../setup';
import type { Route } from './routes';

const json = (data: unknown, status = 200) => Response.json(data, { status });
async function body(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const setupRoutes: Route[] = [
  ['GET', 'setup', async () => json(await getSetupState()), { action: 'config' }],
  ['PUT', 'setup', async (req) => {
    const b = await body(req);
    const state = await updateSetup({ companyName: b.companyName, signInMethod: b.signInMethod, complete: b.complete });
    await audit('owner', 'setup.update', null, { companyName: state.companyName, signInMethod: state.signInMethod, completed: !!state.setupCompletedAt });
    return json(state);
  }, { action: 'config' }],
];
