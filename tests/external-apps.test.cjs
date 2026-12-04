// Applis ouvertes depuis le terminal (electron/external-apps.js) : lecture de l'état de sway
const test = require('node:test');
const assert = require('node:assert/strict');
const { leaves, isExternal, jsonStream } = require('../electron/external-apps.js');

const TREE = {
  id: 1, type: 'root', nodes: [
    { id: 2, type: 'output', name: '__i3', nodes: [
      { id: 3, type: 'workspace', name: '__i3_scratch', nodes: [], floating_nodes: [
        { id: 6, type: 'floating_con', app_id: 'chrome-www.youtube.com__-Default', name: 'YouTube', pid: 60, nodes: [] },
        { id: 9, type: 'floating_con', app_id: 'org.gnome.Calculator', name: 'Calculatrice', pid: 90, nodes: [] },
      ] },
    ] },
    { id: 4, type: 'output', name: 'eDP-1', nodes: [
      { id: 5, type: 'workspace', name: '1', nodes: [
        { id: 7, type: 'con', app_id: 'frhios', name: 'FrHiOS', pid: 70, nodes: [] },
        { id: 8, type: 'con', app_id: 'firefox', name: 'Mozilla Firefox', pid: 80, focused: true, nodes: [] },
      ], floating_nodes: [] },
    ] },
  ],
};

test('fenêtres de sway : appli, focus, flottante, rangée', () => {
  const w = leaves(TREE);
  assert.deepEqual(w.map((x) => [x.id, x.appId, x.focused, x.floating, x.scratchpad]), [
    [6, 'chrome-www.youtube.com__-Default', false, true, true],
    [9, 'org.gnome.Calculator', false, true, true],
    [7, 'frhios', false, false, false],
    [8, 'firefox', true, false, false],
  ]);
});

test('FrHiOS et le Chromium de YouTube ne sont pas des applis externes', () => {
  assert.deepEqual(leaves(TREE).filter(isExternal).map((x) => x.appId), ['org.gnome.Calculator', 'firefox']);
});

test('flux d\'événements de swaymsg : JSON compact ou indenté, découpé n\'importe où', () => {
  const got = [];
  const feed = jsonStream((o) => got.push(o));
  const a = JSON.stringify({ change: 'new', container: { id: 8, name: 'Titre avec } et " dedans' } });
  const b = JSON.stringify({ change: 'focus', container: { id: 8 } }, null, 2);
  const all = `${a}\n${b}\n`;
  for (let i = 0; i < all.length; i += 7) feed(all.slice(i, i + 7));
  assert.deepEqual(got.map((o) => [o.change, o.container.id]), [['new', 8], ['focus', 8]]);
  assert.equal(got[0].container.name, 'Titre avec } et " dedans');
});
