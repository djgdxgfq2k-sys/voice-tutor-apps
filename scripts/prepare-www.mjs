// Copies the tutor's web UI into www/ for the native app bundle.
// Works in both layouts:
//   private repo: mobile/ next to ../public and ../src/corrections.js
//   public build repo: web/ (already contains shared/corrections.js)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(here, 'www');
const candidates = [path.join(here, 'web'), path.join(here, '..', 'public')];
const src = candidates.find((p) => fs.existsSync(path.join(p, 'index.html')));
if (!src) throw new Error('Web UI not found (expected ./web or ../public)');

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(src, out, { recursive: true });
const shared = path.join(out, 'shared', 'corrections.js');
if (!fs.existsSync(shared)) {
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  fs.copyFileSync(path.join(here, '..', 'src', 'corrections.js'), shared);
}
// Mobile niceties: no pinch-zoom jumps while talking.
const idx = path.join(out, 'index.html');
fs.writeFileSync(idx, fs.readFileSync(idx, 'utf8').replace(/<meta name="viewport"[^>]*>/, '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1" />'));
console.log(`www prepared from ${path.relative(here, src) || '.'}`);
