// Bloqueur de pubs de YouTube (electron/ublock.js) : téléchargement, mise en place au lancement suivant,
// vérification hebdomadaire, échecs sans conséquence.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Ublock } = require('../electron/ublock.js');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ublock-'));
const ZIP = Buffer.from('fake zip');

function fakeNet(tag, { calls = [], ok = true } = {}) {
  return async (url) => {
    calls.push(url);
    if (!ok) return { ok: false, status: 503 };
    if (url.includes('api.github.com')) {
      return { ok: true, json: async () => ({ tag_name: tag, assets: [
        { name: `uBOLite_${tag}.firefox.signed.xpi`, size: 1, browser_download_url: 'https://x/ff' },
        { name: `uBOLite_${tag}.chromium.zip`, size: ZIP.length, browser_download_url: `https://x/${tag}.zip` },
      ] }) };
    }
    return { ok: true, arrayBuffer: async () => ZIP };
  };
}
// « Décompression » : écrit un manifest qui contient le nom de l'archive téléchargée
const fakeExtract = (tag) => async (_zip, dest) => fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify({ tag }));
const manifestTag = (p) => JSON.parse(fs.readFileSync(path.join(p, 'manifest.json'), 'utf8')).tag;

test('premier lancement : rien à charger, la version téléchargée sert au lancement suivant', async () => {
  const dir = tmpDir();
  const u = new Ublock({ dir, fetchImpl: fakeNet('1.0'), extract: fakeExtract('1.0') });
  assert.equal(u.prepare(), null);
  assert.equal(await u.refresh(), true);
  const p = u.prepare();
  assert.equal(p, path.join(dir, 'current'));
  assert.equal(manifestTag(p), '1.0');
  assert.equal(fs.existsSync(path.join(dir, 'pending')), false);
});

test('vérification au plus une fois par semaine', async () => {
  const dir = tmpDir();
  let now = 1_000_000;
  const calls = [];
  const u = new Ublock({ dir, fetchImpl: fakeNet('1.0', { calls }), extract: fakeExtract('1.0'), now: () => now });
  await u.refresh(); u.prepare();
  const n = calls.length;
  now += 24 * 3600 * 1000;
  assert.equal(await u.refresh(), false);
  assert.equal(calls.length, n);
  now += 7 * 24 * 3600 * 1000;
  assert.equal(await u.refresh(), false); // même version : seule l'API est appelée
  assert.equal(calls.length, n + 1);
});

test('nouvelle version : préparée à côté, le chemin utilisé ne change pas', async () => {
  const dir = tmpDir();
  let now = 0;
  await new Ublock({ dir, fetchImpl: fakeNet('1.0'), extract: fakeExtract('1.0'), now: () => now }).refresh();
  const u1 = new Ublock({ dir, now: () => now });
  const p1 = u1.prepare();
  now += 8 * 24 * 3600 * 1000;
  const u2 = new Ublock({ dir, fetchImpl: fakeNet('2.0'), extract: fakeExtract('2.0'), now: () => now });
  assert.equal(await u2.refresh(), true);
  assert.equal(manifestTag(p1), '1.0'); // Chromium en cours : fichiers intacts
  const p2 = u2.prepare();
  assert.equal(p2, p1);
  assert.equal(manifestTag(p2), '2.0');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).tag, '2.0');
});

test('réseau absent ou archive invalide : aucune erreur, l\'extension en place reste', async () => {
  const dir = tmpDir();
  const u = new Ublock({ dir, fetchImpl: fakeNet('1.0'), extract: fakeExtract('1.0'), now: () => 0 });
  await u.refresh(); u.prepare();
  const later = () => 30 * 24 * 3600 * 1000;
  assert.equal(await new Ublock({ dir, fetchImpl: fakeNet('2.0', { ok: false }), now: later }).refresh(), false);
  assert.equal(await new Ublock({ dir, fetchImpl: fakeNet('2.0'), extract: async () => {}, now: later }).refresh(), false);
  const p = new Ublock({ dir }).prepare();
  assert.equal(manifestTag(p), '1.0');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['current', 'state.json']);
});
