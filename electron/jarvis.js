'use strict';
// Jarvis, l'assistant vocal (voir electron/jarvis/jarvis.py) : installation, lancement, relance en cas de
// plantage, réglages, et relais des messages entre le processus Python et l'interface.
//
//   ~/.local/share/frhios/jarvis       tout ce qui est téléchargé ou appris (voix, modèles, mémoire…) ;
//                                      installé par electron/jarvis/setup.sh, hors des versions de l'application
//   <userData>/jarvis.json             réglages (activé, mode, voix, sensibilité…)
//
// Le processus Python reçoit l'adresse et le jeton du Home Assistant local par son entrée standard
// (jamais en argument ni en variable d'environnement, visibles des autres processus).

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const DATA = process.env.JARVIS_HOME || path.join(os.homedir(), '.local', 'share', 'frhios', 'jarvis');
const PY = path.join(DATA, 'venv', 'bin', 'python');
const SCRIPT = path.join(__dirname, 'jarvis', 'jarvis.py');
const SETUP = path.join(__dirname, 'jarvis', 'setup.sh');

const DEFAULTS = {
  enabled: true, mode: 'auto', cloudModel: 'claude-haiku-5-5', voice: 'st:M2', address: 'Monsieur', threshold: 0.8,
  followup: 8, duck: 5, source: '', whisper: 'auto', memory: true, wake: true, subtitles: false, voiceOnly: true,
  bargeIn: true,
};
// valeurs permises pour chaque réglage modifiable depuis l'interface
const CHOICES = {
  enabled: [true, false], mode: ['auto', 'local'], cloudModel: ['claude-haiku-5-5', 'claude-sonnet-5-5'],
  voice: ['st:M1', 'st:M2', 'st:M3', 'st:M4', 'st:M5', 'upmc:1', 'upmc:0', 'tom:', 'siwis:'],
  address: ['Monsieur', 'Madame', 'Sir', ''], threshold: [0.65, 0.8, 0.9], followup: [5, 8, 12],
  duck: [5, 15, 30], whisper: ['auto', 'base', 'small'], memory: [true, false], wake: [true, false], subtitles: [false, true], voiceOnly: [true, false],
  bargeIn: [true, false],
};
const SOURCE_RE = /^[\w.:-]{0,200}$/;
const ENTITY_RE = /^[a-z_]+\.[a-z0-9_]+$/;

class Jarvis extends EventEmitter {
  constructor(settingsFile) {
    super();
    this.file = settingsFile;
    this.settings = { ...DEFAULTS, ...this.#read() };
    this.proc = null;
    this.installing = null;      // { step, total, label, log }
    this.state = 'off';
    this.status = null;
    this.memory = [];
    this.ha = null;              // { url, token }
    this.restarts = 0;
    this.timer = null;
    this.stopped = false;
  }

  #read() {
    try {
      const s = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Object.fromEntries(Object.entries(s).filter(([k, v]) => k in DEFAULTS && (k === 'source' ? SOURCE_RE.test(v) : CHOICES[k]?.includes(v))));
    } catch { return {}; }
  }

  #write() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.settings, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  installed() {
    return fs.existsSync(PY) && fs.existsSync(path.join(DATA, 'llama', 'llama-server')) && fs.existsSync(path.join(DATA, 'voices'));
  }

  info() {
    return {
      installed: this.installed(), installing: this.installing, running: Boolean(this.proc),
      state: this.state, status: this.status, memory: this.memory, settings: this.settings,
    };
  }

  #emit() { this.emit('info', this.info()); }

  setHA(ha) {
    const next = ha?.url && ha?.token ? { url: ha.url, token: ha.token } : null;
    if (JSON.stringify(next) === JSON.stringify(this.ha)) return;
    this.ha = next;
    this.#config();
  }

  set(changes) {
    for (const [k, v] of Object.entries(changes || {})) {
      if (k === 'source' ? (typeof v === 'string' && SOURCE_RE.test(v)) : CHOICES[k]?.includes(v)) this.settings[k] = v;
    }
    this.#write();
    if (!this.settings.enabled) this.stop();
    else if (!this.proc) this.start();
    else this.#config();
    this.#emit();
    return this.info();
  }

  #send(msg) {
    if (!this.proc?.stdin.writable) return false;
    this.proc.stdin.write(`${JSON.stringify(msg)}\n`);
    return true;
  }

  #config() {
    const { enabled, ...settings } = this.settings;
    this.#send({ cmd: 'config', settings, ha: this.ha || undefined });
  }

  command(msg) {
    const allowed = { listen: 1, cancel: 1, text: 1, enroll: 1, retrain: 1, status: 1, memory: 1, preview: 1, scope: 1, heard: 1, correct: 1, learn: 1, webtrain: 1, tasks: 1, apply: 1 };
    if (!msg || !allowed[msg.cmd]) return false;
    const clean = { cmd: msg.cmd };
    if (msg.cmd === 'text') clean.text = String(msg.text || '').slice(0, 1000);
    if (msg.cmd === 'status') clean.cloud = Boolean(msg.cloud);
    if (msg.cmd === 'retrain') clean.big = msg.big === true;
    if (msg.cmd === 'correct') {
      if (!/^\d{8}-\d{6}$/.test(String(msg.id))) return false;
      clean.id = String(msg.id);
      clean.text = String(msg.text || '').slice(0, 300);
    }
    if (msg.cmd === 'preview') {
      if (!CHOICES.voice.includes(msg.voice)) return false;
      clean.voice = msg.voice;
    }
    if (msg.cmd === 'scope') {
      // appareils liés à un AUTRE réseau que l'actuel : Jarvis n'y touche pas ; gardés pour les relances du processus
      clean.hidden = Array.isArray(msg.hidden) ? msg.hidden.filter((e) => typeof e === 'string' && ENTITY_RE.test(e)).slice(0, 5000) : [];
      this.scope = clean;
    }
    if (msg.cmd === 'memory') {
      clean.op = ['list', 'delete', 'clear'].includes(msg.op) ? msg.op : 'list';
      if (Number.isInteger(msg.index) && msg.index >= 0) clean.index = msg.index;
    }
    return this.#send(clean);
  }

  start() {
    this.stopped = false;
    clearTimeout(this.timer);
    if (this.proc || !this.settings.enabled || !this.installed() || this.installing) return;
    const child = spawn(PY, ['-I', SCRIPT], {
      cwd: DATA, env: { ...process.env, JARVIS_HOME: DATA, PYTHONUNBUFFERED: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = child;
    this.state = 'loading';
    const started = Date.now();
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        this.#onEvent(ev);
      }
    });
    let errTail = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (t) => { errTail = (errTail + t).slice(-2000); });
    child.on('error', () => {});
    child.on('close', (code) => {
      if (this.proc !== child) return;
      this.proc = null;
      this.state = 'off';
      if (code && errTail.trim()) console.error(`jarvis : arrêt (code ${code}) : ${errTail.trim().split('\n').slice(-3).join(' | ')}`);
      this.#emit();
      if (this.stopped || !this.settings.enabled) return;
      // relance, de plus en plus espacée si le plantage se répète
      this.restarts = Date.now() - started > 120000 ? 0 : this.restarts + 1;
      this.timer = setTimeout(() => this.start(), Math.min(120000, 3000 * 2 ** this.restarts));
    });
    child.stdin.on('error', () => {});
    this.#config();
    if (this.scope) this.#send(this.scope);
    this.command({ cmd: 'memory', op: 'list' });
    this.command({ cmd: 'heard' });
    this.command({ cmd: 'tasks' });
    this.#emit();
  }

  #onEvent(ev) {
    switch (ev.ev) {
      case 'state': this.state = ev.state; break;
      case 'status': this.status = ev; break;
      case 'memory': this.memory = Array.isArray(ev.facts) ? ev.facts : []; break;
      case 'log': console.log(`jarvis : ${ev.msg}`); return;
      default: break;
    }
    this.emit('event', ev);
    if (ev.ev === 'state' || ev.ev === 'status' || ev.ev === 'memory') this.#emit();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      this.state = 'off';
      try { p.stdin.end(); } catch { /* déjà fermé */ }
      setTimeout(() => { try { p.kill('SIGTERM'); } catch { /* déjà arrêté */ } }, 1500);
    }
    this.#emit();
  }

  /** Installe Jarvis (ou seulement un meilleur modèle d'IA locale avec models = true). */
  install(models = false) {
    if (this.installing) return Promise.resolve({ ok: false, error: 'Installation déjà en cours' });
    fs.mkdirSync(DATA, { recursive: true });
    this.installing = { step: 0, total: models ? 1 : 7, label: 'Démarrage…', log: '' };
    this.stop();
    this.#emit();
    return new Promise((resolve) => {
      const child = spawn('sh', [SETUP, ...(models ? ['--models'] : [])], {
        cwd: DATA, env: { ...process.env, JARVIS_HOME: DATA }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let buf = '';
      let error = '';
      const onLine = (line) => {
        let m;
        if ((m = /^STEP (\d+) (\d+) (.*)$/.exec(line))) Object.assign(this.installing, { step: +m[1], total: +m[2], label: m[3] });
        else if ((m = /^ERR (.*)$/.exec(line))) error = m[1];
        else if ((m = /^INFO (.*)$/.exec(line))) {
          let d = null; try { d = JSON.parse(m[1]); } catch { /* texte simple */ }
          this.installing.log = d?.step ? trainLabel(d) : m[1];
        }
        this.#emit();
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (t) => {
        buf += t;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
      });
      child.stderr.on('data', () => {});
      child.on('error', (e) => { error = e.message; });
      child.on('close', (code) => {
        this.installing = null;
        const ok = code === 0 && !error;
        this.#emit();
        this.settings.enabled = true;
        this.#write();
        this.start();
        resolve(ok ? { ok: true } : { ok: false, error: error || `échec (code ${code})` });
      });
    });
  }
}

/** Texte lisible pour une étape d'entraînement du mot d'éveil (train_wake.py). */
function trainLabel(d) {
  const pct = d.total ? ` ${Math.round((100 * d.fait) / d.total)} %` : '';
  return {
    voix: 'Préparation des voix', jarvis: `Fabrication des « Jarvis »${pct}`, phrases: `Phrases sans « Jarvis »${pct}`,
    enregistrements: 'Ajout de tes enregistrements', extraits: 'Préparation des extraits', empreintes: `Analyse des sons${pct}`,
    validation: 'Vérification', ecoute: 'Écoute de longues conversations', negatifs_difficiles: 'Correction des fausses alertes',
    resultat: 'Derniers réglages', fini: 'Terminé',
  }[d.step] || d.step;
}

module.exports = { Jarvis, trainLabel, CHOICES, DEFAULTS };
