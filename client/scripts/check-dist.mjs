// Post-build check (B17, E1.9, E1.16): no source maps, code is split, main chunk stays small, output is minified.
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '..', 'dist', 'assets');
const files = fs.readdirSync(dir);
const js = files.filter((f) => f.endsWith('.js'));
const main = js.find((f) => /^index-.*\.js$/.test(f));
const mainKb = fs.statSync(path.join(dir, main)).size / 1024;
const source = fs.readFileSync(path.join(dir, main), 'utf8');
const avgLine = source.length / source.split('\n').length; // minified code has very long lines

const failures = [];
if (files.some((f) => f.endsWith('.map'))) failures.push('source map files found in dist/assets');
if (js.length < 10) failures.push(`only ${js.length} JS chunks; route code splitting is missing`);
if (mainKb > 600) failures.push(`main chunk ${main} is ${mainKb.toFixed(0)} kB (limit 600 kB)`);
if (avgLine < 300) failures.push(`main chunk averages ${avgLine.toFixed(0)} chars per line; output is not minified`);

if (failures.length) {
  console.error(`check-dist failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`check-dist ok: ${js.length} JS chunks, main ${mainKb.toFixed(0)} kB, no source maps`);
