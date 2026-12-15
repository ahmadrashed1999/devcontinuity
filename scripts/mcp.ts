#!/usr/bin/env node
/**
 * DevContinuity MCP server (stdio). Lets any MCP-capable agent (Claude Code, OpenCode, Codex,
 * Cursor, Antigravity, Windsurf, Gemini CLI) pull project context directly: list projects, find
 * sessions, search history and get a ready-made continuation briefing. It also lets agents log
 * what they did (log_summary / log_event) into DevContinuity's live capture. It never modifies
 * projects or the agents' own transcripts.
 *
 * Register it with "npm run dc -- connect <agent>" (or the Connected agents page).
 * The tool logic is shared with the company HTTP MCP server in src/server/mcp/tools.ts.
 */
import './_env';
import readline from 'node:readline';
import { ensureDb } from '../src/server/db';
import { callMcpTool, MCP_TOOLS } from '../src/server/mcp/tools';
import { readConnectorConfig } from '../src/server/connector/config';
import { forwardRecordToServer } from '../src/server/connector/forward';

/** Set from the MCP initialize handshake (clientInfo.name), so log calls know which agent is talking. */
let clientAgent = 'unknown';
const startedAt = new Date().toISOString().replace(/[:.]/g, '-');
const defaultSession = () => `mcp-${startedAt}`;

const log = (...a: unknown[]) => process.stderr.write(`[devcontinuity-mcp] ${a.join(' ')}\n`);
const send = (msg: unknown) => process.stdout.write(`${JSON.stringify(msg)}\n`);

const TOOLS = MCP_TOOLS;

async function call(name: string, a: Record<string, unknown>): Promise<string> {
  const connector = readConnectorConfig();
  return callMcpTool(name, a, {
    clientAgent,
    defaultSession: defaultSession(),
    ...(connector
      ? {
          postLive: async (rec) => {
            const sent = await forwardRecordToServer({ source: rec.source, agent: rec.agent, session: rec.session, cwd: rec.cwd, payload: rec.payload }, connector);
            if (!sent) return; // private project: stayed on this machine
          },
        }
      : {}),
  });
}

/** MCP client names → DevContinuity agent ids. */
function clientName(n: string): string {
  const s = n.toLowerCase();
  if (s.includes('claude')) return 'claude-code';
  if (s.includes('codex')) return 'codex';
  if (s.includes('antigravity')) return 'antigravity';
  if (s.includes('gemini')) return 'gemini-cli';
  if (s.includes('cursor')) return 'cursor';
  if (s.includes('windsurf') || s.includes('cascade') || s.includes('codeium')) return 'windsurf';
  if (s.includes('opencode')) return 'opencode';
  if (s.includes('copilot') || s.includes('visual studio code') || s === 'vscode') return 'copilot';
  return s.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unknown';
}

async function handle(msg: { id?: number | string; method?: string; params?: Record<string, unknown> }) {
  const { id, method, params = {} } = msg;
  if (id === undefined) return; // notification
  try {
    if (method === 'initialize') {
      const info = params.clientInfo as { name?: string } | undefined;
      if (info?.name) clientAgent = clientName(info.name);
    }
    if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: (params.protocolVersion as string) ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'devcontinuity', version: '2.1.1' } } });
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') {
      try {
        const text = await call(String(params.name), (params.arguments as Record<string, unknown>) ?? {});
        return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      } catch (e) {
        return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Error: ${(e as Error).message}` }], isError: true } });
      }
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: (e as Error).message } });
  }
}

ensureDb()
  .then(() => {
    log('ready');
    readline.createInterface({ input: process.stdin }).on('line', (raw) => {
      // Some Windows shells prefix piped input with a byte-order mark.
      const line = raw.replace(/^﻿/, '');
      if (!line.trim()) return;
      try {
        void handle(JSON.parse(line));
      } catch {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
    });
  })
  .catch((e) => {
    log(`startup failed: ${(e as Error).message}`);
    process.exit(1);
  });
