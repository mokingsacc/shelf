// Writes shelf-extension.zip at the repo root from extension/ (the zip holds one "shelf-extension" folder), and yt-quiet.json
// (a copy of extension/quiet.json, served by Shelf's site so the extension can take a fixed hide list without a reinstall), and extension/quiet.js
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
const root = path.resolve(new URL('../', import.meta.url).pathname);
const out = path.join(root, 'shelf-extension.zip');
// quiet.js hands the list to guard.js (a page script cannot read a file of the extension without a warning from Chrome)
const quietText = fs.readFileSync(path.join(root, 'extension', 'quiet.json'), 'utf8');
fs.writeFileSync(path.join(root, 'extension', 'quiet.js'), '// Made by dev/pack-ext.mjs from quiet.json. Do not edit by hand.\nvar SHELF_QUIET = ' + JSON.stringify(JSON.parse(quietText)) + ';\n');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-ext-'));
fs.cpSync(path.join(root, 'extension'), path.join(tmp, 'shelf-extension'), { recursive: true });
fs.rmSync(out, { force: true });
let haveZip = true;
try { execFileSync('zip', ['-v'], { stdio: 'ignore' }); } catch (e) { haveZip = false; }
if (haveZip) execFileSync('zip', ['-r', '-q', '-X', out, 'shelf-extension'], { cwd: tmp });
else execFileSync('python3', ['-I', '-c', 'import sys, os, zipfile\nz = zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED)\nfor d, _, fs in os.walk("shelf-extension"):\n    for f in sorted(fs): z.write(os.path.join(d, f))\nz.close()', out], { cwd: tmp });
fs.rmSync(tmp, { recursive: true, force: true });
fs.copyFileSync(path.join(root, 'extension', 'quiet.json'), path.join(root, 'yt-quiet.json'));
console.log('wrote shelf-extension.zip', (fs.statSync(out).size / 1024).toFixed(1) + ' KB, and yt-quiet.json');
