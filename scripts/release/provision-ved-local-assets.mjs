#!/usr/bin/env node
// Provision the VED local-captions runtime assets for release/CI builds.
//
// Two asset groups, both verified byte-for-byte and both FAIL CLOSED:
//   1. Whisper Small q4 ONNX model files (14 files, 303,731,615 bytes) pinned
//      by docs/ved-local-models-manifest.json (revision + per-file size and
//      sha256 + source URL) into
//      apps/web/public/ved-local-models/onnx-community/whisper-small/.
//   2. The onnxruntime-web WASM pair from the installed, lockfile-pinned
//      onnxruntime-web package into apps/web/src/editor/ved-local-runtime/,
//      checked against the hashes recorded in
//      docs/ved-local-captions-provisioning.md.
//
// The worker pins env.allowRemoteModels = false, so these local files are the
// only model source the feature will ever load. Any size or hash mismatch,
// download failure, or missing runtime file exits non-zero so the build
// stops instead of shipping a silently broken captions feature.
//
// Existing files are re-verified, not trusted: a correct file is kept (cache
// friendly), a corrupt one is replaced, and one that fails verification
// twice aborts the run.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, stat, copyFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { readFile } from 'node:fs/promises';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'docs', 'ved-local-models-manifest.json');
const MODEL_DEST_DIR = path.join(REPO_ROOT, 'apps', 'web', 'public', 'ved-local-models', 'onnx-community', 'whisper-small');
const RUNTIME_SRC_DIR = path.join(REPO_ROOT, 'node_modules', 'onnxruntime-web', 'dist');
const RUNTIME_DEST_DIR = path.join(REPO_ROOT, 'apps', 'web', 'src', 'editor', 'ved-local-runtime');

const RUNTIME_FILES = [
  {
    file: 'ort-wasm-simd-threaded.jsep.mjs',
    sha256: '08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9',
  },
  {
    file: 'ort-wasm-simd-threaded.jsep.wasm',
    sha256: 'c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39',
  },
];

const USER_AGENT = 'adsurf-release-provisioning (github.com/reotam5/adsurf-business)';

function fail(message) {
  console.error(`provision-ved-local-assets: FAIL: ${message}`);
  process.exit(1);
}

async function sha256Of(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

function assertSafeRelative(name) {
  if (!name || path.isAbsolute(name) || name.split('/').some((part) => part === '..' || part === '')) {
    fail(`unsafe manifest path ${JSON.stringify(name)}`);
  }
}

async function verifyFile(filePath, expectedBytes, expectedSha256, label) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  if (expectedBytes != null && info.size !== expectedBytes) {
    console.error(`${label}: size ${info.size}, expected ${expectedBytes}`);
    return false;
  }
  const digest = await sha256Of(filePath);
  if (digest !== expectedSha256) {
    console.error(`${label}: sha256 ${digest}, expected ${expectedSha256}`);
    return false;
  }
  return true;
}

async function download(url, destPath, label) {
  const response = await fetch(url, { headers: { 'user-agent': USER_AGENT }, redirect: 'follow' });
  if (!response.ok) fail(`${label}: download HTTP ${response.status} from ${url}`);
  if (!response.body) fail(`${label}: empty response body from ${url}`);
  const tmpPath = `${destPath}.partial-${process.pid}`;
  try {
    await mkdir(path.dirname(destPath), { recursive: true });
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tmpPath));
    await rename(tmpPath, destPath);
  } catch (error) {
    await rm(tmpPath, { force: true });
    fail(`${label}: download failed: ${error.message}`);
  }
}

async function provisionModels(manifest) {
  const files = manifest.files;
  if (!Array.isArray(files) || files.length === 0) fail('manifest has no files');
  let downloaded = 0;
  let kept = 0;
  let totalBytes = 0;
  for (const entry of files) {
    const name = entry.file;
    assertSafeRelative(name);
    if (typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
      fail(`${name}: manifest bytes missing or invalid`);
    }
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      fail(`${name}: manifest sha256 missing or invalid`);
    }
    if (typeof entry.source !== 'string' || !entry.source.startsWith('https://')) {
      fail(`${name}: manifest source URL missing or not https`);
    }
    if (manifest.revision && !entry.source.includes(manifest.revision)) {
      fail(`${name}: source URL does not carry the pinned revision`);
    }
    totalBytes += entry.bytes;
    const destPath = path.join(MODEL_DEST_DIR, name);
    if (await verifyFile(destPath, entry.bytes, entry.sha256, name)) {
      kept += 1;
      continue;
    }
    await rm(destPath, { force: true });
    await download(entry.source, destPath, name);
    if (!(await verifyFile(destPath, entry.bytes, entry.sha256, name))) {
      fail(`${name}: downloaded file failed size/sha256 verification`);
    }
    downloaded += 1;
    console.error(`${name}: verified ${entry.bytes} bytes`);
  }
  console.error(`models: ${files.length} files verified (${kept} already present, ${downloaded} downloaded), ${totalBytes} bytes total`);
}

async function provisionRuntime() {
  for (const entry of RUNTIME_FILES) {
    const src = path.join(RUNTIME_SRC_DIR, entry.file);
    const dest = path.join(RUNTIME_DEST_DIR, entry.file);
    if (await verifyFile(dest, null, entry.sha256, entry.file)) {
      console.error(`${entry.file}: already present and verified`);
      continue;
    }
    let srcInfo;
    try {
      srcInfo = await stat(src);
    } catch {
      fail(`${entry.file}: not found at ${src} - run npm ci first`);
    }
    if (!srcInfo.isFile()) fail(`${entry.file}: source is not a file`);
    const srcDigest = await sha256Of(src);
    if (srcDigest !== entry.sha256) {
      fail(`${entry.file}: installed onnxruntime-web copy sha256 ${srcDigest}, expected ${entry.sha256} - lockfile drift, refusing`);
    }
    await mkdir(RUNTIME_DEST_DIR, { recursive: true });
    await copyFile(src, dest);
    if (!(await verifyFile(dest, null, entry.sha256, entry.file))) {
      fail(`${entry.file}: copied file failed sha256 verification`);
    }
    console.error(`${entry.file}: copied and verified`);
  }
}

const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
await provisionModels(manifest);
await provisionRuntime();
console.error('provision-ved-local-assets: OK');
