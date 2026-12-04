// Le serveur local de l'interface (electron/main.js) ne sert correctement que les extensions de sa table
// MIME : un module importé avec une autre extension (.mjs par exemple) est refusé par le navigateur et
// l'interface ne démarre pas (retour automatique à la version précédente sur l'appareil).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const main = fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8');
const mimeBlock = /const MIME = \{([\s\S]*?)\};/.exec(main)?.[1] || '';
const served = new Set([...mimeBlock.matchAll(/'(\.[a-z0-9]+)'\s*:/g)].map((m) => m[1]));

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);
}

test('la table MIME du serveur local est lisible', () => {
  assert.ok(served.has('.js') && served.has('.html') && served.has('.css'));
});

test('chaque fichier importé ou chargé par l\'interface a un type MIME connu', () => {
  const problems = [];
  for (const file of walk(path.join(root, 'app')).filter((f) => /\.(js|html)$/.test(f))) {
    const src = fs.readFileSync(file, 'utf8');
    const refs = [
      ...src.matchAll(/\bimport\s+(?:[^'"]*?from\s+)?['"](\.{1,2}\/[^'"]+)['"]/g),
      ...src.matchAll(/\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g),
      ...src.matchAll(/<script[^>]*\bsrc=["']([^"':]+)["']/g),
      ...src.matchAll(/<link[^>]*\bhref=["']([^"':#]+)["']/g),
    ].map((m) => m[1]);
    for (const ref of refs) {
      const ext = path.extname(ref.split('?')[0]).toLowerCase();
      if (!served.has(ext)) problems.push(`${path.relative(root, file)} → ${ref}`);
      const target = path.resolve(path.dirname(file), ref.split('?')[0]);
      if (!fs.existsSync(target)) problems.push(`${path.relative(root, file)} → ${ref} (introuvable)`);
    }
  }
  assert.deepEqual(problems, []);
});
