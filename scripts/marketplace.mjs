// Build the upload from the tagged Git tree only. Never execute downloaded assets.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPluginApi } from '../plugins/magpie-gateway/src/index.js';

const repo = 'FJCPC-EDU/kettu-magpie-connector';
const source = `https://github.com/${repo}`;
const file = 'magpie-companion-win32-x64.exe';
const root = 'plugins/magpie-gateway';
const git = (...args) => execFileSync('git', args);
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

export function releaseCommit(ref, lookup) {
  let object = ref.object;
  for (let depth = 0; object.type === 'tag' && depth < 4; depth++) object = lookup(object.sha).object;
  assert.equal(object.type, 'commit', 'Release tag must resolve to a commit');
  return object.sha;
}

export function releaseManifest(local, release, bytes) {
  const manifest = structuredClone(local);
  const native = manifest.extensions['sh.kettu'].native;
  assert.equal(manifest.name, 'magpie-gateway');
  assert.equal(manifest.repository, source);
  assert.equal(native.source, source);
  assert.deepEqual(native.programs, [{ platform: 'win32', arch: 'x64', path: `./sh.kettu/bin/${file}` }]);
  const tag = `v${manifest.version}`;
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  assert.equal(release.tag_name, tag);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  const assets = release.assets.filter(a => a.name === file);
  assert.equal(assets.length, 1);
  const [asset] = assets;
  const url = `${source}/releases/download/${tag}/${file}`;
  assert.equal(asset.browser_download_url, url);
  assert.equal(asset.state, 'uploaded');
  const size = bytes.length;
  assert.ok(size > 2 && size <= 209715200 && bytes.subarray(0, 2).toString() === 'MZ');
  assert.equal(asset.size, size);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(asset.digest, `sha256:${sha256}`);
  native.programs = [{ platform: 'win32', arch: 'x64', url, sha256, size }];
  return manifest;
}

async function stage() {
  const sha = git('rev-parse', 'HEAD').toString().trim();
  const read = name => git('show', `${sha}:${root}/${name}`);
  const local = JSON.parse(read('plugin.json'));
  const tag = `v${local.version}`;
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  git('diff', '--exit-code', 'HEAD', '--', 'scripts', root);
  execFileSync(process.execPath, ['scripts/audit-public.mjs', sha], { stdio: 'inherit' });
  const remote = path => JSON.parse(gh('api', `repos/${repo}/${path}`));
  const tagged = releaseCommit(remote(`git/ref/tags/${tag}`), object => remote(`git/tags/${object}`));
  assert.equal(tagged, sha, 'Release tag must resolve to HEAD');
  const release = remote(`releases/tags/${tag}`);
  mkdirSync('dist', { recursive: true });
  const output = mkdtempSync(`dist/${tag}-`);
  const downloads = join(output, 'download');
  mkdirSync(downloads);
  gh('release', 'download', tag, '--repo', repo, '--pattern', file, '--dir', downloads);
  const asset = join(downloads, file);
  gh('attestation', 'verify', asset, '--repo', repo, '--source-digest', sha,
    '--source-ref', 'refs/heads/main', '--signer-workflow', `${repo}/.github/workflows/release.yml`, '--deny-self-hosted-runners');
  const manifest = releaseManifest(local, release, readFileSync(asset));
  const folder = resolve(output, local.name);
  const names = git('ls-tree', '-rz', '--name-only', `${sha}:${root}`).toString().split('\0').filter(Boolean);
  for (const name of names) {
    if (!/^(?:\.kettu\/|assets\/|sh\.kettu\/|(?:plugin\.json|README\.md|LICENSE|THIRD_PARTY_NOTICES\.md)$)/.test(name)) continue;
    const dest = join(folder, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, name === 'plugin.json' ? JSON.stringify(manifest, null, 2) + '\n' : read(name), { flag: 'wx' });
  }
  const result = await createPluginApi({ defaultOrigin: 'http://192.0.2.10:3430' }).validatePackage(folder);
  assert.ok(result.ok, result.code);
  console.log(JSON.stringify({ sha, folder, program: manifest.extensions['sh.kettu'].native.programs[0] }, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await stage();
