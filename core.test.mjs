import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { repository, repoPath, preview, compare } from './core.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'instruction-preview-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function git(...args) {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, '.absent-git-config'), GIT_TERMINAL_PROMPT: '0' } });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function write(path, value) { writeFileSync(join(root, ...path.split('/')), value); }
  git('init', '--quiet', '--template=');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(root, 'src'));
  write('AGENTS.md', 'Root [guide](guide.md)\n');
  write('guide.md', 'Guide');
  write('src/AGENTS.md', 'Nested [missing](missing.md) and [web](https://example.com)\n');
  write('src/file.js', 'export const value = 1;\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'Initial');
  return { root, git, write };
}

test('preview resolves nested guidance and checks relative Markdown links', t => {
  const { root } = fixture(t);
  assert.equal(relative(repository(join(root, 'src')), realpathSync(root)), '');
  const result = preview(root, 'src/file.js', { content: true });
  assert.deepEqual(result.instructions.map(x => x.file), ['AGENTS.md', 'src/AGENTS.md']);
  assert.equal(result.instructions[0].references[0].status, 'ok');
  assert.deepEqual(result.issues.map(x => [x.path, x.status]), [['src/missing.md', 'missing']]);
  assert.match(result.instructions[0].content, /Root/);
});

test('override precedence and byte limits are explicit', t => {
  const { root, write } = fixture(t);
  write('src/AGENTS.override.md', 'Override');
  const result = preview(root, 'src', { maxBytes: 5, content: true });
  assert.deepEqual(result.instructions.map(x => x.file), ['AGENTS.md', 'src/AGENTS.override.md']);
  assert.equal(result.instructions[1].includedBytes, 0);
  assert.equal(result.truncated, true);
  assert.throws(() => preview(root, '.', { maxBytes: 0 }), /byte limit/);
});

test('revision comparison reports content and reference changes without changing the tree', t => {
  const { root, git, write } = fixture(t);
  write('src/AGENTS.md', 'Updated [guide](../guide.md)\n');
  write('AGENTS.override.md', 'Root [missing](absent.md)\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'Update instructions');
  const result = compare(root, 'HEAD~1', 'HEAD', 'src/file.js');
  assert.deepEqual(result.added, ['AGENTS.override.md']);
  assert.deepEqual(result.removed, ['AGENTS.md']);
  assert.deepEqual(result.changed, ['src/AGENTS.md']);
  assert.equal(result.newIssues[0].path, 'absent.md');
  assert.equal(result.resolvedIssues[0].path, 'src/missing.md');
  assert.throws(() => compare(root, '--help', 'HEAD'), /Git command failed/);
});

test('paths escaping the repository and unsafe links are rejected', t => {
  const { root, write } = fixture(t);
  for (const path of ['../outside', '/etc', 'C:\\outside', 'src/../file']) {
    assert.throws(() => repoPath(path), /relative/);
  }
  write('AGENTS.md', '[escape](../outside) [encoded](%2e%2e/outside) [anchor](#heading)\n');
  assert.deepEqual(preview(root).issues.map(x => x.status), ['outside-repository', 'outside-repository']);
  try { symlinkSync(join(root, 'guide.md'), join(root, 'src', 'link.md'), 'file'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return; throw error; }
  write('src/AGENTS.md', '[link](link.md)\n');
  assert.equal(preview(root, 'src').issues.at(-1).status, 'symlink');
});

test('CLI check returns useful exit codes and JSON', t => {
  const { root } = fixture(t);
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--repo', root], { encoding: 'utf8' });
  const check = run('check', '--path', 'src/file.js');
  assert.equal(check.status, 1);
  assert.equal(JSON.parse(check.stdout).issues.length, 1);
  assert.equal(run('preview', '--path', '../outside').status, 2);
  assert.equal(run('preview').status, 0);
});
