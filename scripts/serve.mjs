#!/usr/bin/env node
/**
 * Runs DevContinuity: the web UI and the background service (auto-sync of every agent, live
 * capture import, schedules), restarting either one if it crashes. Works on Windows, macOS and
 * Linux. On Windows the tray app (npm run tray) does the same with a tray icon.
 *
 *   npm run app            # http://localhost:3210
 *   PORT=4000 npm run app
 *
 * "devcontinuity" runs this too (see bin/devcontinuity.mjs).
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { APP_ROOT as root, prepareEnv } from './paths.mjs';

prepareEnv();
const port = process.env.PORT || '3210';
const require = createRequire(path.join(root, 'package.json'));
const resolve = (id) => {
  try {
    return require.resolve(id);
  } catch {
    return null;
  }
};
const next = resolve('next/dist/bin/next');
const tsx = resolve('tsx/cli');
const distDir = process.env.NEXT_DIST_DIR || '.next';

if (!next || !tsx) {
  console.error('Dependencies are missing. Run "npm install" and "npm run setup" first.');
  process.exit(1);
}
if (!fs.existsSync(path.join(root, distDir, 'BUILD_ID'))) {
  console.log('No production build found; building once (a few minutes)…');
  const b = spawnSync(process.execPath, [next, 'build'], { cwd: root, stdio: 'inherit' });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

let stopping = false;
const children = new Map();

function start(name, args) {
  const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, PORT: port } });
  children.set(name, child);
  child.on('exit', (code) => {
    children.delete(name);
    if (stopping) return;
    console.error(`[devcontinuity] ${name} exited (${code ?? 'signal'}); restarting in 3 s`);
    setTimeout(() => start(name, args), 3000);
  });
}

start('web', [next, 'start', '-p', port, ...(process.env.HOSTNAME_BIND ? ['-H', process.env.HOSTNAME_BIND] : [])]);

// After a rebuild the running server's pages reference files that are gone: restart the web server
// once the new build has been finished for 20 s (never mid-build). The exit handler starts it again.
const buildIdFile = path.join(root, distDir, 'BUILD_ID');
const readBuild = () => {
  try {
    return { id: fs.readFileSync(buildIdFile, 'utf8').trim(), age: Date.now() - fs.statSync(buildIdFile).mtimeMs };
  } catch {
    return null;
  }
};
let webBuild = readBuild()?.id;
setInterval(() => {
  const b = readBuild();
  if (!b || !webBuild || b.id === webBuild || b.age < 20_000) return;
  webBuild = b.id;
  console.log('[devcontinuity] new build found; restarting the web server');
  children.get('web')?.kill();
}, 10_000).unref();
// The read-only demo has nothing to sync.
if (process.env.DEVCONTINUITY_DEMO !== '1') start('orchestrator', [tsx, path.join(root, 'scripts', 'orchestrator.ts')]);
console.log(`[devcontinuity] running at http://localhost:${port}  (Ctrl+C to stop)`);

function shutdown() {
  if (stopping) return;
  stopping = true;
  for (const c of children.values()) c.kill();
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
