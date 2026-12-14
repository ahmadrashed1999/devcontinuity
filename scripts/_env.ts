// Loaded first by every script. Makes the CLI and MCP server work from any working directory:
// they always use this installation's data folder and .env files (see scripts/paths.mjs).
import Module from 'node:module';
import path from 'node:path';
import { APP_ROOT, prepareEnv } from './paths.mjs';

// tsx ignores tsconfig "paths" for files inside node_modules, so an npm/npx install could not resolve
// "@/…" imports. Map them to src/ here; tsx still adds the .ts/.tsx extension.
const SRC = path.join(APP_ROOT, 'src');
const M = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolveFilename = M._resolveFilename;
M._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
  return resolveFilename.call(this, request.startsWith('@/') ? path.join(SRC, request.slice(2)) : request, ...rest);
};

prepareEnv();

export { APP_ROOT };
