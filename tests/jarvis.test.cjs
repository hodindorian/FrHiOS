// Jarvis (electron/jarvis.js) : réglages filtrés, commandes autorisées vers le processus Python
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.JARVIS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
const { Jarvis, trainLabel, DEFAULTS } = require('../electron/jarvis.js');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-set-')), 'jarvis.json');

test('réglages : valeurs par défaut, valeurs inconnues ou hors liste ignorées', () => {
  const f = tmpFile();
  fs.writeFileSync(f, JSON.stringify({ mode: 'local', duck: 7, voice: '../../etc/passwd', followup: 12, pirate: 1, source: 'bad source;rm' }));
  const j = new Jarvis(f);
  assert.equal(j.settings.mode, 'local');
  assert.equal(j.settings.followup, 12);
  assert.equal(j.settings.duck, DEFAULTS.duck);
  assert.equal(j.settings.voice, DEFAULTS.voice);
  assert.equal(j.settings.source, DEFAULTS.source);
  assert.equal('pirate' in j.settings, false);
});

test('set() garde seulement les choix permis et les enregistre', () => {
  const f = tmpFile();
  const j = new Jarvis(f);
  j.set({ enabled: false, cloudModel: 'claude-sonnet-5-5', threshold: 0.12, source: 'alsa_input.usb-Seeed_ReSpeaker-00.analog-stereo' });
  assert.equal(j.settings.cloudModel, 'claude-sonnet-5-5');
  assert.equal(j.settings.threshold, DEFAULTS.threshold);
  assert.equal(j.settings.source, 'alsa_input.usb-Seeed_ReSpeaker-00.analog-stereo');
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).cloudModel, 'claude-sonnet-5-5');
});

test('commandes : seulement celles prévues, champs nettoyés', () => {
  const j = new Jarvis(tmpFile());
  const sent = [];
  j.proc = { stdin: { writable: true, write: (l) => sent.push(JSON.parse(l)) } };
  assert.equal(j.command({ cmd: 'shell', text: 'rm -rf /' }), false);
  assert.equal(j.command({ cmd: 'text', text: 'x'.repeat(5000), extra: 1 }), true);
  assert.equal(j.command({ cmd: 'memory', op: 'drop', index: -3 }), true);
  assert.equal(j.command({ cmd: 'memory', op: 'delete', index: 2 }), true);
  assert.deepEqual(sent[0], { cmd: 'text', text: 'x'.repeat(1000) });
  assert.deepEqual(sent[1], { cmd: 'memory', op: 'list' });
  assert.deepEqual(sent[2], { cmd: 'memory', op: 'delete', index: 2 });
});

test('pas installé : rien n\'est lancé', () => {
  const j = new Jarvis(tmpFile());
  assert.equal(j.installed(), false);
  j.start();
  assert.equal(j.proc, null);
  assert.equal(j.info().installed, false);
});

test('étapes d\'entraînement lisibles', () => {
  assert.equal(trainLabel({ step: 'empreintes', fait: 64, total: 128 }), 'Analyse des sons 50 %');
  assert.equal(trainLabel({ step: 'inconnue' }), 'inconnue');
});

test('appareils du réseau actuel : identifiants vérifiés, gardés pour les relances', () => {
  const j = new Jarvis(tmpFile());
  const sent = [];
  j.proc = { stdin: { writable: true, write: (l) => sent.push(JSON.parse(l)) } };
  j.command({ cmd: 'scope', hidden: ['switch.michel', 'light.salon', 'pas une entité', 42, 'x.y;rm'] });
  assert.deepEqual(sent[0], { cmd: 'scope', hidden: ['switch.michel', 'light.salon'] });
  assert.deepEqual(j.scope, sent[0]);
  assert.equal(j.command({ cmd: 'preview', voice: '../../voix' }), false);
  assert.equal(j.command({ cmd: 'preview', voice: 'st:M2' }), true);
});

test('corrections : identifiant de phrase vérifié, texte limité', () => {
  const j = new Jarvis(tmpFile());
  const sent = [];
  j.proc = { stdin: { writable: true, write: (l) => sent.push(JSON.parse(l)) } };
  assert.equal(j.command({ cmd: 'correct', id: '../../etc/passwd', text: 'x' }), false);
  assert.equal(j.command({ cmd: 'correct', id: '20261213-002824', text: 'a'.repeat(500) }), true);
  assert.equal(sent[0].text.length, 300);
  assert.equal(j.command({ cmd: 'heard' }), true);
});

test('réentraînement intensif : seulement avec big === true', () => {
  const j = new Jarvis(tmpFile());
  const sent = [];
  j.proc = { stdin: { writable: true, write: (l) => sent.push(JSON.parse(l)) } };
  j.command({ cmd: 'retrain', big: 'oui' });
  j.command({ cmd: 'retrain', big: true });
  assert.deepEqual(sent, [{ cmd: 'retrain', big: false }, { cmd: 'retrain', big: true }]);
  assert.equal(j.set({ subtitles: true }).settings.subtitles, true);
});

test('tâches : liste et application passent, sans paramètre ajouté', () => {
  const j = new Jarvis(tmpFile());
  const sent = [];
  j.proc = { stdin: { writable: true, write: (l) => sent.push(JSON.parse(l)) } };
  assert.equal(j.command({ cmd: 'tasks', extra: 'x' }), true);
  assert.equal(j.command({ cmd: 'apply', script: 'rm -rf /' }), true);
  assert.deepEqual(sent, [{ cmd: 'tasks' }, { cmd: 'apply' }]);
  assert.equal(j.command({ cmd: 'shell', text: 'ls' }), false);
});

// Côté Python (electron/jarvis/jarvis.py) : accord explicite avant « appliquer », avancement des tâches.
// Lancé avec le Python de Jarvis s'il est installé (numpy nécessaire), sinon ignoré.
const JV_PY = path.join(os.homedir(), '.local', 'share', 'frhios', 'jarvis', 'venv', 'bin', 'python');
test('jarvis.py : installer seulement après un oui à la question, avancement lisible', { skip: !fs.existsSync(JV_PY) }, () => {
  const { execFileSync } = require('node:child_process');
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('jv', sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
q = "Deux tâches sont prêtes. J'installe les modifications ? L'interface redémarrera."
out = {
  'oui': m.apply_consent('Oui', q), 'vasy': m.apply_consent('Oui, vas-y', q), 'accord': m.apply_consent('D’accord', q),
  'non': m.apply_consent('Non', q), 'pas': m.apply_consent('Oui mais pas maintenant', q),
  'sansq': m.apply_consent('Oui', 'Tâche terminée.'), 'direct': m.apply_consent('Applique les modifications', ''),
  'autre': m.apply_consent('Allume la lumière', q),
}
av = {'actions': 0}
m.task_progress(av, {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'name': 'TodoWrite', 'input': {'todos': [
  {'content': 'a', 'status': 'completed'}, {'content': 'b', 'activeForm': 'Ajoute le bandeau', 'status': 'in_progress'}, {'content': 'c', 'status': 'pending'}]}}]}})
m.task_progress(av, {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'name': 'Edit', 'input': {'file_path': '/x/app.js'}}]}})
out['texte'] = m.task_progress_text({'demande': 'Bandeau', 'debut_ts': 0, 'avancement': av}, now=600)
out['attente'] = [m.task_pending(t) for t in ({'etat': 'finie', 'modifie': True}, {'etat': 'finie', 'modifie': True, 'applique': '1'}, {'etat': 'échec', 'modifie': True})]
print(json.dumps(out))
`;
  const r = JSON.parse(execFileSync(JV_PY, ['-I', '-c', code, path.join(__dirname, '..', 'electron', 'jarvis', 'jarvis.py')],
    { env: { ...process.env, JARVIS_HOME: process.env.JARVIS_HOME }, encoding: 'utf8' }));
  assert.deepEqual([r.oui, r.vasy, r.accord], [true, true, true]);
  assert.deepEqual([r.non, r.pas, r.sansq, r.direct, r.autre], [false, false, false, false, false]);
  assert.equal(r.texte, 'La tâche « Bandeau » tourne depuis 10 minutes : étape 2 sur 3, ajoute le bandeau. 1 action faite, en ce moment il modifie app.js.');
  assert.deepEqual(r.attente, [true, false, false]);
});

// Couper la parole à Jarvis : il ne se tait que pour VOTRE voix, pas pour l'écho de la sienne.
test('jarvis.py : couper la parole seulement pour une voix connue, distincte de celle de Jarvis', { skip: !fs.existsSync(JV_PY) }, () => {
  const { execFileSync } = require('node:child_process');
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('jv', sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
v = m.barge_verdict
print(json.dumps([v(0.30, 0.40, 0.10), v(0.62, 0.40, 0.20), v(0.45, 0.40, 0.20), v(0.55, 0.40, 0.52), v(0.47, 0.40, None), v(0.42, 0.40, None)]))
`;
  const r = JSON.parse(execFileSync(JV_PY, ['-I', '-c', code, path.join(__dirname, '..', 'electron', 'jarvis', 'jarvis.py')],
    { env: { ...process.env, JARVIS_HOME: process.env.JARVIS_HOME }, encoding: 'utf8' }));
  // voix inconnue · vous, net · vous, à confirmer · écho de Jarvis · sans mesure de sa voix : exigeant
  assert.deepEqual(r, [0, 2, 1, 0, 1, 0]);
});

// Paquets : Jarvis peut SEULEMENT installer et mettre à jour (action « paquets » → sudo frhios-pkg), jamais supprimer.
test('jarvis.py : paquets, seulement installer / mettre à jour, noms vérifiés ; pacman du terminal en lecture', { skip: !fs.existsSync(JV_PY) }, () => {
  const { execFileSync } = require('node:child_process');
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('jv', sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
p = lambda v: m.parse_packages(v)[0]
out = {'ok': [p('verifier'), p('Mettre à jour'), p('mettre_a_jour'), p('installer vlc gimp'), p('ha_verifier'),
              p('Mettre à jour Home Assistant'), p('ha mettre_a_jour'), p('home assistant')],
       'ko': [p(x) for x in ('', 'supprimer vlc', 'installer', 'installer -Rns vlc', 'installer ../x.pkg.tar.zst',
                             'installer extra/vlc', 'installer https://x.org/a', 'verifier vlc', 'installer ' + 'a ' * 11,
                             'mettre_a_jour --overwrite *', 'installer vlc;rm')],
       'cmd': [m.check_command(c)[1] is None for c in ('pacman -Qi vlc', 'pacman -Ss lecteur', 'pacman -Qu',
                                                       'pacman -S vlc', 'pacman -R vlc', 'pacman -Qi --dbpath /tmp vlc', 'pacman')]}
t = m.Tablet.__new__(m.Tablet); t.pkg_job = None
out['nonconf'] = t.packages('installer vlc', False).startswith('Pas encore confirmé')
out['inconnu'] = t.run('paquets', 'installer vlc', True, 'inconnu').startswith('Refusé')
print(json.dumps(out))
`;
  const r = JSON.parse(execFileSync(JV_PY, ['-I', '-c', code, path.join(__dirname, '..', 'electron', 'jarvis', 'jarvis.py')],
    { env: { ...process.env, JARVIS_HOME: process.env.JARVIS_HOME }, encoding: 'utf8' }));
  assert.deepEqual(r.ok, [['verifier'], ['mettre-a-jour'], ['mettre-a-jour'], ['installer', 'vlc', 'gimp'], ['ha-verifier'],
    ['ha-mettre-a-jour'], ['ha-mettre-a-jour'], ['ha-verifier']]);
  assert.ok(r.ko.every((x) => x === null), JSON.stringify(r.ko));
  assert.deepEqual(r.cmd, [true, true, true, false, false, false, false]);
  assert.equal(r.nonconf, true);
  assert.equal(r.inconnu, true);
});

// Le script root lui-même refuse tout ce qui n'est pas installer / mettre à jour (vérifié sans être root).
test('frhios-pkg : actions fixes, noms de paquets vérifiés, root exigé', { skip: process.getuid && process.getuid() === 0 }, () => {
  const { spawnSync } = require('node:child_process');
  const SCRIPT = path.join(__dirname, '..', 'iso', 'overlay', 'airootfs', 'usr', 'local', 'bin', 'frhios-pkg');
  const run = (...a) => spawnSync('sh', [SCRIPT, ...a], { encoding: 'utf8' });
  for (const a of [[], ['supprimer', 'vlc'], ['installer'], ['installer', '-Rns', 'vlc'], ['installer', '/tmp/x.pkg.tar.zst'],
    ['installer', 'extra/vlc'], ['installer', 'https://x.org/a'], ['verifier', 'x'], ['mettre-a-jour', '--overwrite=*'],
    ['installer', ...Array(11).fill('a')], ['-Rns', 'vlc'], ['installer', 'vlc\n-Rns'], ['installer', 'VLC'], ['installer', '.x']]) {
    const r = run(...a);
    assert.equal(r.status, 2, a.join(' '));
    assert.doesNotMatch(r.stderr, /administrateur/, a.join(' '));
  }
  for (const a of [['verifier'], ['mettre-a-jour'], ['installer', 'vlc', 'python-pip'], ['ha-verifier'], ['ha-mettre-a-jour']]) {
    const r = run(...a);
    assert.equal(r.status, 2, a.join(' '));
    assert.match(r.stderr, /doit être lancé en administrateur/, a.join(' '));
  }
  const sudoers = fs.readFileSync(path.join(__dirname, '..', 'iso', 'overlay', 'airootfs', 'etc', 'sudoers.d', 'frhios'), 'utf8');
  assert.match(sudoers, /^frhios ALL=\(root\) NOPASSWD: \/usr\/local\/bin\/frhios-pkg$/m);
  // la règle frhios doit rester après celle de wheel (la dernière règle qui correspond l'emporte)
  assert.ok(sudoers.indexOf('frhios-pkg') > sudoers.indexOf('%wheel'));
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'iso', 'container-build.sh'), 'utf8'), /"\/usr\/local\/bin\/frhios-pkg"\]="0:0:755"/);
});
