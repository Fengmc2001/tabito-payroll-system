// After `next build` (output: 'standalone'), assemble the self-hosted release directory
// dist/release: the standalone server plus .next/static and public, which Next does not copy.
// The production deploy script expects server.js and package.json at the
// archive root and swaps in the server's own better-sqlite3 native module.
import { cpSync, existsSync, mkdirSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const standalone = path.join(root, '.next', 'standalone');
const release = path.join(root, 'dist', 'release');
if (!existsSync(path.join(standalone, 'server.js'))) {
  throw new Error('Run `next build` with output: "standalone" first.');
}
rmSync(release, { recursive: true, force: true });
mkdirSync(release, { recursive: true });
// verbatimSymlinks: Turbopack links its external packages (.next/node_modules/<name>-<hash> -> ../../node_modules/<name>);
// without it cpSync rewrites them to absolute paths on this machine, which the deploy script refuses and the server cannot follow.
cpSync(standalone, release, { recursive: true, verbatimSymlinks: true });
cpSync(path.join(root, '.next', 'static'), path.join(release, '.next', 'static'), { recursive: true });
cpSync(path.join(root, 'public'), path.join(release, 'public'), { recursive: true });
// Ship the one-time upgrade for existing 0009 SQLite installations outside public/.
const deductionMigration = 'drizzle/0010_monthly_deductions.sql';
mkdirSync(path.join(release, 'drizzle'), { recursive: true });
cpSync(path.join(root, deductionMigration), path.join(release, deductionMigration));
for (const required of ['server.js', 'package.json', '.next/BUILD_ID', 'node_modules/better-sqlite3/package.json', deductionMigration]) {
  if (!existsSync(path.join(release, required))) throw new Error(`Release is missing ${required}`);
}
function checkLinks(directory) {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, item.name);
    if (item.isSymbolicLink()) {
      const target = readlinkSync(full);
      const resolved = path.resolve(path.dirname(full), target);
      if (path.isAbsolute(target) || !resolved.startsWith(release + path.sep) || !existsSync(resolved)) throw new Error(`Release link must stay inside: ${path.relative(release, full)} -> ${target}`);
    } else if (item.isDirectory()) checkLinks(full);
  }
}
checkLinks(release);
console.log(`Release assembled at ${path.relative(root, release)}`);
