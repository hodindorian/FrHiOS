// Bluetooth (electron/bluetooth.js) : lecture des réponses de bluetoothctl
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDevices, parseInfo, kindOf, hasRealName } = require('../electron/bluetooth.js');

test('liste des appareils (couleurs et invites de bluetoothctl ignorées)', () => {
  const out = '\x1b[0;94m[bluetooth]\x1b[0m# Device 31:C5:2B:47:1D:9A 31-C5-2B-47-1D-9A\nDevice aa:bb:cc:dd:ee:ff JBL Flip 5\nController AC:45:EF:D1:CA:E4 FrHi\n';
  assert.deepEqual(parseDevices(out), [
    { mac: '31:C5:2B:47:1D:9A', name: '31-C5-2B-47-1D-9A' },
    { mac: 'AA:BB:CC:DD:EE:FF', name: 'JBL Flip 5' },
  ]);
});

test('infos d\'un appareil : nom, type, état, batterie', () => {
  const info = parseInfo(`Device AA:BB:CC:DD:EE:FF (public)
	Name: JBL Flip 5
	Alias: Enceinte salon
	Class: 0x00240414 (2360340)
	Icon: audio-card
	Paired: yes
	Bonded: yes
	Trusted: yes
	Blocked: no
	Connected: no
	Battery Percentage: 0x50 (80)`);
  assert.deepEqual(info, { name: 'Enceinte salon', icon: 'audio-card', paired: true, bonded: true, connected: false, trusted: true, battery: 80 });
  assert.equal(parseInfo('Device AA:BB:CC:DD:EE:FF not available'), null);
});

test('type d\'appareil et appareils sans nom', () => {
  assert.equal(kindOf('audio-headset'), 'audio');
  assert.equal(kindOf('input-gaming'), 'input');
  assert.equal(kindOf('phone'), 'phone');
  assert.equal(kindOf(''), 'other');
  assert.equal(hasRealName({ name: '31-C5-2B-47-1D-9A' }), false);
  assert.equal(hasRealName({ name: 'Manette Xbox' }), true);
});

test('sorties audio : la sortie Bluetooth est reconnue', () => {
  const { parseSinks, isBtSink } = require('../electron/bluetooth.js');
  const sinks = parseSinks('56\talsa_output.pci-0000_00_1f.3.hdmi-stereo\tPipeWire\ts32le 2ch 48000Hz\tIDLE\n62\tbluez_output.F8_5C_7D_2F_07_96.1\tPipeWire\ts16le 2ch 48000Hz\tRUNNING\n');
  assert.deepEqual([...sinks], [['56', 'alsa_output.pci-0000_00_1f.3.hdmi-stereo'], ['62', 'bluez_output.F8_5C_7D_2F_07_96.1']]);
  assert.deepEqual([...sinks.values()].filter(isBtSink), ['bluez_output.F8_5C_7D_2F_07_96.1']);
});

test('sortie suivie automatiquement : Bluetooth seulement (pas un casque USB, ni la sortie HDMI)', () => {
  const { isBtSink } = require('../electron/bluetooth.js');
  assert.equal(isBtSink('bluez_output.90_7A_58_EB_A2_EF.1'), true);
  assert.equal(isBtSink('alsa_output.usb-Logitech_G_series_G435_SE_Wireless_Gaming_Headset_202105190004-00.analog-stereo'), false);
  assert.equal(isBtSink('alsa_output.pci-0000_00_1f.3.hdmi-stereo'), false);
});
