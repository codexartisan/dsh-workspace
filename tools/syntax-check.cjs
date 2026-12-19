// Syntax-check plugin client files without executing them.
const fs = require('node:fs');
let failed = false;
for (const file of process.argv.slice(2)) {
  const src = fs.readFileSync(file, 'utf8');
  try {
    // Compile-only: no execution, so browser globals are never touched.
    new Function(src);
    console.log(`OK   ${file}`);
  } catch (error) {
    failed = true;
    console.log(`FAIL ${file}: ${error.message}`);
  }
}
process.exitCode = failed ? 1 : 0;
