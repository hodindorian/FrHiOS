// Appareils liés à un réseau (app/js/networks.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNetLabel, sameNetwork, visibleOnNetwork, devicesToTag, netDescription, netLabelName } from '../app/js/networks.js';

const BBOX = { id: 'reseau_bbox', ssid: 'Bbox-1CA5F0D8', gw: '' };
const SFR = { id: 'reseau_sfr', ssid: 'SFR_4760_5GHZ_5GEXT', gw: '44:ce:7d:af:47:60' };

test('étiquette de réseau : lecture et écriture', () => {
  const desc = netDescription({ ssid: 'Mon Wifi : 5 GHz', gw: '44:CE:7D:AF:47:60' });
  assert.deepEqual(parseNetLabel({ label_id: 'x', name: 'Réseau : Mon Wifi', description: desc }), { id: 'x', ssid: 'Mon Wifi : 5 GHz', gw: '44:ce:7d:af:47:60', name: 'Réseau : Mon Wifi' });
  assert.deepEqual(parseNetLabel({ label_id: 'y', description: 'frhios-net ssid=Bbox-1CA5F0D8' }), { id: 'y', ssid: 'Bbox-1CA5F0D8', gw: '', name: '' });
  assert.equal(parseNetLabel({ label_id: 'z', description: 'Une étiquette ordinaire' }), null);
  assert.equal(parseNetLabel({ label_id: 'z' }), null);
  assert.equal(netLabelName({ ssid: '' }), 'Réseau : Ethernet');
});

test('même réseau : par la box si on la connaît, sinon par le nom du Wi-Fi', () => {
  assert.equal(sameNetwork(SFR, { ssid: 'SFR_4760', gw: '44:ce:7d:af:47:60' }), true);      // autre bande, même box
  assert.equal(sameNetwork(SFR, { ssid: 'SFR_4760_5GHZ_5GEXT', gw: 'aa:bb:cc:dd:ee:ff' }), false); // même nom, autre box
  assert.equal(sameNetwork(BBOX, { ssid: 'Bbox-1CA5F0D8', gw: '11:22:33:44:55:66' }), true);  // box pas encore connue
  assert.equal(sameNetwork(BBOX, { ssid: 'SFR_4760_5GHZ_5GEXT', gw: '44:ce:7d:af:47:60' }), false);
  assert.equal(sameNetwork(BBOX, null), false);
});

test('visibilité : sans étiquette toujours, sinon seulement sur son réseau', () => {
  const sfrNow = { ssid: 'SFR_4760_5GHZ_5GEXT', gw: '44:ce:7d:af:47:60' };
  assert.equal(visibleOnNetwork({ networks: [] }, sfrNow), true);
  assert.equal(visibleOnNetwork({}, null), true);
  assert.equal(visibleOnNetwork({ networks: [BBOX] }, sfrNow), false);
  assert.equal(visibleOnNetwork({ networks: [SFR] }, sfrNow), true);
  assert.equal(visibleOnNetwork({ networks: [BBOX, SFR] }, sfrNow), true);
  assert.equal(visibleOnNetwork({ networks: [SFR] }, null), false);       // hors ligne
  assert.equal(visibleOnNetwork({ networks: [SFR] }, undefined), true);   // réseau inconnu : pas de filtre
});

test('à étiqueter : appareils locaux, en fonctionnement, sans réseau', () => {
  const cur = { ssid: 'SFR', gw: '44:ce:7d:af:47:60' };
  const E = (device, platform, state, networks = []) => ({ device, platform, state, networks });
  assert.deepEqual(devicesToTag([
    E('nest', 'cast', 'off'), E('nest', 'cast', 'idle'),       // un seul appareil
    E('tapo', 'tplink', 'unavailable'),                         // absent : on ne sait pas
    E('tv', 'androidtv_remote', 'on', [BBOX]),                  // déjà lié
    E('spotify', 'spotify', 'playing'),                         // service Internet : partout
    E(null, 'cast', 'on'),                                      // sans appareil
  ], cur), ['nest']);
  assert.deepEqual(devicesToTag([E('nest', 'cast', 'off')], null), []);
});
