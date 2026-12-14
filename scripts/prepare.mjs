#!/usr/bin/env node
/**
 * npm "prepare": runs on "npm install" in a checkout and when npm installs this package straight from
 * GitHub ("npx github:ahmadrashed1999/devcontinuity"). A GitHub install has no prebuilt .next, so it
 * is built here, once. A checkout that already has a build is left alone, so installs stay fast.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { APP_ROOT as root } from './paths.mjs';

const distDir = process.env.NEXT_DIST_DIR || '.next';
if (process.env.DEVCONTINUITY_SKIP_PREPARE === '1' || fs.existsSync(path.join(root, distDir, 'BUILD_ID'))) process.exit(0);

const require = createRequire(path.join(root, 'package.json'));
let prisma, next;
try {
  prisma = require.resolve('prisma/build/index.js');
  next = require.resolve('next/dist/bin/next');
} catch {
  // Dependencies not installed yet (npm runs prepare after install, so this is unusual): nothing to do.
  process.exit(0);
}

// The build only needs a valid DATABASE_URL to load the Prisma client; no database is opened.
const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL || `file:${path.join(os.tmpdir(), 'devcontinuity-build.db').replace(/\\/g, '/')}`, NEXT_TELEMETRY_DISABLED: '1' };
const run = (label, args) => {
  console.error(`[devcontinuity] ${label}…`);
  const status = spawnSync(process.execPath, args, { cwd: root, env, stdio: ['ignore', 2, 2] }).status ?? 1;
  if (status !== 0) {
    console.error(`[devcontinuity] ${label} failed.`);
    process.exit(status);
  }
};
run('Generating the database client', [prisma, 'generate']);
run('Building the web app (first install only, takes a few minutes)', [next, 'build']);
// npm does not run "prepack" when it packs a git dependency, so make the build's external links portable here.
run('Making the build portable', [path.join(root, 'scripts', 'package-externals.mjs')]);
