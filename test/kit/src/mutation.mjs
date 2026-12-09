// Mutation checks: break the code on purpose in a throwaway copy of the repo
// and prove a test catches it. The repo itself is never touched (no git
// worktree either: a copy without .git, node_modules linked).

import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const matches = (text, from) =>
  typeof from === 'string'
    ? text.split(from).length - 1
    : (text.match(new RegExp(from.source, from.flags.replace('g', '') + 'g')) ?? []).length;

/** Replaces `from` (string or RegExp, found exactly once) by `to` in `file`. */
export function mutate(file, from, to) {
  const text = readFileSync(file, 'utf8');
  const n = matches(text, from);
  if (n !== 1) throw new Error(`mutate: ${n} matches of ${from} in ${file}, 1 expected`);
  writeFileSync(file, text.replace(from, to));
}

/**
 * Copies `repo` (without .git and node_modules, which is linked) into a
 * temporary directory, applies the mutations ({ file (relative), from, to },
 * one or a list), runs `fn(dir)` and removes the copy. Returns what fn returns.
 */
export async function withMutation(repo, mutations, fn, { tmp = tmpdir() } = {}) {
  const dir = mkdtempSync(join(tmp, 'mutant-'));
  try {
    cpSync(repo, dir, { recursive: true, filter: (src) => !['.git', 'node_modules'].includes(basename(src)) });
    if (existsSync(join(repo, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'));
    for (const m of [].concat(mutations)) mutate(join(dir, m.file), m.from, m.to);
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runs `node --test ...args` in `dir`: { code, output }. NODE_TEST_CONTEXT is
 * dropped: inherited from a running test, it would hide the child's failures.
 */
export function nodeTest(dir, args = []) {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', ...args], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (c) => (output += c));
    child.stderr.on('data', (c) => (output += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

/** True when the tests (args of node --test) fail on the mutated copy. */
export async function caught(repo, mutations, args = []) {
  const { code } = await withMutation(repo, mutations, (dir) => nodeTest(dir, args));
  return code !== 0;
}
