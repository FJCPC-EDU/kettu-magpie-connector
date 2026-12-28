import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { releaseCommit, releaseManifest } from './marketplace.mjs';

const local = JSON.parse(readFileSync('plugins/magpie-gateway/plugin.json'));
const native = local.extensions['sh.kettu'].native;
const bytes = Buffer.from('MZ-test-fixture');
const name = 'magpie-companion-win32-x64.exe';
const tag = `v${local.version}`;
const url = `${native.source}/releases/download/${tag}/${name}`;
const hash = createHash('sha256').update(bytes).digest('hex');
const asset = { name, state: 'uploaded', size: bytes.length, digest: `sha256:${hash}`, browser_download_url: url };
const release = { tag_name: tag, draft: false, prerelease: false, assets: [asset] };

test('convert only the development path, preserving permissions and native behavior', () => {
  const out = releaseManifest(local, release, bytes);
  const result = out.extensions['sh.kettu'].native;
  assert.deepEqual(result.programs, [{ platform: 'win32', arch: 'x64', url, sha256: hash, size: bytes.length }]);
  assert.ok(native.programs[0].path);
  result.programs = native.programs;
  assert.deepEqual(out, local);
});

test('resolve lightweight and annotated release tags to the exact commit', () => {
  const commits = new Set();
  assert.equal(releaseCommit({ object: { type: 'commit', sha: 'expected' } }, () => { throw Error('unexpected lookup'); }), 'expected');
  assert.equal(releaseCommit({ object: { type: 'tag', sha: 'tag1' } }, sha => {
    commits.add(sha);
    return sha === 'tag1' ? { object: { type: 'tag', sha: 'tag2' } } : { object: { type: 'commit', sha: 'expected' } };
  }), 'expected');
  assert.deepEqual([...commits], ['tag1', 'tag2']);
  assert.throws(() => releaseCommit({ object: { type: 'tag', sha: 't1' } }, () => ({ object: { type: 'tag', sha: 't2' } })));
});

test('reject a wrong version, draft, prerelease, ambiguous asset, altered file or metadata', () => {
  for (const change of [{ tag_name: 'v0' }, { draft: true }, { prerelease: true }, { assets: [] }, { assets: [asset, asset] }]) {
    assert.throws(() => releaseManifest(local, { ...release, ...change }, bytes));
  }
  for (const change of [{ state: 'new' }, { name: 'other.exe' }, { digest: null }, { size: 1 }, { browser_download_url: url + '?other' }]) {
    assert.throws(() => releaseManifest(local, { ...release, assets: [{ ...asset, ...change }] }, bytes));
  }
  assert.throws(() => releaseManifest(local, release, Buffer.from('MZ-Test-fixture')));
});
