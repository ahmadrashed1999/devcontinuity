import type { NextRequest } from 'next/server';
import { currentActor } from '../auth/context';
import { handleMcpRequest } from '../mcp/http';
import type { Route } from './routes';

const json = (data: unknown, status = 200) => Response.json(data, { status });

const mcp: Route[2] = async (req: NextRequest) => {
  const actor = currentActor();
  if (!actor || (actor.kind !== 'user' && actor.kind !== 'breakglass')) return json({ error: 'A signed-in user or personal API token is required for MCP.' }, 401);
  return handleMcpRequest(req as unknown as Request, actor);
};

export const mcpRoutes: Route[] = [
  ['POST', 'mcp', mcp, { action: 'mcp' }],
  ['GET', 'mcp', mcp, { action: 'mcp' }],
  ['DELETE', 'mcp', mcp, { action: 'mcp' }],
];
