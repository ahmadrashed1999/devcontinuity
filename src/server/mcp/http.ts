import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import { APP_VERSION } from '../config';
import { ingestConnectorRecord } from '../connector/ingest';
import type { Actor } from '../auth/context';
import { callMcpTool, MCP_TOOLS, MCP_TOOL_SCHEMAS } from './tools';

function buildServer(actor: Actor): McpServer {
  const server = new McpServer({ name: 'devcontinuity', version: APP_VERSION }, { capabilities: { tools: {} } });
  for (const def of MCP_TOOLS) {
    const schema = (MCP_TOOL_SCHEMAS as Record<string, z.ZodObject>)[def.name];
    server.registerTool(
      def.name,
      { title: def.name, description: def.description, inputSchema: schema },
      async (args) => {
        try {
          const text = await callMcpTool(def.name, (args ?? {}) as Record<string, unknown>, {
            actor,
            clientAgent: 'mcp-http',
            postLive: async (rec) => {
              await ingestConnectorRecord(actor, { source: rec.source, agent: rec.agent, session: rec.session, cwd: rec.cwd, payload: rec.payload });
            },
          });
          return { content: [{ type: 'text' as const, text }] };
        } catch (e) {
          return { content: [{ type: 'text' as const, text: `Error: ${(e as Error).message}` }], isError: true };
        }
      },
    );
  }
  return server;
}

/** Streamable HTTP MCP endpoint: one handler per request, authenticated by the router's bearer token. */
export async function handleMcpRequest(request: Request, actor: Actor): Promise<Response> {
  const handler = createMcpHandler(() => buildServer(actor), { responseMode: 'json' });
  return handler.fetch(request);
}
