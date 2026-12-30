import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const IGNORE_DIRS = new Set(['node_modules', '.git', 'logs', 'coverage']);
const EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);

const collectFiles = (dir) => {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else if (EXTENSIONS.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
};

const files = collectFiles(root).sort();
let failures = 0;

for (const file of files) {
  const rel = path.relative(root, file);
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    failures += 1;
    console.error(`Syntax check failed: ${rel}`);
    if (error.stderr) {
      console.error(error.stderr.toString().trim());
    }
  }
}

if (failures > 0) {
  console.error(`\n${failures} file(s) failed syntax check.`);
  process.exit(1);
}

console.log(`Syntax check passed for ${files.length} file(s).`);
