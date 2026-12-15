import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './config';
import { PathError, isInside } from './security/paths';

/**
 * Small file store for app-owned files (office files today). Keys look like "office/<role>/<file>".
 * Personal mode, and server mode without a bucket: the data folder. Server mode with
 * DEVCONTINUITY_S3_BUCKET set: that S3 bucket (credentials from the AWS default chain, e.g. the ECS task role).
 */
export interface StoredFile {
  name: string;
  bytes: number;
  modified: string;
}

function checkKey(key: string): string {
  if (!key || key.startsWith('/') || key.split('/').some((p) => !p || p === '.' || p === '..') || /[\\\u0000-\u001f]/.test(key)) throw new PathError('Invalid storage key.');
  return key;
}

function bucket(): { name: string; prefix: string } | null {
  const name = process.env.DEVCONTINUITY_S3_BUCKET?.trim();
  if (!name) return null;
  const prefix = (process.env.DEVCONTINUITY_S3_PREFIX?.trim() ?? '').replace(/^\/+|\/+$/g, '');
  return { name, prefix: prefix ? `${prefix}/` : '' };
}

const g = globalThis as unknown as { __dcS3?: Promise<import('@aws-sdk/client-s3').S3Client> };
function s3() {
  // Loaded only when a bucket is configured, so personal mode never pays for the AWS SDK.
  g.__dcS3 ??= import('@aws-sdk/client-s3').then((m) => new m.S3Client({}));
  return g.__dcS3;
}

function localPath(key: string): string {
  const file = path.join(dataDir(), ...checkKey(key).split('/'));
  if (!isInside(file, dataDir())) throw new PathError('Invalid storage key.');
  return file;
}

/** Files directly inside a folder key (not recursive), sorted by name. */
export async function listFiles(folder: string): Promise<StoredFile[]> {
  const b = bucket();
  if (!b) {
    const dir = localPath(folder);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const st = fs.statSync(path.join(dir, e.name));
        return { name: e.name, bytes: st.size, modified: st.mtime.toISOString() };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  const { ListObjectsV2Command } = await import('@aws-sdk/client-s3');
  const Prefix = `${b.prefix}${checkKey(folder)}/`;
  const out: StoredFile[] = [];
  let ContinuationToken: string | undefined;
  do {
    const r = await (await s3()).send(new ListObjectsV2Command({ Bucket: b.name, Prefix, Delimiter: '/', ContinuationToken }));
    for (const o of r.Contents ?? []) if (o.Key) out.push({ name: o.Key.slice(Prefix.length), bytes: o.Size ?? 0, modified: (o.LastModified ?? new Date(0)).toISOString() });
    ContinuationToken = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The file's text, or null when it does not exist. */
export async function readText(key: string): Promise<string | null> {
  const b = bucket();
  if (!b) {
    const file = localPath(key);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  }
  const { GetObjectCommand, NoSuchKey } = await import('@aws-sdk/client-s3');
  try {
    const r = await (await s3()).send(new GetObjectCommand({ Bucket: b.name, Key: b.prefix + checkKey(key) }));
    return (await r.Body?.transformToString('utf8')) ?? '';
  } catch (e) {
    if (e instanceof NoSuchKey) return null;
    throw e;
  }
}

export async function writeText(key: string, content: string): Promise<void> {
  const b = bucket();
  if (!b) {
    const file = localPath(key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    return;
  }
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  await (await s3()).send(new PutObjectCommand({ Bucket: b.name, Key: b.prefix + checkKey(key), Body: content, ContentType: 'text/plain; charset=utf-8' }));
}

/** Deletes the file; returns false when it did not exist. */
export async function removeFile(key: string): Promise<boolean> {
  const b = bucket();
  if (!b) {
    const file = localPath(key);
    if (!fs.existsSync(file)) return false;
    fs.unlinkSync(file);
    return true;
  }
  if ((await readText(key)) === null) return false;
  const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
  await (await s3()).send(new DeleteObjectCommand({ Bucket: b.name, Key: b.prefix + checkKey(key) }));
  return true;
}
