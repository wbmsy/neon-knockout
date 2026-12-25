import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(rootDir, process.argv[2] || 'dist');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, 'lib'), { recursive: true });

// Copy static frontend files
fs.cpSync(path.join(rootDir, 'public'), outDir, { recursive: true });

// Copy shared browser-safe modules
for (const file of ['gameEngine.mjs', 'qr.mjs']) {
  fs.copyFileSync(path.join(rootDir, 'lib', file), path.join(outDir, 'lib', file));
}

// Prevent Jekyll processing on GitHub Pages
fs.writeFileSync(path.join(outDir, '.nojekyll'), '');

console.log(`✅ Built static GitHub Pages bundle in ${outDir}`);
