// Appareils liés à un réseau : ils n'apparaissent que quand FrHiOS est connecté à ce réseau.
//
// Un appareil « local » (Google Home, prise Tapo, télé…) ne se pilote que depuis son réseau. Quand
// FrHiOS le voit fonctionner pour la première fois, il le marque avec une étiquette (« label ») de
// Home Assistant : « Réseau : <nom du Wi-Fi> ». Ailleurs, l'appareil est masqué. L'étiquette se voit
// et se modifie dans l'administration de Home Assistant (Paramètres › Appareils), et Réglages ›
// « Tout afficher » montre tout, quel que soit le réseau.
//
// Un réseau est reconnu par le nom du Wi-Fi (SSID) OU par l'adresse MAC de la box (passerelle) :
// la box reste la même en Wi-Fi 2,4/5 GHz, via un répéteur ou en Ethernet. Deux box différentes
// utilisent souvent les mêmes adresses (192.168.1.x) : l'adresse IP ne suffit donc pas.
// Description de l'étiquette (lue par FrHiOS) : « frhios-net ssid=<SSID> gw=<MAC> ».

export const NET_LABEL_PREFIX = 'Réseau : ';
const TAG = 'frhios-net';

// Intégrations qui parlent aux appareils sur le réseau local (pas par Internet)
export const LOCAL_PLATFORMS = new Set([
  'cast', 'tplink', 'androidtv_remote', 'philips_js', 'wled', 'dlna_dmr', 'upnp', 'matter',
  'esphome', 'shelly', 'hue', 'yeelight', 'tplink_omada', 'sonos', 'heos', 'samsungtv', 'webostv',
  'braviatv', 'bluesound', 'denonavr', 'onkyo', 'yamaha_musiccast', 'kodi', 'roku', 'apple_tv', 'meross_lan',
]);

const normMac = (m) => String(m || '').trim().toLowerCase();

/** Étiquette HA -> réseau { id, ssid, gw }, ou null si ce n'est pas une étiquette de réseau FrHiOS */
export function parseNetLabel(label) {
  const desc = String(label?.description || '');
  if (!desc.startsWith(TAG)) return null;
  const ssid = /(?:^|\s)ssid=(.*?)(?=\s+gw=|$)/.exec(desc)?.[1]?.trim() || '';
  const gw = normMac(/(?:^|\s)gw=([0-9a-f:]{17})/i.exec(desc)?.[1]);
  if (!ssid && !gw) return null;
  return { id: label.label_id, ssid, gw, name: String(label.name || '') };
}

export const netDescription = ({ ssid, gw }) => `${TAG} ssid=${ssid || ''}${gw ? ` gw=${normMac(gw)}` : ''}`;
export const netLabelName = ({ ssid }) => `${NET_LABEL_PREFIX}${ssid || 'Ethernet'}`;

/** Le réseau `net` (étiquette) est-il le réseau actuel `cur` ({ ssid, gw }) ? */
export function sameNetwork(net, cur) {
  if (!net || !cur) return false;
  if (net.gw && cur.gw) return normMac(net.gw) === normMac(cur.gw);
  return Boolean(net.ssid) && net.ssid === cur.ssid;
}

/**
 * L'entité doit-elle être affichée sur le réseau actuel ?
 * cur : { ssid, gw } ; null = pas de réseau ; undefined = réseau inconnu (navigateur) : pas de filtre.
 */
export function visibleOnNetwork(entity, cur) {
  const nets = entity.networks || [];
  if (!nets.length || cur === undefined) return true;
  return nets.some((n) => sameNetwork(n, cur));
}

/** Appareils locaux qui fonctionnent sur le réseau actuel mais n'ont pas encore d'étiquette de réseau */
export function devicesToTag(entities, cur) {
  if (!cur || (!cur.ssid && !cur.gw)) return [];
  const out = new Set();
  for (const e of entities) {
    if (!e.device || !LOCAL_PLATFORMS.has(e.platform) || (e.networks || []).length) continue;
    if (e.state === 'unavailable' || e.state === 'unknown') continue;
    out.add(e.device);
  }
  return [...out];
}
