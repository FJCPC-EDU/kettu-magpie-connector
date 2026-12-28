// Scan the Git objects that will be public, not a developer's ignored files.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const [ref, flag] = process.argv.slice(2);
assert.ok(ref && !ref.startsWith('-') && (!flag || flag === '--built'), 'Expected a tree or commit and optional --built');
const git = (...args) => execFileSync('git', args);
const entries = git('ls-tree', '-rz', ref).toString().split('\0').filter(Boolean);
assert.ok(entries.length);
const personalPath = /(?:[a-z]:[\\/]+users[\\/]+|\/(?:home|users)\/[^/\s]+\/)/i;
const secret = /(?:\b(?:gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[A-Z0-9]{16}|sk-[\w-]{20,})\b|eyJ[\w-]{15,}\.[\w-]{15,}\.[\w-]{12,}|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----)/;
const decoder = new TextDecoder('utf-8', { fatal: true });
for (const entry of entries) {
  const [info, file] = entry.split('\t');
  const [mode, type, oid] = info.split(' ');
  assert.ok(mode === '100644' && type === 'blob', 'Unexpected object or file mode');
  assert.ok(!/(^|\/)(?:\.env(?:\.|$)|config\/|bin\/|dist\/|node_modules\/)|\.(?:local\.json|log|pem|pfx|key|exe|dll|zip)$/i.test(file), 'Unexpected private/generated file');
  const data = git('cat-file', 'blob', oid);
  if (file.endsWith('.png')) {
    assert.ok(/^(?:assets\/screenshots|plugins\/magpie-gateway\/(?:assets|\.kettu\/screenshots))\/[\w-]+\.png$/.test(file));
    assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(data.subarray(-8).toString('hex'), '49454e44ae426082');
    continue;
  }
  assert.ok(!data.includes(0), 'Unexpected binary');
  let text = decoder.decode(data);
  if (file.startsWith('plugins/magpie-gateway/test/')) {
    text = text.replaceAll('C' + ':\\\\Users\\\\me\\\\', '').replace(/[\w.+-]+@example\.test\b/g, '');
  }
  if (personalPath.test(text) || secret.test(text) || /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i.test(text)) {
    throw Error(`Review possible personal data or credentials in ${file}`);
  }
}
if (flag) {
  const dir = 'plugins/magpie-gateway/sh.kettu/bin';
  const exe = 'magpie-companion-win32-x64.exe';
  assert.deepEqual(readdirSync(dir), [exe]);
  const data = readFileSync(`${dir}/${exe}`);
  assert.equal(data.subarray(0, 2).toString(), 'MZ');
  assert.ok(!personalPath.test(data.toString('latin1')), 'Local path in program');
  const meta = execFileSync('go', ['version', '-m', `${dir}/${exe}`], { encoding: 'utf8' });
  assert.ok(!/vcs\./.test(meta) && meta.includes('-trimpath=true') && meta.includes('GOOS=windows') && meta.includes('GOARCH=amd64'));
}
console.log(`Public checks passed: ${entries.length} blobs${flag ? ' and Windows build' : ''}`);
