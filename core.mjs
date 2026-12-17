import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { posix, resolve, join, relative, isAbsolute, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const maximumFileBytes = 1024 * 1024;
const names = ['AGENTS.override.md', 'AGENTS.md'];
const hash = data => createHash('sha256').update(data).digest('hex');

function git(root, args, maxBuffer = 16 * 1024 * 1024) {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8', timeout: 15000, maxBuffer, windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
  });
  if (result.status !== 0) throw new Error('Git command failed: ' + args[0]);
  return result.stdout;
}
export function repository(path = '.') {
  const start = realpathSync(resolve(path));
  return realpathSync(git(start, ['rev-parse', '--show-toplevel']).trim());
}
export function repoPath(value = '.') {
  const raw = String(value).replaceAll('\\', '/');
  if (!raw || raw.includes('\0') || raw.startsWith('/') || /^[a-z]:/i.test(raw) ||
      raw.split('/').includes('..')) throw new Error('Path must be relative to the repository');
  const path = posix.normalize(raw).replace(/\/$/, '');
  return path === '' ? '.' : path;
}
function localPath(root, path) {
  const target = resolve(root, ...path.split('/'));
  const rel = relative(root, target);
  if (rel.startsWith('..' + sep) || rel === '..' || isAbsolute(rel)) throw new Error('Path escapes repository');
  return target;
}
function statSafe(root, path) {
  let cursor = root;
  try {
    for (const part of path.split('/').filter(p => p && p !== '.')) {
      cursor = join(cursor, part);
      const stat = lstatSync(cursor);
      if (stat.isSymbolicLink()) return { kind: 'symlink' };
      if (cursor !== localPath(root, path) && !stat.isDirectory()) return { kind: 'missing' };
    }
    const stat = lstatSync(cursor);
    return { kind: stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'other', size: stat.size };
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return { kind: 'missing' };
    throw error;
  }
}
function workingTree(root) {
  return {
    stat: path => statSafe(root, path),
    read(path) {
      const stat = statSafe(root, path);
      if (stat.kind !== 'file') throw new Error('Instruction file is not a regular file: ' + path);
      if (stat.size > maximumFileBytes) throw new Error('Instruction file exceeds 1 MiB: ' + path);
      return readFileSync(localPath(root, path));
    }
  };
}
function revisionTree(root, revision) {
  if (typeof revision !== 'string' || !revision || revision.length > 250 || revision.includes('\0')) {
    throw new Error('Provide a Git revision');
  }
  const commit = git(root, ['rev-parse', '--verify', '--end-of-options', revision + '^{commit}']).trim();
  if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new Error('Invalid Git commit');
  const entries = new Map([['.', { kind: 'directory' }]]);
  for (const entry of git(root, ['ls-tree', '-r', '-z', '--full-tree', commit]).split('\0').filter(Boolean)) {
    const match = entry.match(/^(\d+) (blob|commit) ([0-9a-f]+)\t([\s\S]+)$/);
    if (!match) continue;
    const [, mode, , oid, path] = match;
    entries.set(path, { kind: mode === '120000' ? 'symlink' : mode === '160000' ? 'submodule' : 'file', oid });
    for (let parent = posix.dirname(path); parent !== '.'; parent = posix.dirname(parent)) {
      if (!entries.has(parent)) entries.set(parent, { kind: 'directory' });
    }
  }
  function stat(path) {
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const entry = entries.get(parts.slice(0, i).join('/'));
      if (entry?.kind === 'symlink' || entry?.kind === 'submodule') return entry;
    }
    return entries.get(path) ?? { kind: 'missing' };
  }
  return {
    commit, stat,
    read(path) {
      const entry = stat(path);
      if (entry.kind !== 'file') throw new Error('Instruction file is not a regular file: ' + path);
      const size = Number(git(root, ['cat-file', '-s', entry.oid]).trim());
      if (size > maximumFileBytes) throw new Error('Instruction file exceeds 1 MiB: ' + path);
      const result = spawnSync('git', ['-C', root, 'cat-file', 'blob', entry.oid], {
        timeout: 15000, maxBuffer: maximumFileBytes + 1024, windowsHide: true
      });
      if (result.status !== 0) throw new Error('Could not read Git blob');
      return result.stdout;
    }
  };
}
function references(content, file, tree) {
  const found = [];
  const lines = content.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const links = /!?\[[^\]\n]*\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\)/g;
    for (const match of line.matchAll(links)) {
      const target = match[1] ?? match[2];
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(target)) continue;
      const raw = target.split(/[?#]/)[0];
      if (!raw) continue;
      let path, status;
      try {
        const decoded = decodeURIComponent(raw).replaceAll('\\', '/');
        path = decoded.startsWith('/') ? posix.normalize(decoded.slice(1)) : posix.normalize(posix.join(posix.dirname(file), decoded));
        if (path === '..' || path.startsWith('../') || /^[a-z]:/i.test(path) || path.includes('\0')) status = 'outside-repository';
        else {
          const kind = tree.stat(path).kind;
          status = ['file', 'directory'].includes(kind) ? 'ok' : kind;
        }
      } catch { status = 'invalid-path'; path = raw; }
      found.push({ line: index + 1, target, path, status });
    }
  }
  return found;
}
function inspect(tree, selected, { maxBytes = 32768, content = false } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > maximumFileBytes) throw new Error('Invalid byte limit');
  const path = repoPath(selected);
  const kind = tree.stat(path).kind;
  if (['symlink', 'submodule', 'other'].includes(kind)) throw new Error('Selected path uses an unsupported file type');
  const directory = kind === 'directory' || path === '.' ? path : posix.dirname(path);
  const parts = directory === '.' ? [] : directory.split('/');
  const dirs = ['.'];
  for (let i = 1; i <= parts.length; i++) dirs.push(parts.slice(0, i).join('/'));
  let remaining = maxBytes;
  const instructions = [];
  for (const dir of dirs) {
    for (const name of names) {
      const file = dir === '.' ? name : dir + '/' + name;
      const state = tree.stat(file);
      if (state.kind === 'missing') continue;
      if (state.kind !== 'file') throw new Error('Unsafe instruction file: ' + file);
      const bytes = tree.read(file);
      if (!bytes.toString('utf8').trim()) continue;
      const includedBytes = Math.min(remaining, bytes.length);
      const included = bytes.subarray(0, includedBytes).toString('utf8');
      instructions.push({ file, bytes: bytes.length, includedBytes, truncated: includedBytes < bytes.length,
        sha256: hash(bytes), references: references(bytes.toString('utf8'), file, tree),
        ...(content ? { content: included } : {}) });
      remaining -= includedBytes;
      break;
    }
  }
  const issues = instructions.flatMap(item => item.references.filter(ref => ref.status !== 'ok')
    .map(ref => ({ file: item.file, ...ref })));
  return { path, scope: 'repository', convention: 'Codex AGENTS.md', maxBytes,
    instructions, issues, truncated: instructions.some(item => item.truncated) };
}
export function preview(root, path = '.', options = {}) {
  return inspect(workingTree(root), path, options);
}
export function compare(root, base, head, path = '.', options = {}) {
  const beforeTree = revisionTree(root, base), afterTree = revisionTree(root, head);
  const before = inspect(beforeTree, path, options), after = inspect(afterTree, path, options);
  const oldFiles = new Map(before.instructions.map(item => [item.file, item]));
  const newFiles = new Map(after.instructions.map(item => [item.file, item]));
  const added = [...newFiles.keys()].filter(file => !oldFiles.has(file));
  const removed = [...oldFiles.keys()].filter(file => !newFiles.has(file));
  const changed = [...newFiles.keys()].filter(file => oldFiles.has(file) &&
    (oldFiles.get(file).sha256 !== newFiles.get(file).sha256 ||
     oldFiles.get(file).includedBytes !== newFiles.get(file).includedBytes));
  const issueKey = issue => JSON.stringify([issue.file, issue.target, issue.status]);
  const oldIssues = new Set(before.issues.map(issueKey)), newIssues = new Set(after.issues.map(issueKey));
  return { path: after.path, base: beforeTree.commit, head: afterTree.commit, added, removed, changed,
    newIssues: after.issues.filter(issue => !oldIssues.has(issueKey(issue))),
    resolvedIssues: before.issues.filter(issue => !newIssues.has(issueKey(issue))), before, after };
}
