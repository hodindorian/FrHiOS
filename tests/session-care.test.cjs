const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { leftovers } = require('../electron/session-care.js');

test('anciennes portées app-frhios : leurs programmes sont trouvés, pas ceux de la nôtre ni des autres', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-'));
  const parent = '/user.slice/user-1000.slice/user@1000.service/app.slice';
  const mk = (name, pids) => {
    fs.mkdirSync(path.join(root, parent, name), { recursive: true });
    fs.writeFileSync(path.join(root, parent, name, 'cgroup.procs'), pids.join('\n') + '\n');
  };
  mk('app-frhios-100.scope', [101, 102]);
  mk('app-frhios-200.scope', [201]);
  mk('app-firefox-300.scope', [301]);
  const found = leftovers(root, `${parent}/app-frhios-200.scope`).map((l) => [l.scope, l.pid]);
  assert.deepEqual(found, [['app-frhios-100.scope', 101], ['app-frhios-100.scope', 102]]);
  // hors d'une portée app-frhios (tests, poste de développement) : rien
  assert.deepEqual(leftovers(root, '/user.slice/session-1.scope'), []);
});
