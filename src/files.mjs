import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const SKIP = new Set(['.git', 'node_modules', '.lake', 'build']);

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

/** Resolve the `paths` input to a sorted, de-duplicated list of .lean files inside the workspace.
 *  Symlinks are followed only when they resolve to a location inside the workspace. */
export function resolveFiles(pathsInput, root) {
  const base = resolve(root);
  let realBase;
  try { realBase = realpathSync(base); } catch { realBase = base; }
  const inside = (rp) => rp === realBase || rp.startsWith(realBase + sep);
  /** 'in' | 'out' (resolves outside the workspace) | 'missing' */
  const where = (p) => {
    try { return inside(realpathSync(p)) ? 'in' : 'out'; } catch { return 'missing'; }
  };
  const found = new Set();

  // Walks a directory, silently skipping symlinks that leave the workspace and broken links.
  const walk = (dir, out = found) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const p = join(dir, name);
      if (where(p) !== 'in') continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p, out);
      else if (st.isFile() && name.endsWith('.lean')) out instanceof Set ? out.add(p) : out.push(p);
    }
  };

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
    if (!(p === base || p.startsWith(base + sep))) throw new Error(`path escapes the workspace: ${line}`);
    try { lstatSync(p); } catch { throw new Error(`path not found: ${line}`); }
    const w = where(p);
    if (w === 'out') throw new Error(`path escapes the workspace through a symlink: ${line}`);
    if (w === 'missing') throw new Error(`path not found: ${line}`);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (p.endsWith('.lean')) found.add(p);
    else throw new Error(`not a .lean file: ${line}`);
  }
  return [...found].sort().map((f) => ({ abs: f, rel: relative(base, f).split(sep).join('/') }));
}
