'use strict';
// Bluetooth (BlueZ) : recherche, appairage, connexion d'enceintes, casques, manettes, claviers…
//
// Tout passe par `bluetoothctl` (paquet bluez-utils), utilisable sans droits root par la session de l'écran.
// Le son Bluetooth est géré par PipeWire (module bluez5) : une enceinte connectée devient une sortie audio.
//
// Appairage : une session `bluetoothctl` interactive avec un « agent » qui répond tout seul aux demandes
// (confirmation du code : oui ; code PIN des vieux appareils : 0000). Un clavier peut afficher un code à
// taper sur le clavier lui-même : il est remonté à l'interface (onPasskey) pour être affiché à l'écran.

const { spawn, execFile } = require('node:child_process');

const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i;
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x01|\x02/g;
const clean = (s) => String(s || '').replace(ANSI_RE, '');

function ctl(args, timeout = 10000) {
  return new Promise((resolve) => {
    execFile('bluetoothctl', args, { timeout }, (err, stdout) => resolve({ ok: !err, out: clean(stdout) }));
  });
}

// « Device AA:BB:… Nom » -> [{ mac, name }]
function parseDevices(out) {
  const list = [];
  for (const line of clean(out).split('\n')) {
    // Invite (« [bluetooth]# ») et marques d'événement (« [NEW] ») possibles en début de ligne
    const m = /^(?:\[[^\]]*\]#?\s*)*Device\s+([0-9A-F:]{17})\s+(.*)$/i.exec(line.trim());
    if (m) list.push({ mac: m[1].toUpperCase(), name: m[2].trim() });
  }
  return list;
}

// Sortie de « bluetoothctl info » -> { name, icon, paired, connected, trusted, battery }
function parseInfo(out) {
  const text = clean(out);
  if (!/^Device\s/m.test(text) || /not available/i.test(text) || !/^\s*Paired:/m.test(text)) return null;
  const field = (k) => new RegExp(`^\\s*${k}:\\s*(.*)$`, 'm').exec(text)?.[1]?.trim();
  const yes = (k) => field(k) === 'yes';
  const battery = /Battery Percentage:\s*0x[0-9a-f]+\s*\((\d+)\)/i.exec(text)?.[1];
  return {
    name: field('Alias') || field('Name') || '',
    icon: field('Icon') || '',
    paired: yes('Paired'),
    bonded: yes('Bonded'),
    connected: yes('Connected'),
    trusted: yes('Trusted'),
    battery: battery ? Number(battery) : null,
  };
}

// Un nom qui n'est que l'adresse (« 31-C5-2B-… ») : appareil sans nom, sans intérêt pour l'utilisateur
const hasRealName = (d) => d.name && !/^([0-9A-F]{2}[-:]){5}[0-9A-F]{2}$/i.test(d.name);

// Type d'appareil à partir de l'icône BlueZ : audio (enceinte/casque), input (clavier, souris, manette), phone…
function kindOf(icon) {
  if (/audio|headset|headphone|speaker/.test(icon)) return 'audio';
  if (/input-(keyboard|mouse|gaming|tablet)/.test(icon)) return 'input';
  if (/phone/.test(icon)) return 'phone';
  if (/computer/.test(icon)) return 'computer';
  return 'other';
}

class Bluetooth {
  constructor() {
    this.scanning = false;
    this.found = new Map();   // mac -> appareil vu pendant la dernière recherche
  }

  static validMac(mac) { return typeof mac === 'string' && MAC_RE.test(mac); }

  async available() {
    const r = await ctl(['list']);
    return r.ok && /Controller\s/.test(r.out);
  }

  async #describe(mac, fallbackName) {
    const info = parseInfo((await ctl(['info', mac])).out);
    if (!info) return null;
    return { mac, ...info, name: info.name || fallbackName || mac, kind: kindOf(info.icon) };
  }

  /** État : { available, powered, scanning, devices: appareils appairés, found: appareils à proximité } */
  async state() {
    const show = await ctl(['show']);
    if (!show.ok || !/Controller\s/.test(show.out)) return { available: false };
    const powered = /^\s*Powered:\s*yes/m.test(show.out);
    const paired = parseDevices((await ctl(['devices', 'Paired'])).out);
    const devices = (await Promise.all(paired.map((d) => this.#describe(d.mac, d.name)))).filter(Boolean);
    const known = new Set(devices.map((d) => d.mac));
    const found = [...this.found.values()].filter((d) => !known.has(d.mac));
    return { available: true, powered, scanning: this.scanning, devices, found };
  }

  async power(on) {
    const r = await ctl(['power', on ? 'on' : 'off']);
    return r.ok && /succeeded/i.test(r.out);
  }

  /** Recherche des appareils à proximité (en mode appairage) pendant `seconds` secondes */
  async scan(seconds = 12) {
    if (this.scanning) return;
    this.scanning = true;
    this.found.clear();
    const proc = spawn('bluetoothctl', ['--timeout', String(seconds + 2), 'scan', 'on'], { stdio: 'ignore' });
    const done = new Promise((r) => proc.on('exit', r));
    try {
      // Les appareils découverts n'existent que pendant la recherche : on les lit avant qu'elle s'arrête
      for (let t = 0; t < seconds; t += 4) {
        await new Promise((r) => setTimeout(r, 4000));
        const list = parseDevices((await ctl(['devices'])).out);
        for (const d of list) {
          if (this.found.has(d.mac)) continue;
          const dev = await this.#describe(d.mac, d.name);
          if (dev && !dev.paired && hasRealName(dev)) this.found.set(d.mac, dev);
        }
      }
    } finally {
      await done;
      this.scanning = false;
    }
  }

  /**
   * Appairer, approuver puis connecter un appareil. onPasskey(code) : code à taper sur l'appareil (clavier).
   * Retour : { ok, error? }
   */
  pair(mac, { onPasskey } = {}) {
    return new Promise((resolve) => {
      const p = spawn('bluetoothctl', [], { stdio: ['pipe', 'pipe', 'pipe'] });
      let buf = '';
      let stage = 'find';
      let finished = false;
      const send = (cmd) => { if (!finished) p.stdin.write(`${cmd}\n`); };
      const finish = (res) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try { p.stdin.write('scan off\nquit\n'); } catch { /* déjà fermé */ }
        setTimeout(() => p.kill(), 1500);
        resolve(res);
      };
      const timer = setTimeout(() => finish({ ok: false, error: stage === 'find'
        ? 'Appareil introuvable : vérifiez qu’il est allumé et en mode appairage'
        : 'Pas de réponse de l’appareil' }), 60000);

      const step = () => {
        const text = clean(buf);
        const seen = text.split('\n').some((l) => l.toUpperCase().includes(`DEVICE ${mac.toUpperCase()}`) && !/not available/i.test(l));
        if (stage === 'find' && seen) {
          stage = 'pair'; buf = '';
          send(`pair ${mac}`);
        } else if (stage === 'pair') {
          if (/Request confirmation|Confirm passkey/i.test(text)) { buf = ''; send('yes'); return; }
          if (/Enter PIN code/i.test(text)) { buf = ''; send('0000'); return; }
          const pk = /Passkey:\s*(\d{6})/i.exec(text);
          if (pk) { onPasskey?.(pk[1]); buf = text.slice(pk.index + pk[0].length); }
          if (/Pairing successful|AlreadyExists|Paired: yes/i.test(text)) {
            stage = 'connect'; buf = '';
            send(`trust ${mac}`);
            send(`connect ${mac}`);
          } else if (/Failed to pair|AuthenticationFailed|AuthenticationCanceled|ConnectionAttemptFailed/i.test(text)) {
            finish({ ok: false, error: 'Appairage refusé par l’appareil' });
          }
        } else if (stage === 'connect') {
          if (/Connection successful|Connected: yes/i.test(text)) finish({ ok: true });
          // Appairé mais pas connecté (certains appareils se connectent seuls plus tard) : c'est un succès
          else if (/Failed to connect/i.test(text)) finish({ ok: true, warning: 'Appairé, mais pas encore connecté' });
        }
      };

      p.stdout.setEncoding('utf8');
      p.stdout.on('data', (d) => { buf += d; step(); });
      p.on('error', () => finish({ ok: false, error: 'Bluetooth indisponible' }));
      p.on('exit', () => finish({ ok: false, error: 'Bluetooth interrompu' }));
      send('agent KeyboardDisplay');
      send('default-agent');
      send('power on');
      // L'appareil doit avoir été vu récemment : nouvelle recherche, puis l'info dit s'il est connu
      send('scan on');
      send(`info ${mac}`);
    });
  }

  async connect(mac) {
    const r = await ctl(['connect', mac], 20000);
    return /Connection successful/i.test(r.out);
  }

  async disconnect(mac) {
    const r = await ctl(['disconnect', mac], 15000);
    return /Successful disconnected|not connected/i.test(r.out) || r.ok;
  }

  async remove(mac) {
    const r = await ctl(['remove', mac], 15000);
    return /Device has been removed|not available/i.test(r.out);
  }
}

/*
 * Son : quand une enceinte ou un casque Bluetooth se connecte (appairage, bouton « Connecter » ou
 * reconnexion automatique quand on le rallume), sa sortie audio devient la sortie par défaut et les sons
 * en cours (YouTube, Deezer, Jarvis…) y passent. Au démarrage, un appareil Bluetooth déjà connecté est
 * choisi de la même façon. Sans ça, PipeWire garde la sortie choisie avant (celle de la tablette). Au
 * débranchement, PipeWire revient tout seul sur la sortie de la tablette. Les casques USB ne sont pas
 * pris d'office : on peut n'en utiliser que le micro (profil « Mono Input » de la carte, retenu par
 * WirePlumber).
 */
const isBtSink = (name) => /^bluez_output\./.test(name);

function pactl(args) {
  return new Promise((resolve) => {
    execFile('pactl', args, { timeout: 5000 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

// « 62\tbluez_output.F8_5C_….1\tPipeWire\t… » -> Map(index -> nom)
function parseSinks(out) {
  const sinks = new Map();
  for (const line of String(out || '').split('\n')) {
    const [index, name] = line.split('\t');
    if (index && name && /^\d+$/.test(index)) sinks.set(index, name);
  }
  return sinks;
}

function followBluetoothAudio() {
  let sub = null;
  let known = new Map();
  const use = async (name) => {
    await pactl(['set-default-sink', name]);
    // les sons déjà en cours suivent (sinon ils restent sur l'ancienne sortie jusqu'à leur fin)
    for (const line of String((await pactl(['list', 'short', 'sink-inputs'])) || '').split('\n')) {
      const id = line.split('\t')[0];
      if (/^\d+$/.test(id)) await pactl(['move-sink-input', id, name]);
    }
  };
  const useNew = async () => {
    const out = await pactl(['list', 'short', 'sinks']);
    if (out == null) return;
    const sinks = parseSinks(out);
    const fresh = [...sinks].filter(([i, name]) => isBtSink(name) && !known.has(i));
    known = sinks;
    if (fresh.length) await use(fresh[fresh.length - 1][1]);
  };
  const start = async () => {
    known = parseSinks(await pactl(['list', 'short', 'sinks']));
    // appareil Bluetooth déjà connecté au démarrage, mais la sortie est restée sur la tablette : on le prend
    const current = String((await pactl(['get-default-sink'])) || '').trim();
    const headset = [...known.values()].filter(isBtSink).pop();
    if (headset && !isBtSink(current)) await use(headset);
    const p = spawn('pactl', ['subscribe'], { stdio: ['ignore', 'pipe', 'ignore'] });
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { if (/Event 'new' on sink #/.test(d)) setTimeout(useNew, 500); });
    // PipeWire redémarré (ou pas encore prêt) : on réessaie
    p.on('exit', () => { if (sub === p) { sub = null; setTimeout(start, 5000); } });
    p.on('error', () => {});
    sub = p;
  };
  start();
  return () => { const p = sub; sub = null; p?.kill(); };
}

module.exports = { Bluetooth, parseDevices, parseInfo, kindOf, hasRealName, parseSinks, isBtSink, followBluetoothAudio };
