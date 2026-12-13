/*
 * Hygiène de la session :
 *  - journal des événements qui survit aux redémarrages (~/.local/state/frhios/events.log) : démarrage,
 *    interface chargée, plantages de rendu ou de sous-processus, fenêtre figée, arrêt. /tmp/frhios-app.log est
 *    effacé à chaque démarrage : sans ce journal, impossible de savoir après coup pourquoi l'interface n'est pas
 *    apparue. Jarvis s'en sert pour « analyse le plantage ».
 *  - au démarrage, arrêt des programmes laissés par une interface précédente : quand l'interface est relancée
 *    (mise à jour, déploiement), sway lance une nouvelle « portée » systemd (app-frhios-N.scope) mais les
 *    enfants de l'ancienne (terminal et session Claude, Jarvis, pactl…) pouvaient rester en vie et s'accumuler
 *    (jusqu'à 14 Go de mémoire après plusieurs relances).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STATE_DIR = path.join(os.homedir(), '.local/state/frhios');
const EVENTS = path.join(STATE_DIR, 'events.log');
const MAX = 512 * 1024;

function event(msg) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    try {
      if (fs.statSync(EVENTS).size > MAX) fs.renameSync(EVENTS, `${EVENTS}.1`);
    } catch { /* pas encore de journal */ }
    const d = new Date();
    const t = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().replace('T', ' ').slice(0, 19); // heure locale
    fs.appendFileSync(EVENTS, `${t} ${String(msg).replace(/\s+/g, ' ').slice(0, 600)}\n`);
  } catch { /* journal impossible : sans conséquence */ }
}

/** Chemin du groupe de contrôle (cgroup v2) d'un processus. */
function cgroupOf(pid = 'self') {
  try {
    const line = fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8').split('\n').find((l) => l.startsWith('0::'));
    return line ? line.slice(3) : null;
  } catch { return null; }
}

/** Programmes des anciennes portées « app-frhios-N.scope » (sœurs de la nôtre) : [{scope, pid, cmd}] */
function leftovers(root = '/sys/fs/cgroup', own = cgroupOf()) {
  if (!own || !/\/app-frhios-\d+\.scope$/.test(own)) return [];
  const parent = path.posix.dirname(own);
  const out = [];
  let names = [];
  try { names = fs.readdirSync(path.join(root, parent)); } catch { return []; }
  for (const name of names) {
    if (!/^app-frhios-\d+\.scope$/.test(name) || `${parent}/${name}` === own) continue;
    let pids = [];
    try { pids = fs.readFileSync(path.join(root, parent, name, 'cgroup.procs'), 'utf8').split('\n').filter(Boolean); } catch { continue; }
    for (const pid of pids) {
      let cmd = '';
      try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim(); } catch { /* déjà parti */ }
      out.push({ scope: name, pid: Number(pid), cmd });
    }
  }
  return out;
}

function cleanupOldSessions() {
  const left = leftovers();
  if (!left.length) return 0;
  event(`anciens programmes arrêtés : ${left.map((l) => `${l.pid} ${l.cmd.slice(0, 60)}`).join(' | ')}`);
  for (const l of left) { try { process.kill(l.pid, 'SIGTERM'); } catch { /* déjà parti */ } }
  setTimeout(() => {
    for (const l of left) { try { process.kill(l.pid, 'SIGKILL'); } catch { /* parti */ } }
  }, 4000).unref();
  return left.length;
}

module.exports = { event, cleanupOldSessions, leftovers, cgroupOf, EVENTS };
