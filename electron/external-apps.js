'use strict';
// Applis « externes » : les fenêtres ouvertes depuis le terminal (firefox, foot…), hors FrHiOS et YouTube.
//
// Sous sway, une telle fenêtre partage l'écran avec l'interface (côte à côte). Ce module :
//  - suit ces fenêtres (événements « window » de sway) et prévient l'interface (barre des applis) ;
//  - envoie les touches du clavier à l'écran à l'appli choisie (`wtype`, comme pour YouTube), après lui avoir
//    redonné le focus : toucher une touche du clavier de FrHiOS donne en effet le focus à FrHiOS ;
//  - « plein écran » : l'appli flotte par-dessus la zone de contenu de FrHiOS (la barre de gauche, la barre du
//    haut et le clavier à l'écran restent visibles et utilisables au doigt) ; « côte à côte » : retour au partage
//    de l'écran ; quitter la page de l'appli la range (scratchpad de sway), elle continue de tourner.
//
// Disponible seulement sous sway (variable SWAYSOCK).

const { spawn, execFile } = require('node:child_process');
const { EventEmitter } = require('node:events');

// Fenêtres qui ne sont pas des applis externes : FrHiOS et le Chromium de YouTube (youtube-window.js)
const INTERNAL = [/^frhios$/, /^chrome-www\.youtube\.com__/];

const run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 10000 }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout || '') }));
});

async function sway(command) {
  const r = await run('swaymsg', ['-t', 'command', '-r', command]);
  try { return JSON.parse(r.stdout).every((x) => x.success); } catch { return false; }
}

// Fenêtres (feuilles de l'arbre de sway) : [{ id, appId, name, focused, floating, scratchpad }]
function leaves(tree) {
  const out = [];
  const walk = (n, inScratch) => {
    const scratch = inScratch || n.name === '__i3_scratch';
    const kids = [...(n.nodes || []), ...(n.floating_nodes || [])];
    if ((n.type === 'con' || n.type === 'floating_con') && !kids.length && n.pid) {
      out.push({ id: n.id, appId: n.app_id || n.window_properties?.class || '', name: n.name || '', focused: Boolean(n.focused), floating: n.type === 'floating_con', scratchpad: scratch });
    }
    kids.forEach((k) => walk(k, scratch));
  };
  walk(tree, false);
  return out;
}

const isExternal = (w) => !INTERNAL.some((re) => re.test(w.appId));

// Découpe un flux de JSON concaténés (swaymsg -m) en objets
function jsonStream(onObject) {
  let buf = '';
  let depth = 0;
  let inStr = false;
  let esc = false;
  let start = -1;
  let pos = 0;              // caractères de `buf` déjà analysés (un objet peut arriver en plusieurs morceaux)
  return (chunk) => {
    buf += chunk;
    for (let i = pos; i < buf.length; i++) {
      const c = buf[i];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') { if (depth++ === 0) start = i; }
      else if (c === '}' && depth > 0 && --depth === 0) {
        try { onObject(JSON.parse(buf.slice(start, i + 1))); } catch { /* ignoré */ }
        buf = buf.slice(i + 1); i = -1; start = -1;
      }
    }
    if (depth === 0) buf = '';
    pos = buf.length;
  };
}

class ExternalApps extends EventEmitter {
  constructor() {
    super();
    this.apps = new Map();   // id -> { id, appId, name, mode: 'tiled' | 'embedded' | 'hidden' }
    this.focused = null;     // id de l'appli externe qui a le focus (null : FrHiOS ou YouTube)
    this.rect = null;        // zone de contenu de FrHiOS (plein écran des applis)
    this.embedded = null;    // appli affichée en « plein écran »
    this.sub = null;
    this.timer = null;
  }

  static available() { return Boolean(process.env.SWAYSOCK); }

  start() {
    this.refresh();
    const sub = spawn('swaymsg', ['-t', 'subscribe', '-m', '-r', '["window"]'], { stdio: ['ignore', 'pipe', 'ignore'] });
    sub.stdout.setEncoding('utf8');
    sub.stdout.on('data', jsonStream((ev) => this.#onEvent(ev)));
    sub.on('exit', () => { if (this.sub === sub) { this.sub = null; setTimeout(() => this.start(), 3000); } });
    this.sub = sub;
    // Filet de sécurité (événement manqué) : relecture de l'arbre de temps en temps
    clearInterval(this.timer);
    this.timer = setInterval(() => this.refresh(), 10000);
  }

  stop() { clearInterval(this.timer); const s = this.sub; this.sub = null; s?.kill(); }

  state() {
    return { apps: [...this.apps.values()].map(({ id, appId, name, mode }) => ({ id, appId, name, mode })), focused: this.focused, embedded: this.embedded };
  }

  #emit() { this.emit('state', this.state()); }

  async refresh() {
    const r = await run('swaymsg', ['-t', 'get_tree', '-r']);
    let tree; try { tree = JSON.parse(r.stdout); } catch { return; }
    const wins = leaves(tree).filter(isExternal);
    const seen = new Set();
    for (const w of wins) {
      seen.add(w.id);
      const prev = this.apps.get(w.id);
      const mode = w.scratchpad ? 'hidden' : (prev?.mode === 'embedded' && w.floating ? 'embedded' : 'tiled');
      this.apps.set(w.id, { id: w.id, appId: w.appId, name: w.name, mode });
    }
    for (const id of [...this.apps.keys()]) if (!seen.has(id)) this.#gone(id);
    const f = wins.find((w) => w.focused);
    if (f) this.focused = f.id;
    else if (leaves(tree).some((w) => w.focused)) this.focused = null;
    this.#emit();
  }

  #gone(id) {
    this.apps.delete(id);
    if (this.focused === id) this.focused = null;
    if (this.embedded === id) this.embedded = null;
  }

  #onEvent(ev) {
    const c = ev.container || {};
    const w = { id: c.id, appId: c.app_id || c.window_properties?.class || '', name: c.name || '' };
    if (!w.id) return;
    if (ev.change === 'close') {
      if (this.apps.has(w.id)) { this.#gone(w.id); this.#emit(); }
      return;
    }
    if (!isExternal(w)) {
      // FrHiOS (ou YouTube) reprend le focus : l'appli garde son rôle de cible du clavier,
      // c'est l'interface qui décide (contact ailleurs que sur le clavier = retour à FrHiOS)
      if (ev.change === 'focus' && this.focused !== null) { this.focused = null; this.#emit(); }
      return;
    }
    const prev = this.apps.get(w.id);
    if (ev.change === 'new' || !prev) this.apps.set(w.id, { ...w, mode: 'tiled' });
    else if (ev.change === 'title') prev.name = w.name;
    if (ev.change === 'focus' || ev.change === 'new') {
      this.focused = w.id;
      this.emit('app-focus', w.id);
    }
    this.#emit();
  }

  /* ----- Clavier à l'écran ----- */

  async type(id, text, mods = []) {
    if (!this.apps.has(id)) return false;
    await sway(`[con_id=${id}] focus`);
    // Avec modificateur (Ctrl+lettre) : -M ctrl <texte> -m ctrl ; sinon « -- » protège un texte commençant par « - »
    const args = mods.length
      ? [...mods.flatMap((m) => ['-M', m]), text, ...[...mods].reverse().flatMap((m) => ['-m', m])]
      : ['--', text];
    await run('wtype', args);
    return true;
  }

  async key(id, name, mods = []) {
    if (!this.apps.has(id)) return false;
    await sway(`[con_id=${id}] focus`);
    await run('wtype', [...mods.flatMap((m) => ['-M', m]), '-k', name, ...[...mods].reverse().flatMap((m) => ['-m', m])]);
    return true;
  }

  /* ----- Affichage ----- */

  // Plein écran : par-dessus la zone de contenu de FrHiOS
  async embed(id, rect) {
    const app = this.apps.get(id);
    if (!app) return false;
    if (rect) this.rect = rect;
    if (!this.rect) return false;
    // Une seule appli en plein écran : la précédente est rangée
    if (this.embedded && this.embedded !== id && this.apps.has(this.embedded)) await this.hide(this.embedded);
    if (app.mode === 'hidden') await sway(`[con_id=${id}] scratchpad show`);
    const { x, y, width, height } = this.rect;
    await sway(`[con_id=${id}] floating enable, border none, resize set width ${width} px height ${height} px, move absolute position ${x} ${y}, focus`);
    app.mode = 'embedded';
    this.embedded = id;
    this.#emit();
    return true;
  }

  async setRect(rect) {
    this.rect = rect;
    if (this.embedded && this.apps.get(this.embedded)?.mode === 'embedded') {
      const { x, y, width, height } = rect;
      await sway(`[con_id=${this.embedded}] resize set width ${width} px height ${height} px, move absolute position ${x} ${y}`);
    }
  }

  // Rangée (la page de FrHiOS reprend tout l'écran) ; l'appli continue de tourner
  async hide(id) {
    const app = this.apps.get(id);
    if (!app || app.mode === 'hidden') return;
    await sway(`[con_id=${id}] move scratchpad`);
    app.mode = 'hidden';
    if (this.embedded === id) this.embedded = null;
    await sway('[app_id="^frhios$"] focus');
    this.#emit();
  }

  // Côte à côte avec FrHiOS (disposition de sway)
  async tile(id) {
    const app = this.apps.get(id);
    if (!app) return;
    if (app.mode === 'hidden') await sway(`[con_id=${id}] scratchpad show`);
    await sway(`[con_id=${id}] floating disable, focus`);
    app.mode = 'tiled';
    if (this.embedded === id) this.embedded = null;
    this.#emit();
  }

  async close(id) {
    if (!this.apps.has(id)) return;
    await sway(`[con_id=${id}] kill`);
  }
}

module.exports = { ExternalApps, leaves, isExternal, jsonStream };
