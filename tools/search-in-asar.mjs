// Bounded search inside the DSH ASAR using the ASAR-aware runtime.
// Usage: node search-in-asar.mjs <dir> <literalOrRegex> [--regex] [--ext js,css,json] [--max 20]
import fs from 'node:fs';
import path from 'node:path';

const [dir, term] = process.argv.slice(2);
const flags = process.argv.slice(4);
const useRegex = flags.includes('--regex');
const extArg = (flags.find((f) => f.startsWith('--ext')) || '--ext js,css').split('=')[1] || 'js,css';
const maxMatches = Number((flags.find((f) => f.startsWith('--max')) || '--max').split('=')[1] || 20);
const exts = new Set(extArg.split(',').map((e) => '.' + e.replace(/^\./, '')));

if (!dir || !term) {
  console.error('usage: node search-in-asar.mjs <dir> <term> [--regex] [--ext=js,css] [--max=20]');
  process.exit(2);
}
const re = useRegex ? new RegExp(term, 'g') : null;
let hits = 0;
const visit = (d, depth) => {
  if (depth > 6 || hits >= maxMatches) return;
  let entries;
  try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (hits >= maxMatches) return;
    const p = path.join(d, e.name);
    if (e.isDirectory()) { visit(p, depth + 1); continue; }
    if (!exts.has(path.extname(e.name))) continue;
    let size = 0;
    try { size = fs.statSync(p).size; } catch { continue; }
    if (size > 2 * 1024 * 1024) continue;
    let text = '';
    try { text = fs.readFileSync(p, 'utf8'); } catch { continue; }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const matched = re ? re.test(line) : line.includes(term);
      if (!matched) continue;
      hits += 1;
      const clipped = line.length > 200 ? line.slice(0, 200) + '…' : line;
      console.log(`${p}:${i + 1}: ${clipped}`);
      if (hits >= maxMatches) { console.log('(truncated)'); return; }
    }
  }
};
visit(dir, 0);
console.log(`-- ${hits} match(es)`);
