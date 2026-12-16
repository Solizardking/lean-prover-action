import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const SKIP = new Set(['.git', 'node_modules', '.lake', 'build']);

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (name.endsWith('.lean')) out.push(p);
  }
}

function globToRe(glob) {
  const segs = glob.split('/');
  let re = '';
  segs.forEach((seg, i) => {
    const last = i === segs.length - 1;
    if (seg === '**') re += last ? '.*' : '(?:.*/)?'; // `**/` matches zero or more directories
    else re += seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + (last ? '' : '/');
  });
  return new RegExp(`^${re}$`);
}

/** Resolve the `paths` input to a sorted, de-duplicated list of .lean files inside the workspace. */
export function resolveFiles(pathsInput, root) {
  const base = resolve(root);
  const inside = (p) => p === base || p.startsWith(base + sep);
  const found = new Set();
  const lines = String(pathsInput || '.').split('\n').map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (/[*?]/.test(line)) {
      const all = [];
      walk(base, all);
      const re = globToRe(line.replace(/^\.\//, ''));
      for (const f of all) if (re.test(relative(base, f).split(sep).join('/'))) found.add(f);
      continue;
    }
    const p = resolve(base, line);
    if (!inside(p)) throw new Error(`path escapes the workspace: ${line}`);
    let st;
    try { st = statSync(p); } catch { throw new Error(`path not found: ${line}`); }
    if (st.isDirectory()) { const all = []; walk(p, all); all.forEach((f) => found.add(f)); }
    else if (p.endsWith('.lean')) found.add(p);
    else throw new Error(`not a .lean file: ${line}`);
  }
  return [...found].sort().map((f) => ({ abs: f, rel: relative(base, f).split(sep).join('/') }));
}
