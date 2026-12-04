'use strict';
// Bloqueur de publicités pour YouTube : uBlock Origin Lite, chargé dans le Chromium de youtube-window.js
// avec --load-extension (pas besoin du Chrome Web Store ni des droits root).
//
// Pourquoi « Lite » : Chromium n'accepte plus les extensions « Manifest V2 » comme uBlock Origin
// classique. uBlock Origin Lite est sa version officielle actuelle (même auteur). Chargée ainsi, elle
// reçoit d'office l'accès à tous les sites : elle démarre donc en mode de filtrage « optimal »,
// celui qui bloque les pubs de YouTube.
//
// L'extension n'est pas livrée avec l'application : elle est téléchargée depuis ses versions officielles
// (github.com/uBlockOrigin/uBOL-home), puis vérifiée chaque semaine (ses listes de filtres sont incluses
// dans chaque version). Le chemin de l'extension doit rester le même (Chromium en tire son identifiant,
// donc ses réglages) et ses fichiers ne doivent pas changer pendant que Chromium tourne : une nouvelle
// version est préparée à côté (« pending ») et mise en place au lancement suivant de Chromium.
//
//   ~/.local/share/frhios/ublock/current   extension utilisée
//   ~/.local/share/frhios/ublock/pending   nouvelle version, installée au prochain lancement
//   ~/.local/share/frhios/ublock/state.json { tag, pendingTag, checked }

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');

const RELEASES = 'https://api.github.com/repos/uBlockOrigin/uBOL-home/releases/latest';
const ASSET = /^uBOLite_[\w.-]+\.chromium\.zip$/;
const REFRESH_MS = 7 * 24 * 3600 * 1000;
const DEFAULT_DIR = path.join(os.homedir(), '.local', 'share', 'frhios', 'ublock');

const hasManifest = (dir) => fs.existsSync(path.join(dir, 'manifest.json'));

// Décompression avec bsdtar (libarchive, toujours présent sur Arch)
const bsdtar = (zip, dest) => new Promise((resolve, reject) => {
  execFile('bsdtar', ['-xf', zip, '-C', dest], { timeout: 60000 }, (err) => (err ? reject(err) : resolve()));
});

class Ublock {
  constructor({ dir = DEFAULT_DIR, fetchImpl = (...a) => fetch(...a), extract = bsdtar, now = () => Date.now() } = {}) {
    this.dir = dir;
    this.fetch = fetchImpl;
    this.extract = extract;
    this.now = now;
    this.busy = null;
  }

  #state() {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, 'state.json'), 'utf8')) || {}; } catch { return {}; }
  }

  #saveState(patch) {
    const next = { ...this.#state(), ...patch };
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = path.join(this.dir, 'state.json.tmp');
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    fs.renameSync(tmp, path.join(this.dir, 'state.json'));
  }

  /** Juste avant de lancer Chromium : met en place une version préparée, renvoie le dossier de l'extension (ou null). */
  prepare() {
    const current = path.join(this.dir, 'current');
    const pending = path.join(this.dir, 'pending');
    try {
      if (hasManifest(pending)) {
        const old = path.join(this.dir, '.old');
        fs.rmSync(old, { recursive: true, force: true });
        if (fs.existsSync(current)) fs.renameSync(current, old);
        fs.renameSync(pending, current);
        fs.rmSync(old, { recursive: true, force: true });
        const st = this.#state();
        this.#saveState({ tag: st.pendingTag || st.tag || '', pendingTag: null });
      }
    } catch (err) {
      console.error('[ublock] mise en place impossible :', err.message);
    }
    return hasManifest(current) ? current : null;
  }

  /** Télécharge la dernière version si besoin (au plus une vérification par semaine). Ne lève jamais d'erreur. */
  refresh() {
    if (!this.busy) {
      this.busy = this.#refresh()
        .catch((err) => { console.error('[ublock] mise à jour impossible :', err.message); return false; })
        .finally(() => { this.busy = null; });
    }
    return this.busy;
  }

  async #refresh() {
    const st = this.#state();
    const installed = hasManifest(path.join(this.dir, 'current'));
    if (installed && st.checked && this.now() - st.checked < REFRESH_MS) return false;

    const res = await this.fetch(RELEASES, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`GitHub : HTTP ${res.status}`);
    const rel = await res.json();
    const tag = String(rel.tag_name || '');
    const asset = (rel.assets || []).find((a) => ASSET.test(a.name || ''));
    if (!tag || !asset) throw new Error('version sans archive Chromium');
    if ((installed && st.tag === tag) || (st.pendingTag === tag && hasManifest(path.join(this.dir, 'pending')))) {
      this.#saveState({ checked: this.now() });
      return false;
    }

    const zipRes = await this.fetch(asset.browser_download_url);
    if (!zipRes.ok) throw new Error(`téléchargement : HTTP ${zipRes.status}`);
    const buf = Buffer.from(await zipRes.arrayBuffer());
    if (asset.size && buf.length !== asset.size) throw new Error('archive incomplète');

    fs.mkdirSync(this.dir, { recursive: true });
    const zip = path.join(this.dir, '.download.zip');
    const tmp = path.join(this.dir, '.extract');
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp);
    try {
      fs.writeFileSync(zip, buf);
      await this.extract(zip, tmp);
      if (!hasManifest(tmp)) throw new Error('archive sans manifest.json');
      const pending = path.join(this.dir, 'pending');
      fs.rmSync(pending, { recursive: true, force: true });
      fs.renameSync(tmp, pending);
    } finally {
      fs.rmSync(zip, { force: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    this.#saveState({ pendingTag: tag, checked: this.now() });
    return true;
  }
}

module.exports = { Ublock };
