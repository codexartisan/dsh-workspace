// List a directory inside the ASAR (or normal fs) via the ASAR-aware runtime.
// Usage: node listdir.cjs <dir...>
const fs = require('node:fs');
for (const dir of process.argv.slice(2)) {
  console.log(`== ${dir}`);
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { console.log(`   (error: ${e.message})`); continue; }
  for (const e of entries) console.log(`${e.isDirectory() ? 'd' : '-'} ${e.name}`);
}
