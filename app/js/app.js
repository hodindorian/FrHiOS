import { load, save } from './store.js';
import { MockBackend } from './backend-mock.js';
import { HABackend } from './backend-ha.js';
import { icons, domainIcon } from './icons.js';
import { createMusicPage } from './music.js';
import { createElectronMusicPage, ADMIN_SERVICES } from './music-electron.js';
import { mountWifi } from './wifi.js';
import { mountUpdate } from './update.js';
import { createTerminalPage } from './terminal.js';
import { createOsk } from './osk.js';
import { mountSetup, onHaStatus } from './setup.js';
import { visibleOnNetwork, devicesToTag, sameNetwork } from './networks.js';

/* ============================== Utilitaires ============================== */

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const settings = load();            // muté sur place (le module musique garde la référence)
const persist = () => save(settings);

let backend = null;
let osk = null;                     // clavier à l'écran (osk.js)
let entities = [];
let haLocal = null;                 // état du Home Assistant local (electron/ha-local.js)
let backendToken = null;            // jeton avec lequel le backend actuel a été créé

// Mode effectif : 'local' (HA de l'appareil, automatique), 'ha' (serveur saisi à la main) ou 'mock'
const LOCAL_AVAILABLE = Boolean(window.frhios?.ha);
const mode = () => (settings.backend === 'auto' ? (LOCAL_AVAILABLE ? 'local' : 'mock') : settings.backend);
let view = 'home';
let sheetId = null;                 // appareil dont la fenêtre de détail est ouverte
let dragging = false;               // un curseur est en cours de déplacement
// Pages qui restent vivantes (juste masquées) quand on change d'onglet : leur contenu ne doit pas
// être recréé (lecteur de musique, sites web). Chaque page expose onShow() / onHide().
const PERSISTENT = ['music', 'admin', 'terminal'];
const pages = {};
let shownPersistent = null;

// Sur l'appareil (lancé avec ?kiosk), la fenêtre remplit déjà l'écran : pas de bouton « plein écran »
// (le basculement bloquait l'affichage dans une machine virtuelle).
const KIOSK_UI = new URLSearchParams(location.search).has('kiosk');

const NAV = [
  { id: 'home', label: 'Accueil', icon: icons.home },
  { id: 'devices', label: 'Appareils', icon: icons.grid },
  { id: 'tv', label: 'TV', icon: icons.tv },
  { id: 'music', label: 'Musique', icon: icons.music },
  { id: 'spacer' },
  // Extinction : seulement dans l'application (Electron), pas dans un navigateur
  { id: 'power', label: 'Éteindre', icon: icons.power, appOnly: true, sheet: true },
  { id: 'settings', label: 'Réglages', icon: icons.settings },
];
const visibleNav = () => NAV.filter((n) => !n.appOnly || window.frhios?.system);

/* ============================== Entités ============================== */

const isUnavailable = (e) => e.state === 'unavailable' || e.state === 'unknown';
const isOn = (e) => (e.domain === 'media_player'
  ? !['off', 'standby', 'unavailable', 'unknown'].includes(e.state)
  : e.state === 'on');

const modes = (e) => e.attributes.supported_color_modes || [];
const hasBrightness = (e) => e.domain === 'light'
  && (modes(e).length ? modes(e).some((m) => m !== 'onoff') : 'brightness' in e.attributes);
const hasColor = (e) => modes(e).some((m) => ['rgb', 'hs', 'xy', 'rgbw', 'rgbww'].includes(m));
const hasTemp = (e) => modes(e).includes('color_temp');
const brightnessPct = (e) => Math.round(((e.attributes.brightness ?? 255) / 255) * 100);
const accentOf = (e) => {
  const c = e.attributes.rgb_color;
  return c && isOn(e) ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : '';
};

function subtitle(e) {
  if (isUnavailable(e)) return 'Indisponible';
  if (!isOn(e)) return 'Éteint';
  if (e.domain === 'light' && hasBrightness(e)) return `Allumé · ${brightnessPct(e)} %`;
  if (e.domain === 'media_player' && e.attributes.volume_level != null) {
    return `Allumée · vol. ${Math.round(e.attributes.volume_level * 100)} %`;
  }
  return 'Allumé';
}

const byId = (id) => entities.find((e) => e.id === id);

/* ---- Appareils liés à un réseau (voir networks.js) ---- */
// Réseau actuel { ssid, gw } ; null = aucun réseau ; undefined = inconnu (navigateur) : pas de filtre
let network;
let networkSince = Date.now();
const TAG_DELAY_MS = 3 * 60 * 1000; // après un changement de réseau, HA met un peu de temps à voir les appareils absents

// Entités à afficher : celles du réseau actuel (Réglages › « Tout afficher » : toutes)
const shownEntities = () => (backend ? backend.getEntities() : [])
  .filter((e) => settings.showAll || visibleOnNetwork(e, network));

async function refreshNetwork() {
  const st = await window.frhios?.wifi?.status?.().catch(() => null);
  if (!st?.available) return;
  const next = st.ssid || st.gw ? { ssid: st.ssid || '', gw: st.gw || '' } : null;
  const key = (n) => (n ? `${n.ssid}|${n.gw}` : '');
  if (network !== undefined && key(next) === key(network)) return;
  // Même box, adresse MAC pas encore connue (ou l'inverse) : ce n'est pas un nouveau réseau
  const same = network && next && ((network.gw && network.gw === next.gw) || (network.ssid && network.ssid === next.ssid));
  if (!same) networkSince = Date.now();
  network = next;
  scheduleRender();
}

// Marque les appareils locaux vus en fonctionnement sur ce réseau (une fois le réseau stable)
let tagging = false;
async function tagDevicesOnNetwork() {
  if (tagging || !network || !backend?.tagNetwork || Date.now() - networkSince < TAG_DELAY_MS) return;
  tagging = true;
  try {
    await backend.tagNetwork(devicesToTag(backend.getEntities(), network), network);
  } catch (err) {
    console.warn('[réseau] étiquetage impossible :', err.message);
  } finally {
    tagging = false;
  }
}

// Une tuile par appareil. Home Assistant crée souvent plusieurs entités par appareil (prise Tapo :
// l'interrupteur, sa LED, l'arrêt automatique, les mises à jour…) : on ne garde que la principale.
//  - entités marquées « réglage » / « diagnostic » / masquées dans HA : jamais affichées
//  - par appareil : un seul lecteur (télé) et ses lumières (ampoule) ; s'il n'y en a pas,
//    l'interrupteur qui porte le nom de l'appareil (la prise elle-même)
// Réglages › « Tout afficher » montre tout, pour comprendre ce que HA a créé.
const CONTROL = ['light', 'switch', 'media_player'];

// Les LEDs Ambilight de la télé (intégration Philips TV) : réglées depuis la page Télévision,
// pas dans la liste des appareils.
const isAmbilight = (e) => e.domain === 'light'
  && (e.platform === 'philips_js' || /ambilight/i.test(`${e.id} ${e.name}`));
const ambilight = () => entities.find(isAmbilight);

function primaryOf(group) {
  const lightsIn = group.filter((e) => e.domain === 'light');
  const player = group.find((e) => e.domain === 'media_player');
  if (lightsIn.length || player) return [...(player ? [player] : []), ...lightsIn];
  const sw = group.filter((e) => e.domain === 'switch');
  const main = sw.find((e) => e.deviceName && e.name === e.deviceName)
    || [...sw].sort((a, b) => a.name.length - b.name.length)[0];
  return main ? [main] : [];
}

function controllable() {
  const list = entities.filter((e) => CONTROL.includes(e.domain));
  if (settings.showAll) return list;
  const out = [];
  const byDevice = new Map();
  for (const e of list) {
    if (e.secondary || isAmbilight(e)) continue;
    if (!e.device) { out.push(e); continue; }
    if (!byDevice.has(e.device)) byDevice.set(e.device, []);
    byDevice.get(e.device).push(e);
  }
  for (const group of byDevice.values()) out.push(...primaryOf(group));
  return out;
}

// Actions personnalisées : les scènes et scripts créés dans Home Assistant, affichés en boutons sur l'accueil
// (hors ceux marqués « réglage » ou masqués dans HA).
const customActions = () => entities.filter((e) => (e.domain === 'scene' || e.domain === 'script') && !e.secondary)
  .sort((a, b) => a.name.localeCompare(b.name, 'fr'));

const lights = () => controllable().filter((e) => e.domain === 'light');
const switches = () => controllable().filter((e) => e.domain === 'switch');

/* ============================== Appels backend ============================== */

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

async function call(domain, service, entityId, data) {
  if (!backend) return;
  try {
    await backend.call(domain, service, entityId, data);
  } catch (err) {
    toast(`Échec : ${err.message}`);
  }
}

/* ============================== Vues ============================== */

function tile(e) {
  const on = isOn(e);
  const accent = accentOf(e);
  const more = e.domain === 'light' || e.domain === 'media_player';
  return `
    <div class="tile ${on ? 'on' : ''}" ${accent ? `style="--c:${accent}"` : ''}>
      <button class="tile-main" data-action="toggle" data-id="${esc(e.id)}"
              ${isUnavailable(e) ? 'disabled' : ''} aria-pressed="${on}">
        <span class="tile-icon">${domainIcon(e.domain)}</span>
        <span>
          <div class="tile-name">${esc(e.name)}</div>
          <div class="tile-sub">${esc(subtitle(e))}</div>
        </span>
      </button>
      ${more ? `<button class="tile-more" data-action="more" data-id="${esc(e.id)}" aria-label="Réglages de ${esc(e.name)}">⋯</button>` : ''}
    </div>`;
}

function homeView() {
  const on = controllable().filter(isOn);
  return `
    <section class="hero">
      <div class="clock" id="clock"></div>
      <div class="date" id="date"></div>
    </section>

    <div class="chips">
      <button class="chip-btn" data-action="all-off">${icons.power} Tout éteindre</button>
      <button class="chip-btn" data-action="ambiance">${icons.moon} Ambiance chaude</button>
      ${customActions().map((e) => `<button class="chip-btn" data-action="run-action" data-id="${esc(e.id)}">${icons.play} ${esc(e.name)}</button>`).join('')}
      ${mode() === 'local' && haLocal?.state === 'ready'
        ? `<button class="chip-btn ghost" data-action="open-admin" aria-label="Créer une action dans Home Assistant">${icons.plus} Action</button>` : ''}
    </div>

    <h2>Allumés${on.length ? ` · ${on.length}` : ''}</h2>
    ${on.length
      ? `<div class="grid">${on.map(tile).join('')}</div>`
      : '<div class="empty">Rien n’est allumé pour le moment.</div>'}
  `;
}

// Message quand il n'y a rien à afficher, selon l'état de Home Assistant
function noDevicesHTML(what = 'Aucun appareil connecté pour l’instant.') {
  if (mode() === 'local') {
    if (!haLocal || ['waiting', 'setup'].includes(haLocal.state)) {
      return `<div class="empty">${esc(haLocal?.message || 'Démarrage de Home Assistant…')}<br>
        <span class="muted">Au tout premier démarrage, cela peut prendre quelques minutes.</span></div>`;
    }
    if (haLocal.state !== 'ready') return `<div class="empty">${esc(haLocal.message)}</div>`;
    return `<div class="empty">${what}<br><br>
      <button class="btn primary" data-action="open-setup">Connecter des appareils</button></div>`;
  }
  return `<div class="empty">${what}<br>Connectez Home Assistant dans <b>Réglages</b>, ou utilisez le mode démo.</div>`;
}

const addButton = () => `<div class="row-btns">${backend?.networks ? '<button class="btn" data-action="open-networks">Réseaux</button>' : ''}${mode() === 'local' && haLocal?.state === 'ready'
  ? `<button class="btn" data-action="open-setup">${icons.plus} Ajouter</button>` : ''}</div>`;

function devicesView() {
  const list = controllable();
  if (!list.length) return `<div class="title-row"><h1>Appareils</h1>${addButton()}</div>${noDevicesHTML()}`;
  const rooms = new Map();
  for (const e of list) {
    const r = e.room || 'Sans pièce';
    if (!rooms.has(r)) rooms.set(r, []);
    rooms.get(r).push(e);
  }
  const names = [...rooms.keys()].sort((a, b) =>
    a === 'Sans pièce' ? 1 : b === 'Sans pièce' ? -1 : a.localeCompare(b, 'fr'));
  return `<div class="title-row"><h1>Appareils</h1>${addButton()}</div>` + names.map((r) =>
    `<h2>${esc(r)}</h2><div class="grid">${rooms.get(r).map(tile).join('')}</div>`).join('');
}

const TV_APPS = [
  ['YouTube', 'https://www.youtube.com'],
  ['Netflix', 'https://www.netflix.com'],
  ['Prime Video', 'https://app.primevideo.com'],
  ['Disney+', 'https://www.disneyplus.com'],
];

// Adresse MAC de la télé Philips du salon (scan du 23/11/2026), si HA ne la donne pas : Wake-on-LAN
const TV_MAC = '0C:CA:FB:6E:82:92';

// La télé : le lecteur multimédia du même appareil que la télécommande (Android TV Remote).
// Il peut y avoir d'autres lecteurs (enceinte, Chromecast de la télé…) : ils passent après.
function tvEntities() {
  const remote = entities.find((e) => e.domain === 'remote');
  // Les enceintes (Google Home…) ne sont jamais « la télé »
  const players = entities.filter((e) => e.domain === 'media_player' && e.attributes.device_class !== 'speaker');
  const tv = (remote && players.find((p) => p.device && p.device === remote.device))
    || players.find((p) => /t[ée]l[ée]|tv|salon|philips/i.test(`${p.name} ${p.id}`))
    || players[0];
  return { tv, remote };
}

function tvView() {
  const { tv, remote } = tvEntities();
  if (!tv && !remote) {
    return `<h1>Télévision</h1>${noDevicesHTML('Aucune télé connectée.')}`;
  }
  const on = tv ? isOn(tv) : false;
  const vol = tv?.attributes.volume_level;
  return `
    <h1>${esc(tv?.name || 'Télévision')}</h1>
    <div class="remote">
      <div class="card">
        <h3>Alimentation</h3>
        <div class="row">
          <button class="key power" data-action="tv-power" aria-label="Marche / arrêt">${icons.power}</button>
        </div>
        <p class="hint">${on ? 'Allumée' : 'Éteinte'}</p>
      </div>

      <div class="card">
        <h3>Volume${vol != null ? ` · ${Math.round(vol * 100)} %` : ''}</h3>
        <div class="row">
          <button class="key" data-action="tv-vol" data-svc="volume_down" aria-label="Volume moins">${icons.volDown}</button>
          <button class="key" data-action="tv-vol" data-svc="volume_mute" aria-label="Muet">${icons.mute}</button>
          <button class="key" data-action="tv-vol" data-svc="volume_up" aria-label="Volume plus">${icons.volUp}</button>
        </div>
      </div>

      <div class="card">
        <h3>Navigation</h3>
        <div class="dpad">
          <span></span><button class="key" data-action="tv-cmd" data-cmd="DPAD_UP" aria-label="Haut">▲</button><span></span>
          <button class="key" data-action="tv-cmd" data-cmd="DPAD_LEFT" aria-label="Gauche">◀</button>
          <button class="key round" data-action="tv-cmd" data-cmd="DPAD_CENTER">OK</button>
          <button class="key" data-action="tv-cmd" data-cmd="DPAD_RIGHT" aria-label="Droite">▶</button>
          <span></span><button class="key" data-action="tv-cmd" data-cmd="DPAD_DOWN" aria-label="Bas">▼</button><span></span>
          <button class="key" data-action="tv-cmd" data-cmd="BACK" aria-label="Retour">${icons.back}</button>
          <span></span>
          <button class="key" data-action="tv-cmd" data-cmd="HOME" aria-label="Accueil">${icons.home}</button>
        </div>
      </div>

      <div class="card">
        <h3>Applications</h3>
        <div class="apps">
          ${TV_APPS.map(([n, u]) => `<button class="key" data-action="tv-app" data-url="${esc(u)}">${esc(n)}</button>`).join('')}
        </div>
      </div>

      ${ambilightCard()}
    </div>`;
}

// Ambilight : marche/arrêt, luminosité, couleur et modes (« Mode: lounge »… fournis par la télé)
function ambilightCard() {
  const a = ambilight();
  if (!a) return '';
  const off = isUnavailable(a);
  const on = isOn(a);
  const effects = a.attributes.effect_list || [];
  const dis = off ? 'disabled' : '';
  return `
      <div class="card ambilight">
        <h3>Ambilight</h3>
        <div class="row">
          <button class="btn ${on ? '' : 'primary'}" data-action="toggle" data-id="${esc(a.id)}" ${dis}>${on ? 'Éteindre' : 'Allumer'}</button>
        </div>
        <p class="hint">${off ? 'Indisponible : télé éteinte ou hors de portée du réseau.' : on ? 'Allumé' : 'Éteint'}</p>
        ${!off && hasBrightness(a) ? `
          <div class="field-label"><span>Luminosité</span><span data-val="amb-bright">${brightnessPct(a)} %</span></div>
          <input type="range" class="light-bright" min="1" max="100" value="${brightnessPct(a)}" data-id="${esc(a.id)}" data-label="amb-bright">` : ''}
        ${!off && hasColor(a) ? `
          <div class="field-label"><span>Couleur</span></div>
          <div class="swatches">
            ${PALETTE.map((c) => `<button class="swatch" style="--c:rgb(${c})" data-action="light-color" data-id="${esc(a.id)}" data-rgb="${c}" aria-label="Couleur"></button>`).join('')}
          </div>` : ''}
        ${!off && effects.length ? `
          <div class="field-label"><span>Mode</span></div>
          <div class="apps">
            ${effects.map((fx) => `<button class="key ${fx === a.attributes.effect ? 'active' : ''}" data-action="light-effect" data-id="${esc(a.id)}" data-effect="${esc(fx)}">${esc(fx.replace(/^Mode:\s*/i, ''))}</button>`).join('')}
          </div>` : ''}
      </div>`;
}

let showHaPassword = false;

function localHaHTML() {
  const st = haLocal;
  const line = !st ? 'Lecture de l’état…'
    : st.state === 'ready' ? 'Home Assistant tourne sur cet appareil et FrHiOS y est connecté.'
      : st.message || st.state;
  return `
    <div>
      <p class="hint">${esc(line)}</p>
      ${st?.state === 'ready' ? '<button class="btn primary" data-action="open-setup">Connecter des appareils</button>' : ''}
      ${st?.username ? `
        <p class="hint">Compte Home Assistant (administration) : <b>${esc(st.username)}</b> ·
          mot de passe <b>${showHaPassword ? esc(st.password) : '••••••••'}</b>
          <button class="btn small" data-action="toggle-ha-pw">${showHaPassword ? 'Masquer' : 'Afficher'}</button></p>` : ''}
    </div>`;
}

function settingsView() {
  const m = settings.backend;
  const ha = m === 'ha';
  return `
    <h1>Réglages</h1>
    <div class="form">
      <div>
        <div class="field-label"><span>Source des appareils</span></div>
        <div class="seg">
          ${LOCAL_AVAILABLE ? `<button data-action="set-backend" data-value="auto" class="${m === 'auto' ? 'active' : ''}">Cet appareil</button>` : ''}
          <button data-action="set-backend" data-value="ha" class="${ha ? 'active' : ''}">${LOCAL_AVAILABLE ? 'Autre serveur' : 'Home Assistant'}</button>
          <button data-action="set-backend" data-value="mock" class="${m === 'mock' || (m === 'auto' && !LOCAL_AVAILABLE) ? 'active' : ''}">Démo</button>
        </div>
      </div>

      ${mode() === 'local' ? localHaHTML() : ''}

      ${ha ? `
      <div>
        <div class="field-label"><span>Adresse de Home Assistant</span></div>
        <input class="text-input" id="ha-url" type="text" inputmode="url" autocomplete="off"
               autocapitalize="off" spellcheck="false" value="${esc(settings.haUrl)}"
               placeholder="http://192.168.1.20:8123">
      </div>
      <div>
        <div class="field-label"><span>Jeton d’accès longue durée</span></div>
        <input class="text-input" id="ha-token" type="password" autocomplete="off"
               autocapitalize="off" spellcheck="false" value="${esc(settings.haToken)}"
               placeholder="Profil Home Assistant › Sécurité › Jetons">
        <p class="hint">Le jeton est stocké sur cet appareil uniquement.</p>
      </div>
      <button class="btn primary" data-action="save-settings">Enregistrer et connecter</button>
      ` : mode() === 'mock' ? '<p class="hint">Le mode démo utilise de faux appareils pour tester l’interface.</p>' : ''}

      <div id="wifi-box" class="wifi-box"></div>
      <div id="update-box" class="wifi-box"></div>

      ${window.frhios ? `
      <div class="switch-row">
        <span>Administration de Home Assistant <span class="muted">(automatisations, pièces, intégrations avancées)</span></span>
        <button class="btn" data-action="open-admin">Ouvrir</button>
      </div>

      <div class="switch-row">
        <span>Terminal <span class="muted">(commandes, mises à jour du système…)</span></span>
        <button class="btn" data-action="open-terminal">Ouvrir</button>
      </div>` : ''}

      ${window.frhios?.bluetooth ? `<div class="switch-row">
        <span>Bluetooth <span class="muted">(enceintes, casques, manettes, claviers…)</span></span>
        <button class="btn" data-action="open-bluetooth">Gérer</button>
      </div>` : ''}

      ${window.frhios?.jarvis ? `${jvTaskNotice()}<div class="switch-row">
        <span>Jarvis <span class="muted">(assistant vocal : « Jarvis, allume… », discussions)</span></span>
        <button class="btn" data-action="open-jarvis">${jv?.installed ? 'Gérer' : 'Installer'}</button>
      </div>
      ${jv?.installed ? `<div class="switch-row">
        <span>Parler à Jarvis <span class="muted">(lance une conversation, comme en disant « Jarvis »)</span></span>
        <button class="btn primary" data-action="jv-talk">Parler</button>
      </div>` : ''}` : ''}

      ${backend?.networks ? `<div class="switch-row">
        <span>Réseaux <span class="muted">(quels appareils apparaissent sur quel réseau)</span></span>
        <button class="btn" data-action="open-networks">Gérer</button>
      </div>` : ''}

      <div class="switch-row">
        <span>Tout afficher <span class="muted">(chaque réglage des appareils en tuile : LED, arrêt auto… et les appareils des autres réseaux)</span></span>
        <button class="btn" data-action="toggle-show-all">${settings.showAll ? 'Oui' : 'Non'}</button>
      </div>

      <div class="switch-row">
        <span>Masquer le curseur de souris <span class="muted">(écran tactile seul)</span></span>
        <button class="btn" data-action="toggle-cursor">${settings.hideCursor ? 'Oui' : 'Non'}</button>
      </div>
      <div class="switch-row">
        <span>Clavier à l’écran <span class="muted">(Auto = après un contact tactile)</span></span>
        <button class="btn" data-action="cycle-osk">${{ auto: 'Auto', on: 'Toujours', off: 'Jamais' }[settings.osk] || 'Auto'}</button>
      </div>
      ${KIOSK_UI ? '' : `<div class="switch-row">
        <span>Plein écran</span>
        <button class="btn" data-action="fullscreen">Basculer</button>
      </div>`}
    </div>`;
}

/* ---- Page « Réseaux » : quels appareils apparaissent sur quel réseau (voir networks.js) ---- */
let netEdit = null;    // appareil dont on choisit le réseau
let netForget = null;  // réseau dont on confirme l'oubli

function networksView() {
  const head = `<div class="title-row"><h1>Réseaux</h1><button class="btn" data-action="nav" data-view="devices">Appareils</button></div>`;
  if (!backend?.networks) return `${head}<div class="empty">Disponible avec Home Assistant.</div>`;
  const nets = backend.networks();
  const devs = backend.deviceList();
  const current = network ? nets.find((n) => sameNetwork(n, network)) : null;
  const netName = (n) => n.ssid || n.name.replace(/^Réseau : /, '') || 'Réseau';

  const row = (d) => {
    const editing = netEdit === d.id;
    return `
      <div class="net-dev">
        <button class="wifi-item ${editing ? 'active' : ''}" data-action="net-edit" data-id="${esc(d.id)}">
          <span>${esc(d.name)}${d.model ? `<br><span class="muted net-model">${esc(d.model)}</span>` : ''}</span>
          <span class="muted">${editing ? 'Fermer' : 'Changer'}</span>
        </button>
        ${editing ? `
          <div class="net-choices">
            ${nets.map((n) => `<button class="key ${d.networks.includes(n.id) ? 'active' : ''}" data-action="net-toggle" data-id="${esc(d.id)}" data-net="${esc(n.id)}">${esc(netName(n))}</button>`).join('')}
            <button class="key ${d.networks.length ? '' : 'active'}" data-action="net-anywhere" data-id="${esc(d.id)}">Partout</button>
          </div>` : ''}
      </div>`;
  };

  const card = (title, badge, list, footer = '') => `
    <div class="card net-card">
      <h3>${esc(title)}${badge ? ` <span class="net-badge">${badge}</span>` : ''}</h3>
      ${list.length ? `<div class="wifi-list net-list">${list.map(row).join('')}</div>` : '<p class="hint">Aucun appareil.</p>'}
      ${footer}
    </div>`;

  const forget = (n) => (netForget === n.id
    ? `<div class="row net-forget"><button class="btn primary danger-fill" data-action="net-forget" data-net="${esc(n.id)}">Oublier « ${esc(netName(n))} »</button><button class="btn" data-action="net-forget-cancel">Annuler</button></div>
       <p class="hint">Ses appareils seront visibles sur tous les réseaux.</p>`
    : `<div class="row net-forget"><button class="btn" data-action="net-forget" data-net="${esc(n.id)}">Oublier ce réseau</button></div>`);

  const ordered = [...nets].sort((a, b) => (b === current) - (a === current));
  return `${head}
    <p class="hint">Un appareil lié à un réseau n’apparaît que quand la tablette est connectée à ce réseau.
      Les nouveaux appareils locaux sont liés tout seuls au réseau où ils fonctionnent.
      Actuellement : <b>${esc(network ? network.ssid || 'Ethernet' : 'aucun réseau')}</b>.</p>
    ${network && !current ? `<div class="chips"><button class="chip-btn" data-action="net-add-current">${icons.plus} Ajouter le réseau actuel</button></div>` : ''}
    <div class="remote">
      ${ordered.map((n) => card(netName(n), n === current ? 'Réseau actuel' : '', devs.filter((d) => d.networks.includes(n.id)), forget(n))).join('')}
      ${card('Partout', 'tous les réseaux', devs.filter((d) => !d.networks.length))}
    </div>`;
}

async function netCall(fn) {
  try { await fn(); } catch (err) { toast(`Échec : ${err.message}`); }
  render();
}

/* ---- Page « Bluetooth » (electron/bluetooth.js) ---- */
let bt = null;              // état : { available, powered, scanning, devices, found }
let btBusy = null;          // adresse de l'appareil en cours d'appairage / connexion
let btPasskey = null;       // code à taper sur le clavier qu'on appaire
let btForget = null;        // appareil dont on confirme l'oubli
const BT_KIND = { audio: 'Audio', input: 'Clavier / souris / manette', phone: 'Téléphone', computer: 'Ordinateur', other: '' };

function bluetoothView() {
  const head = `<div class="title-row"><h1>Bluetooth</h1><button class="btn" data-action="nav" data-view="settings">Réglages</button></div>`;
  if (!bt) return `${head}<div class="empty">Chargement…</div>`;
  if (!bt.available) return `${head}<div class="empty">Aucun adaptateur Bluetooth sur cet appareil.</div>`;
  const power = `
    <div class="switch-row">
      <span>Bluetooth <span class="muted">${bt.powered ? 'activé' : 'désactivé'}</span></span>
      <button class="btn" data-action="bt-power">${bt.powered ? 'Désactiver' : 'Activer'}</button>
    </div>`;
  if (!bt.powered) return `${head}<div class="card">${power}</div>`;

  const sub = (d) => [BT_KIND[d.kind], d.battery != null ? `batterie ${d.battery} %` : ''].filter(Boolean).join(' · ');
  const mine = (d) => {
    const busy = btBusy === d.mac;
    const forgetting = btForget === d.mac;
    return `
      <div class="bt-dev">
        <div class="bt-name">${icons.bluetooth}<span>${esc(d.name)}${sub(d) ? `<br><span class="muted net-model">${esc(sub(d))}</span>` : ''}</span>
          ${d.connected ? '<span class="net-badge">Connecté</span>' : ''}</div>
        <div class="row-btns">
          ${forgetting
            ? `<button class="btn primary danger-fill" data-action="bt-remove" data-mac="${esc(d.mac)}">Oublier</button>
               <button class="btn" data-action="bt-forget-cancel">Annuler</button>`
            : `<button class="btn ${d.connected ? '' : 'primary'}" data-action="${d.connected ? 'bt-disconnect' : 'bt-connect'}" data-mac="${esc(d.mac)}" ${btBusy ? 'disabled' : ''}>
                 ${busy ? '…' : d.connected ? 'Déconnecter' : 'Connecter'}</button>
               <button class="btn" data-action="bt-forget" data-mac="${esc(d.mac)}" ${btBusy ? 'disabled' : ''}>Oublier</button>`}
        </div>
      </div>`;
  };
  const near = (d) => `
    <div class="bt-dev">
      <div class="bt-name">${icons.bluetooth}<span>${esc(d.name)}${sub(d) ? `<br><span class="muted net-model">${esc(sub(d))}</span>` : ''}</span></div>
      <div class="row-btns"><button class="btn primary" data-action="bt-pair" data-mac="${esc(d.mac)}" ${btBusy ? 'disabled' : ''}>
        ${btBusy === d.mac ? 'Appairage…' : 'Appairer'}</button></div>
    </div>`;

  return `${head}
    <div class="remote">
      <div class="card">${power}</div>
      ${btPasskey ? `<div class="card bt-passkey"><h3>Code à taper sur le clavier</h3><p class="bt-code">${esc(btPasskey)}</p>
        <p class="hint">Tapez ce code sur le clavier Bluetooth, puis Entrée.</p></div>` : ''}
      <div class="card">
        <h3>Mes appareils</h3>
        ${bt.devices.length ? `<div class="bt-list">${bt.devices.map(mine).join('')}</div>` : '<p class="hint">Aucun appareil appairé.</p>'}
      </div>
      <div class="card">
        <h3>Appareils à proximité</h3>
        <p class="hint">Mettez l’appareil en mode appairage (souvent : maintenir le bouton Bluetooth ou marche quelques secondes), puis lancez la recherche.</p>
        <div class="row"><button class="btn ${bt.scanning ? '' : 'primary'}" data-action="bt-scan" ${bt.scanning || btBusy ? 'disabled' : ''}>
          ${bt.scanning ? 'Recherche en cours…' : 'Rechercher'}</button></div>
        ${bt.found.length ? `<div class="bt-list">${bt.found.map(near).join('')}</div>` : (bt.scanning ? '' : '<p class="hint">Aucun appareil trouvé pour l’instant.</p>')}
      </div>
    </div>`;
}

/* ---- Jarvis, l'assistant vocal (electron/jarvis.js, electron/jarvis/jarvis.py) ---- */
let jv = null;                 // { installed, installing, running, state, status, memory, settings }
const jvLive = { heard: '', reply: '' };   // dernière phrase entendue / réponse en cours (bulle)
let jvEnroll = null;           // apprentissage de la voix : { step, total, phase }
let jvTrain = null;            // réentraînement du mot d'éveil en cours : { step, ... }
let jvWeb = null;              // entraînement de recherche en cours : { n, total, theme }
let jvForgetAll = false;
let jvHeard = [];          // dernières phrases entendues (pour les corriger)
let jvFixing = null;       // phrase en cours de correction
let jvTasks = [];          // tâches confiées à Claude Code par Jarvis
let jvApplyAsk = false;
let jvHistory = false;     // page Jarvis : historique de toutes les tâches au lieu des seules tâches en cours
const JV_ACTIVE = ['listening', 'thinking', 'speaking'];
const JV_MODELS = {
  'gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf': 'Gemma 4 26B (haute qualité, 17 Go)',
  'gemma-4-26B-A4B-it-UD-IQ3_XXS.gguf': 'Gemma 4 26B (compacte, 11 Go)',
  'gemma-4-E4B_q4_0-it.gguf': 'Gemma 4 E4B (5 Go)',
  'Qwen3-4B-Instruct-2507-Q4_K_M.gguf': 'Qwen 3 4B (2,4 Go)',
};
const jvModel = (f) => JV_MODELS[f] || f;
const JV_TRAIN = {
  'début': 'Démarrage', voix: 'Préparation des voix', jarvis: 'Fabrication des « Jarvis »', phrases: 'Phrases sans « Jarvis »',
  enregistrements: 'Ajout de tes enregistrements', extraits: 'Préparation des extraits', empreintes: 'Analyse des sons',
  validation: 'Vérification', ecoute: 'Écoute de longues conversations', negatifs_difficiles: 'Correction des fausses alertes',
  resultat: 'Derniers réglages', mot: 'Préparation', reflexion: 'Claude relit vos discussions', info: 'Préparation des voix',
  veille: 'Jarvis se renseigne sur Internet',
};

function jarvisBubble() {
  const el = $('#jarvis-overlay');
  if (!el) return;
  const enrolling = jvEnroll && !['fini', 'annule'].includes(jvEnroll.phase);
  const st = jv?.state;
  const active = enrolling || JV_ACTIVE.includes(st);
  el.hidden = !active;
  $('#btn-jarvis')?.classList.toggle('active', Boolean(active));
  if (!active) return;
  let label = '';
  let text = '';
  if (enrolling) {
    label = jvEnroll.phase === 'silence' ? 'Silence, j’écoute la pièce…'
      : jvEnroll.phase === 'rien' ? 'Je n’ai rien entendu, recommence'
      : `Dis « Jarvis » (${jvEnroll.step}/${jvEnroll.total})`;
  } else {
    label = { listening: 'Je vous écoute…', thinking: 'Je réfléchis…', speaking: 'Jarvis' }[st];
    // texte de ce qui est dit : seulement si l'option « Sous-titres » est activée (sinon, juste la voix et l'orbe)
    if (jv?.settings?.subtitles) text = st === 'speaking' ? jvLive.reply : jvLive.heard;
  }
  el.className = `jarvis-overlay ${enrolling ? 'listening' : st}`;
  el.innerHTML = `<div class="jv-orb"></div><div class="jv-text"><div class="jv-label">${esc(label)}</div>
    ${text ? `<div class="jv-say">${esc(text)}</div>` : ''}</div>
    <button class="btn small" data-action="jv-cancel">Arrêter</button>`;
}

function jarvisView() {
  const head = `<div class="title-row"><h1>Jarvis</h1><button class="btn" data-action="nav" data-view="settings">Réglages</button></div>`;
  if (!jv) return `${head}<div class="empty">Chargement…</div>`;
  const inst = jv.installing;
  if (inst) {
    return `${head}<div class="remote"><div class="card"><h3>Installation</h3>
      <p><strong>Étape ${inst.step}/${inst.total}</strong> · ${esc(inst.label)}</p>
      ${inst.log ? `<p class="hint">${esc(inst.log)}</p>` : ''}
      <p class="hint">Tu peux continuer à utiliser la tablette pendant ce temps. L’entraînement du mot « Jarvis » prend 10 à 20 minutes.</p></div></div>`;
  }
  if (!jv.installed) {
    return `${head}<div class="remote"><div class="card"><h3>Assistant vocal</h3>
      <p>Dis « Jarvis » : il t’écoute, allume ou éteint les appareils, et discute avec toi. Tout le son reste sur la tablette ;
      pour les vraies discussions, il utilise Claude (en ligne) si tu es connecté, sinon une IA locale.</p>
      <p class="hint">Téléchargement d’environ 6 à 20 Go selon la mémoire de l’appareil (IA locale comprise), puis entraînement du mot « Jarvis » sur la tablette.</p>
      <div class="row"><button class="btn primary" data-action="jv-install">Installer Jarvis</button></div></div></div>`;
  }
  const S = jv.settings;
  const st = jv.status || {};
  const seg = (key, opts) => `<div class="seg jv-seg">${opts.map(([v, l]) => `<button data-action="jv-set" data-key="${key}" data-value='${esc(JSON.stringify(v))}' class="${S[key] === v ? 'active' : ''}">${esc(l)}</button>`).join('')}</div>`;
  // réglage : titre et explication à gauche, choix à droite (en dessous sur écran étroit)
  const opt = (label, note, body) => `<div class="jv-opt"><div class="jv-opt-text"><strong>${label}</strong>${note ? `<span>${note}</span>` : ''}</div>${body}</div>`;
  const section = (title, body) => `<section class="jv-section"><h3>${title}</h3>${body}</section>`;
  const cloud = st.cloud || {};
  const wake = st.wake;
  const users = st.userSamples || { pos: 0, neg: 0 };
  const on = S.enabled && jv.running;
  const stateText = jvStateText();
  const train = jvTrain && jvTrain.step !== 'fini' && jvTrain.step !== 'echec';
  const facts = jv.memory || [];
  const sug = st.suggest;
  const check = (ok, title, text) => `<div class="jv-check ${ok === true ? 'ok' : ok === false ? 'bad' : ''}"><i></i><div><strong>${title}</strong><span>${text}</span></div></div>`;
  const local = st.local || {};
  const VOICES = [['st:M2', 'Grave', 'posée, par défaut'], ['st:M5', 'Très grave', 'profonde'], ['st:M3', 'Posée', 'médium'],
    ['st:M4', 'Claire', 'plus jeune'], ['st:M1', 'Vive', 'énergique'], ['upmc:1', 'Robot', 'l’ancienne, rapide']];
  return `${head}
    <div class="jv-page">
      <div class="card jv-hero ${on ? esc(jv.state || '') : 'off'}">
        <div class="jv-hero-top">
          <div class="jv-orb"></div>
          <div class="jv-hero-text"><strong>${esc(stateText)}</strong>
            <span>${on ? (jvLive.heard && S.subtitles ? `Dernière phrase : « ${esc(jvLive.heard)} »` : 'Dites « Jarvis », ou touchez « Parler ».') : 'Jarvis n’écoute pas.'}</span></div>
          <button class="btn ${S.enabled ? '' : 'primary'}" data-action="jv-set" data-key="enabled" data-value="${!S.enabled}">${S.enabled ? 'Désactiver' : 'Activer'}</button>
        </div>
        ${on ? `<div class="jv-hero-actions">
          <button class="btn primary jv-talk" data-action="jv-listen">${icons.mic} Parler</button>
          <input class="text-input" id="jv-text" type="text" autocomplete="off" placeholder="Ou écrivez-lui…">
          <button class="btn" data-action="jv-send">Envoyer</button></div>` : ''}
      </div>

      <div class="card">
        ${section('État', `<div class="jv-checks">
          ${check(Boolean(st.mic), 'Micro', st.mic ? 'il entend' : 'aucun micro ne répond')}
          ${check(Boolean(wake), 'Mot « Jarvis »', wake ? `entraîné le ${esc(wake.date || '?')}${wake.jarvis_utilisateur ? ` · ${wake.jarvis_utilisateur} de votre voix` : ''}` : 'pas encore entraîné')}
          ${check(S.mode === 'local' ? undefined : cloud.ok, 'Claude (en ligne)', S.mode === 'local' ? 'non utilisé (mode privé)' : cloud.ok ? 'connecté' : cloud.ok === false ? esc(cloud.error) : 'vérification…')}
          ${check(local.models?.length ? true : false, 'IA locale', local.models?.length ? `${esc(jvModel(local.next))}${local.running ? ' · chargée' : ''}` : 'aucun modèle')}
          ${st.home === false ? check(false, 'Home Assistant', 'pas encore prêt') : ''}
        </div>
        <div class="jv-foot">${st.ram ? `<span class="muted">Mémoire : ${st.ram.total} Go, ${st.ram.available} Go libres</span>` : '<span></span>'}
          <button class="btn small" data-action="jv-check">Revérifier</button></div>
        ${sug ? `<div class="hint notice">${sug.ram} Go de mémoire : une meilleure IA locale tient maintenant (${esc(jvModel(sug.model))}).
          <div class="row"><button class="btn primary" data-action="jv-models">Télécharger la meilleure IA locale</button></div></div>` : ''}`)}
      </div>

      <div class="card">
        ${section('Voix', `<div class="jv-voices">${VOICES.map(([v, l, d]) => `<button class="jv-voice ${S.voice === v ? 'active' : ''}" data-action="jv-voice" data-value="${v}">
            <span class="jv-voice-play">${icons.play}</span><strong>${l}</strong><span>${d}</span></button>`).join('')}</div>
          <p class="hint">Toucher une voix la choisit et la fait entendre.</p>
          ${opt('Sous-titres', 'afficher le texte de ce que Jarvis entend et dit', seg('subtitles', [[false, 'Non'], [true, 'Oui']]))}
          ${opt('Jarvis vous appelle', '', seg('address', [['Monsieur', 'Monsieur'], ['Madame', 'Madame'], ['Sir', 'Sir'], ['', 'Rien']]))}`)}
      </div>

      <div class="card">
        ${section('Discussion', `
          ${opt('Intelligence', 'pour les vraies discussions', seg('mode', [['auto', 'Claude'], ['local', 'Privé (local)']]))}
          ${S.mode === 'auto' ? opt('Modèle Claude', 'Haiku répond plus vite', seg('cloudModel', [['claude-haiku-5-5', 'Haiku 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5']])) : ''}
          ${opt('Compréhension', 'automatique : rapide, et plus précise en cas de doute', seg('whisper', [['auto', 'Auto'], ['base', 'Rapide'], ['small', 'Précise']]))}
          ${opt('Écoute après une réponse', 'si la conversation continue', seg('followup', [[5, '5 s'], [8, '8 s'], [12, '12 s']]))}
          ${opt('Autres sons pendant Jarvis', 'musique, vidéos…', seg('duck', [[5, '5 %'], [15, '15 %'], [30, '30 %']]))}`)}
      </div>

      <div class="card">
        ${section('Mot d’éveil', `
          ${opt('Sensibilité', 'haute : réagit plus facilement, mais se trompe plus', seg('threshold', [[0.9, 'Basse'], [0.8, 'Normale'], [0.65, 'Haute']]))}
          <p class="hint">Jarvis apprend votre voix tout seul (${users.pos} « Jarvis » et ${users.neg} sons à refuser gardés, dont ce
            qui a failli le réveiller : télé, conversations…), puis se réentraîne quand la tablette est au repos et silencieuse.
            Pour aller plus vite, dites-lui « Jarvis » 8 fois.</p>
          ${train ? `<div class="jv-progress"><strong>Réentraînement…</strong> ${esc(JV_TRAIN[jvTrain.step] || jvTrain.step)}
              ${jvTrain.total ? `<div class="jv-bar"><i style="width:${Math.round((100 * jvTrain.fait) / jvTrain.total)}%"></i></div>` : ''}</div>`
            : `<div class="row-btns"><button class="btn primary" data-action="jv-enroll" ${jv.running ? '' : 'disabled'}>Apprendre ma voix</button>
              <button class="btn" data-action="jv-retrain" ${jv.running ? '' : 'disabled'}>Réentraîner</button></div>
              ${opt('Mode apprentissage (la nuit)', `2 à 3 h, tablette au repos : refait le profil de votre voix, fait relire vos
                discussions par Claude pour mieux vous répondre (${st.rules || 0} règles apprises), puis entraîne en profondeur le mot
                « Jarvis » (voix naturelles, 4 fois plus d’exemples). En pause dès qu’un son joue.${wake?.intensif ? ' Dernier : ' + esc(wake.date || '?') + '.' : ''}`,
                `<button class="btn primary" data-action="jv-learn" ${jv.running ? '' : 'disabled'}>Lancer</button>`)}
              ${opt('Entraînement de recherche', jvWeb
                ? `en cours${jvWeb.total ? ` : sujet ${jvWeb.n} sur ${jvWeb.total} (${esc(jvWeb.theme || '')})` : ''}…`
                : `quelques minutes : 3 sujets tirés au hasard (IA, finance, actualité, monde actuel), 3 pages lues au plus
                  par sujet, une fiche courte retenue pour chacun, puis Jarvis dit ce qu’il a appris. Aussi à la voix :
                  « Jarvis, entraîne-toi sur la finance ».`,
                `<button class="btn" data-action="jv-webtrain" ${jv.running && !jvWeb ? '' : 'disabled'}>Lancer</button>`)}`}
          ${opt('Voix reconnues seulement', st.voice ? `ignore un « Jarvis » dit par une voix inconnue (série, radio…). Votre voix : ${st.voice.n} extraits appris`
            : 'votre voix n’est pas encore apprise (« Apprendre ma voix »)', seg('voiceOnly', [[true, 'Oui'], [false, 'Non']]))}
          ${opt('Couper la parole à Jarvis', st.voice ? 'pendant qu’il parle, il se tait dès qu’il reconnaît votre voix, et vous écoute'
            : 'possible une fois votre voix apprise (« Apprendre ma voix ») : c’est elle qui la distingue de sa propre voix', seg('bargeIn', [[true, 'Oui'], [false, 'Non']]))}`)}
      </div>

      <div class="card">
        ${section('Tâches en arrière-plan', `
          <p class="hint">Demandez à Jarvis d’analyser ou de modifier la tablette (« Jarvis, j’ai eu un plantage, analyse et
            corrige », « ajoute-moi un menu qui… ») : il confie la tâche à Claude Code, qui travaille sans vous déranger.
            Rien n’est installé avant « Appliquer » (l’interface redémarre), et rien n’est envoyé sur GitHub.</p>
          ${(() => {
            const shown = jvHistory ? jvTasks : jvTasks.filter(jvCurrent);
            return `${shown.length ? `<div class="jv-facts">${shown.map(jvTaskCard).join('')}</div>`
              : `<p class="hint">${jvHistory ? 'Aucune tâche pour l’instant.' : 'Aucune tâche en cours.'}</p>`}
            <div class="row">
              ${!jvHistory && jvTasks.some(jvPending) && !jvTasks.some((t) => t.etat === 'en cours') ? (jvApplyAsk
                ? '<button class="btn primary" data-action="jv-apply">Appliquer et redémarrer l’interface</button><button class="btn" data-action="jv-apply-cancel">Annuler</button>'
                : '<button class="btn" data-action="jv-apply-ask">Appliquer les modifications…</button>') : ''}
              ${jvTasks.length ? `<button class="btn" data-action="jv-history">${jvHistory ? 'Tâches en cours'
                : `Historique (${jvTasks.length})`}</button>` : ''}</div>`;
          })()}`)}
      </div>

      <div class="card">
        ${section('Ce que Jarvis a entendu', `
          <p class="hint">Une phrase mal comprise ? Touchez-la et écrivez ce que vous avez vraiment dit : Jarvis apprend vos mots
            et ne refera plus la même erreur.</p>
          ${jvHeard.length ? `<div class="jv-facts">${jvHeard.map((h) => jvFixing === h.id
            ? `<div class="jv-fact jv-fixing"><input class="text-input" id="jv-fix" type="text" autocomplete="off" value="${esc(h.text)}">
                <button class="btn small primary" data-action="jv-fix-save" data-id="${esc(h.id)}">Enregistrer</button>
                <button class="btn small" data-action="jv-fix-cancel">Annuler</button></div>`
            : `<button class="jv-fact jv-heard" data-action="jv-fix" data-id="${esc(h.id)}"><span>« ${esc(h.text)} »</span>
                <span class="muted">${h.fixed ? '✓ corrigée' : `${esc(h.id.slice(9, 11))}:${esc(h.id.slice(11, 13))} · Corriger`}</span></button>`).join('')}</div>`
            : '<p class="hint">Rien pour l’instant.</p>'}`)}
      </div>

      <div class="card">
        ${section('Mémoire', `
          ${opt('Ce que Jarvis retient', 'gardé sur la tablette ; envoyé à Claude avec vos questions', seg('memory', [[true, 'Retenir'], [false, 'Rien']]))}
          ${facts.length ? `<div class="jv-facts">${facts.map((f, i) => `<div class="jv-fact"><span>${esc(f.text)}</span>
            <button class="btn small" data-action="jv-forget" data-index="${i}" aria-label="Oublier">✕</button></div>`).join('')}</div>
            <div class="row">${jvForgetAll
              ? '<button class="btn primary danger-fill" data-action="jv-forget-all">Tout oublier</button><button class="btn" data-action="jv-forget-cancel">Annuler</button>'
              : '<button class="btn" data-action="jv-forget-ask">Tout oublier…</button>'}</div>`
            : '<p class="hint">Rien pour l’instant : il retiendra votre prénom, vos goûts, vos habitudes…</p>'}`)}
      </div>
    </div>`;
}

function jvStateText() {
  const S = jv.settings;
  return !S.enabled ? 'Désactivé' : !jv.running ? 'Arrêté'
    : { loading: 'Démarrage…', idle: 'À l’écoute de « Jarvis »', listening: 'Je vous écoute…', thinking: 'Je réfléchis…', speaking: 'Je parle…' }[jv.state] || jv.state;
}

// en-tête de la page Jarvis mis à jour en place (un nouveau rendu effacerait le texte en cours de saisie)
function jvHeroUpdate() {
  const hero = view === 'jarvis' && $('.jv-hero');
  if (!hero || !jv?.settings) return;
  const on = jv.settings.enabled && jv.running;
  hero.className = `card jv-hero ${on ? jv.state || '' : 'off'}`;
  const t = hero.querySelector('.jv-hero-text strong');
  if (t) t.textContent = jvStateText();
  const sub = hero.querySelector('.jv-hero-text span');
  if (sub && on && jvLive.heard && jv.settings.subtitles) sub.textContent = `Dernière phrase : « ${jvLive.heard} »`;
}

async function jvRefresh() {
  try { jv = await window.frhios.jarvis.info(); } catch { jv = null; }
  renderJarvisBtn();
  if (view === 'jarvis') render();
}

function renderJarvisBtn() {
  const b = $('#btn-jarvis');
  if (!b) return;
  b.hidden = !(jv?.installed && jv.running && jv.settings?.enabled);
  jarvisBubble();
}

// Jarvis ne commande et n'évoque pas les appareils liés à un autre réseau (même règle que l'affichage, sans
// « Tout afficher ») ; il écarte lui-même ceux qui sont déconnectés.
let jvScopeSent = '';
function jvSendScope() {
  if (!window.frhios?.jarvis || !backend || network === undefined) return;
  const ids = backend.getEntities().filter((e) => !visibleOnNetwork(e, network)).map((e) => e.id).sort();
  const key = ids.join(',');
  if (key === jvScopeSent) return;
  jvScopeSent = key;
  window.frhios.jarvis.cmd({ cmd: 'scope', hidden: ids });
}

function onJarvisEvent(ev) {
  if (ev.ev === 'state') {
    if (jv) jv.state = ev.state;
    if (ev.state === 'listening' && ev.trigger) { jvLive.heard = ''; jvLive.reply = ''; }
  } else if (ev.ev === 'heard') { jvLive.heard = ev.text; jvLive.reply = ''; }
  else if (ev.ev === 'reply') { jvLive.reply = ev.reset ? '' : jvLive.reply + (ev.delta || ''); }
  else if (ev.ev === 'heardlist') {
    jvHeard = Array.isArray(ev.items) ? ev.items : [];
    if (view === 'jarvis' && !jvFixing && document.activeElement?.id !== 'jv-text') render();
  } else if (ev.ev === 'enroll') {
    jvEnroll = ev;
    if (ev.phase === 'fini') toast('Merci ! Jarvis réapprend ta voix (quelques minutes)');
  } else if (ev.ev === 'ui') {
    // Jarvis ouvre un écran (« Jarvis, ouvre les réglages »)
    if (VIEWS[ev.view]) setView(ev.view);
  } else if (ev.ev === 'tasks') {
    const before = jvTasks.find((t) => t.etat === 'en cours');
    jvTasks = Array.isArray(ev.items) ? ev.items : [];
    const now = before && jvTasks.find((t) => t.id === before.id);
    if (now && now.etat !== 'en cours') {
      toast(now.etat !== 'finie' ? 'La tâche de Jarvis a échoué'
        : jvPending(now) ? 'Tâche de Jarvis terminée : elle attend votre accord (Réglages)' : 'Tâche de Jarvis terminée (Réglages › Jarvis)');
    }
    if (view === 'jarvis') jvTaskMarkSeen();
    renderNav();
    if ((view === 'jarvis' && !jvFixing && document.activeElement?.id !== 'jv-text') || (view === 'settings' && jvTaskNoticeChanged())) render();
  } else if (ev.ev === 'webtrain') {
    jvWeb = ev.done === undefined && !ev.refused ? ev : null;
    if (ev.refused) toast(ev.refused);
    else if (ev.done !== undefined) toast(`Entraînement de Jarvis terminé : ${ev.done} sujet${ev.done > 1 ? 's' : ''} appris`);
    if (view === 'jarvis') render();
  } else if (ev.ev === 'learn') {
    jvTrain = { step: ev.step === 'voix' ? 'voix' : ev.step };
    if (view === 'jarvis') render();
  } else if (ev.ev === 'train') {
    jvTrain = ev;
    if (ev.step === 'fini') toast('Mot d’éveil mis à jour');
    if (view === 'jarvis') render();
  }
  jvHeroUpdate();
  jarvisBubble();
}

async function btRefresh() {
  try { bt = await window.frhios.bluetooth.state(); } catch { bt = { available: false }; }
  if (view === 'bluetooth') render();
}

async function btAction(mac, fn, okMsg) {
  btBusy = mac; btForget = null; render();
  try {
    const r = await fn();
    const ok = typeof r === 'object' ? r.ok : r;
    if (typeof r === 'object' && r.warning) toast(r.warning);
    else toast(ok ? okMsg : (r?.error || 'Échec, réessayez'));
  } catch (err) { toast(`Échec : ${err.message}`); }
  btBusy = null; btPasskey = null;
  await btRefresh();
}

/* ---- Applis ouvertes depuis le terminal (firefox…), voir electron/external-apps.js ---- */
let extApps = { apps: [], focused: null, embedded: null };
let appView = null;           // appli affichée en plein écran (page « app »)
let shownApp = null;          // appli actuellement posée sur la page (pour la ranger en la quittant)
let viewBeforeApp = 'home';

const appLabel = (a) => {
  const n = String(a?.appId || '').split('.').pop() || String(a?.name || '');
  return n ? n[0].toUpperCase() + n.slice(1) : 'Appli';
};
const findApp = (id) => extApps.apps.find((a) => a.id === id);

function renderAppsBar() {
  const bar = $('#apps-bar');
  if (!bar) return;
  bar.innerHTML = extApps.apps.map((a) => `
    <button class="app-chip ${view === 'app' && appView === a.id ? 'active' : ''}" data-action="app-open" data-app="${a.id}"
            aria-label="${esc(appLabel(a))} en plein écran">${icons.fullscreen}<span>${esc(appLabel(a))}</span></button>`).join('');
}

function appPageHTML() {
  const a = findApp(appView);
  if (!a) return '<div class="empty">Cette appli est fermée.</div>';
  return `
    <div class="title-row app-head">
      <h1>${esc(appLabel(a))}</h1>
      <div class="row-btns">
        <button class="btn" data-action="app-kbd" data-app="${a.id}">${icons.keyboard} Clavier</button>
        <button class="btn" data-action="app-tile" data-app="${a.id}">Côte à côte</button>
        <button class="btn" data-action="app-close" data-app="${a.id}">${icons.close} Fermer</button>
      </div>
    </div>
    <div class="app-slot" id="app-slot"></div>`;
}

// Zone où l'appli flotte : sous l'en-tête de la page, jusqu'au bas de la zone de contenu (le clavier reste visible)
function appRect() {
  const slot = $('#app-slot');
  if (!slot) return null;
  const v = $('.view').getBoundingClientRect();
  const top = slot.getBoundingClientRect().top;
  return { x: v.left, y: top, width: v.width, height: Math.max(100, v.bottom - top) };
}

// Après chaque rendu : poser l'appli de la page « app », ranger celle qu'on quitte
function syncAppView() {
  const api = window.frhios?.apps;
  if (!api) return;
  const want = view === 'app' && findApp(appView) ? appView : null;
  if (shownApp && shownApp !== want && findApp(shownApp)?.mode === 'embedded') api.action(shownApp, 'hide');
  if (want) {
    const rect = appRect();
    if (rect && (shownApp !== want || findApp(want)?.mode !== 'embedded')) api.action(want, 'embed', rect);
    else if (rect) api.setRect(rect);
  }
  shownApp = want;
}

function leaveAppView() {
  appView = null;
  setView(viewBeforeApp && viewBeforeApp !== 'app' ? viewBeforeApp : 'home');
}

const VIEWS = {
  home: homeView, devices: devicesView, tv: tvView, settings: settingsView, networks: networksView, bluetooth: bluetoothView, app: appPageHTML,
  jarvis: jarvisView,
  setup: () => '<div id="setup-box"></div>',
};

/* ============================== Fenêtre de détail ============================== */

const PALETTE = [
  [255, 255, 255], [255, 180, 90], [255, 80, 80], [255, 140, 0],
  [80, 220, 120], [60, 180, 255], [110, 90, 255], [255, 90, 200],
];
const WHITES = [['Chaud', 2700], ['Neutre', 4000], ['Froid', 6000]];

function sheetHTML(e) {
  const on = isOn(e);
  return `
    <div class="sheet" role="dialog" aria-label="${esc(e.name)}">
      <div class="sheet-head">
        <h3>${esc(e.name)}</h3>
        <button class="btn ${on ? '' : 'primary'}" data-action="toggle" data-id="${esc(e.id)}">${on ? 'Éteindre' : 'Allumer'}</button>
      </div>

      ${e.domain === 'media_player' ? playerControlsHTML(e) : ''}

      ${hasBrightness(e) ? `
        <div class="field-label"><span>Luminosité</span><span id="bright-val">${brightnessPct(e)} %</span></div>
        <input type="range" id="bright" min="1" max="100" value="${brightnessPct(e)}" data-id="${esc(e.id)}">` : ''}

      ${hasColor(e) ? `
        <div class="field-label"><span>Couleur</span></div>
        <div class="swatches">
          ${PALETTE.map((c) => `<button class="swatch" style="--c:rgb(${c})" data-action="light-color" data-id="${esc(e.id)}" data-rgb="${c}" aria-label="Couleur"></button>`).join('')}
        </div>` : ''}

      ${hasTemp(e) ? `
        <div class="field-label"><span>Blanc</span></div>
        <div class="seg">
          ${WHITES.map(([n, k]) => `<button data-action="light-temp" data-id="${esc(e.id)}" data-k="${k}">${n}</button>`).join('')}
        </div>` : ''}

      <div style="margin-top:1.6rem"><button class="btn" data-action="close-sheet" style="width:100%">Fermer</button></div>
    </div>`;
}

// Enceinte / lecteur (Google Home, Chromecast…) : volume et lecture
function playerControlsHTML(e) {
  if (isUnavailable(e)) return '<p class="hint">Indisponible.</p>';
  const vol = e.attributes.volume_level;
  const playing = e.state === 'playing';
  const title = [e.attributes.media_title, e.attributes.media_artist].filter(Boolean).join(' · ');
  return `
      ${title ? `<p class="hint">${esc(title)}</p>` : ''}
      ${vol != null ? `
        <div class="field-label"><span>Volume</span><span data-val="player-vol">${Math.round(vol * 100)} %</span></div>
        <input type="range" class="player-vol" min="0" max="100" value="${Math.round(vol * 100)}" data-id="${esc(e.id)}" data-label="player-vol">` : ''}
      ${['playing', 'paused'].includes(e.state) ? `
        <div class="seg" style="margin-top:1rem">
          <button data-action="player" data-svc="media_previous_track" data-id="${esc(e.id)}" aria-label="Précédent">⏮</button>
          <button data-action="player" data-svc="media_play_pause" data-id="${esc(e.id)}">${playing ? 'Pause' : 'Lecture'}</button>
          <button data-action="player" data-svc="media_next_track" data-id="${esc(e.id)}" aria-label="Suivant">⏭</button>
        </div>` : ''}`;
}

let powerOpen = false;              // fenêtre « Éteindre / Redémarrer » ouverte

function powerHTML() {
  return `
    <div class="sheet" role="dialog" aria-label="Alimentation">
      <div class="sheet-head"><h3>Alimentation</h3></div>
      <div class="power-grid">
        <button class="btn primary danger-fill" data-action="power-do" data-what="poweroff">Éteindre l’appareil</button>
        <button class="btn" data-action="power-do" data-what="reboot">Redémarrer</button>
        <button class="btn" data-action="close-sheet">Annuler</button>
      </div>
    </div>`;
}

function renderSheet() {
  const host = $('#sheet');
  if (powerOpen) { host.innerHTML = powerHTML(); host.hidden = false; return; }
  const e = sheetId && byId(sheetId);
  if (!e) { host.hidden = true; host.innerHTML = ''; return; }
  host.innerHTML = sheetHTML(e);
  host.hidden = false;
}

// Les sites web (YouTube, Deezer, administration de Home Assistant) sont des vues/fenêtres NATIVES posées
// par-dessus l'interface : aucune fenêtre de la page ne peut passer devant. Tant qu'une fenêtre de dialogue
// est ouverte, on les masque (elles restent chargées : la musique continue) puis on les remet.
let webSuspended = false;
function suspendWeb() {
  if (shownPersistent && !webSuspended) { pages[shownPersistent]?.onHide(); webSuspended = true; }
}
function resumeWeb() {
  if (webSuspended) { webSuspended = false; if (shownPersistent) pages[shownPersistent]?.onShow(); }
}

function openSheet(id) { suspendWeb(); sheetId = id; renderSheet(); }
function openPower() { suspendWeb(); powerOpen = true; renderSheet(); }
function closeSheet() { sheetId = null; powerOpen = false; renderSheet(); render(); resumeWeb(); }

/* ============================== Rendu ============================== */

let updateAvailable = false;     // une nouvelle version de l'application est disponible
// Pastille sur « Réglages » : bleue quand une tâche de Jarvis attend l'accord de l'utilisateur, dorée sinon
// (mise à jour disponible, tâche terminée pas encore vue)
function settingsBadge() {
  if (jvTasks.some(jvPending)) return ' badge info';
  return updateAvailable || jvTaskUnseen() ? ' badge' : '';
}
function renderNav() {
  $('#nav').innerHTML = visibleNav().map((n) => n.id === 'spacer'
    ? '<div class="spacer"></div>'
    : `<button data-action="nav" data-view="${n.id}" class="${n.id === view ? 'active' : ''}${n.id === 'settings' ? settingsBadge() : ''}"
               ${n.id === view ? 'aria-current="page"' : ''}>${n.icon}<span>${n.label}</span></button>`).join('');
}

function render() {
  const dyn = $('#v-dyn');
  const persistent = PERSISTENT.includes(view) && pages[view] ? view : null;
  PERSISTENT.forEach((id) => { const el = $(`#v-${id}`); if (el) el.hidden = id !== persistent; });
  dyn.hidden = Boolean(persistent);
  if (!persistent) dyn.innerHTML = (VIEWS[view] || homeView)();

  // Prévenir une page persistante uniquement quand elle apparaît ou disparaît
  if (persistent !== shownPersistent) {
    pages[shownPersistent]?.onHide();
    shownPersistent = persistent;
    pages[persistent]?.onShow();
  }
  if (view === 'settings') { mountWifi($('#wifi-box')); mountUpdate($('#update-box'), { toast }); }
  if (view === 'setup') mountSetup($('#setup-box'), { toast });
  renderAppsBar();
  syncAppView();
  tickClock();
}

// Pastille sur « Réglages » quand une tâche de Jarvis s'est terminée et n'a pas encore été vue (page Jarvis)
function jvTaskUnseen() {
  const done = jvTasks.find((t) => t.etat !== 'en cours');
  let seen = '';
  try { seen = localStorage.getItem('jvTaskSeen') || ''; } catch { /* stockage indisponible */ }
  return Boolean(done && done.id > seen);
}
// Tâche finie qui a modifié la tablette, pas encore installée : elle attend l'accord de l'utilisateur
function jvPending(t) { return t.etat === 'finie' && Boolean(t.modifie) && !t.applique; }
// Tâche encore « en cours » pour l'utilisateur : elle travaille, ou ses modifications attendent son accord
function jvCurrent(t) { return t.etat === 'en cours' || jvPending(t); }
// Date complète d'une tâche, tirée de son identifiant (AAAAMMJJ-HHMMSS) : « 13/12/2026 à 14 h 05 »
function jvTaskDate(t) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(t.id || '');
  return m ? `${m[3]}/${m[2]}/${m[1]} à ${m[4]} h ${m[5]}` : (t.debut || '');
}
function jvTaskCard(t) {
  return `<div class="jv-task">
    <div class="jv-task-head"><strong>${esc(t.demande.length > 140 ? `${t.demande.slice(0, 140)}…` : t.demande)}</strong>
      <span class="jv-task-state ${t.etat === 'finie' ? 'ok' : t.etat === 'échec' ? 'bad' : ''}">${esc(t.etat)}</span></div>
    <span class="muted">${jvHistory ? `Le ${esc(jvTaskDate(t))}${t.fin ? `, terminée le ${esc(t.fin)}` : ''}`
      : `${esc(t.debut)}${t.fin ? ` → ${esc(t.fin)}` : ''}`}${jvPending(t) ? ' · en attente de votre accord'
      : t.applique ? ` · installée le ${esc(t.applique)}` : ''}</span>
    ${t.etat === 'en cours' ? `<p class="muted">${esc(jvProgressText(t))}</p>` : ''}
    ${t.resultat ? `<p>${esc(t.resultat)}</p>` : ''}</div>`;
}

// Où en est une tâche en cours (avancement envoyé par Jarvis toutes les quelques secondes)
function jvProgressText(t) {
  const av = t.avancement || {};
  const mins = t.debut_ts ? Math.max(0, Math.round((Date.now() / 1000 - t.debut_ts) / 60)) : null;
  const parts = [mins === null ? 'En cours' : `En cours depuis ${mins} min`];
  if (av.plan?.total) parts.push(`étape ${Math.min(av.plan.fait + 1, av.plan.total)} sur ${av.plan.total}${av.plan.actuel ? ` : ${av.plan.actuel}` : ''}`);
  if (av.actions) parts.push(`${av.actions} action${av.actions > 1 ? 's' : ''}, en ce moment : ${av.etape || '…'}`);
  return parts.join(' · ');
}

// Bandeau en haut des Réglages : tâche en cours, ou modifications qui attendent l'accord de l'utilisateur
let jvNoticeShown = '';
function jvTaskNotice() {
  const n = jvTasks.filter(jvPending).length;
  const running = jvTasks.some((t) => t.etat === 'en cours');
  jvNoticeShown = `${n}/${running}`;
  if (!n && !running) return '';
  return `<div class="hint notice">${n
    ? `${n > 1 ? `${n} tâches de Jarvis sont terminées et attendent` : 'Une tâche de Jarvis est terminée et attend'} votre accord :
       rien n’est installé tant que vous ne l’avez pas confirmé (bouton « Appliquer » sur la page Jarvis, ou à la voix :
       « Jarvis, installe les modifications », puis « oui »).`
    : 'Jarvis a une tâche en cours en arrière-plan (« Jarvis, où en est la tâche ? »).'}
    <div class="row"><button class="btn${n ? ' primary' : ''}" data-action="open-jarvis">Voir</button></div></div>`;
}
function jvTaskNoticeChanged() {
  const n = jvTasks.filter(jvPending).length;
  const running = jvTasks.some((t) => t.etat === 'en cours');
  return `${n}/${running}` !== jvNoticeShown && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
}

function jvTaskMarkSeen() {
  const done = jvTasks.find((t) => t.etat !== 'en cours');
  if (done) try { localStorage.setItem('jvTaskSeen', done.id); } catch { /* ignoré */ }
}

// Tâches et phrases entendues : Jarvis les envoie à son démarrage, souvent avant que la page soit chargée (alors
// perdues). La page les redemande elle-même : à son chargement, quand Jarvis démarre, à l'ouverture de sa page.
function jvAskLists() {
  if (!window.frhios?.jarvis) return;
  window.frhios.jarvis.cmd({ cmd: 'tasks' });
  window.frhios.jarvis.cmd({ cmd: 'heard' });
}

function setView(v) {
  view = v;
  if (v === 'jarvis') { jvTaskMarkSeen(); jvAskLists(); }
  try { history.replaceState(null, '', `#${v}`); } catch { /* ignoré */ }
  renderNav();
  render();
  $('.view').scrollTop = 0;
}

let rafPending = false;
function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    entities = shownEntities();
    if (powerOpen) return;
    if (sheetId) { if (!dragging) renderSheet(); return; }
    // Ne pas écraser un champ de saisie ou un curseur en cours d'utilisation
    if (view === 'settings' || view === 'setup' || dragging) return;
    render();
  });
}

function tickClock() {
  const c = $('#clock');
  if (!c) return;
  const now = new Date();
  c.textContent = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const date = now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  $('#date').textContent = date.charAt(0).toUpperCase() + date.slice(1);
}

function setStatus(kind, text) {
  const s = $('#status');
  s.className = `status ${kind === 'connecting' ? '' : kind}`;
  $('#status-text').textContent = text;
}

/* ============================== Backend ============================== */

async function startBackend() {
  if (backend) backend.close();
  backend = null;
  backendToken = null;
  entities = [];
  const m = mode();

  if (m === 'local') {
    // HA local pas encore prêt (premier démarrage, conteneur qui démarre…) : on attend son signal
    if (!haLocal) {
      const r = await window.frhios.ha.status();
      haLocal = r?.ok ? r.result : null;
    }
    if (haLocal?.state !== 'ready' || !haLocal.token) {
      setStatus(haLocal?.state === 'foreign' || haLocal?.state === 'error' ? 'err' : 'connecting',
        haLocal?.message || 'Démarrage de Home Assistant…');
      if (view !== 'settings' && view !== 'setup') render();
      return;
    }
  }

  setStatus('connecting', 'Connexion…');
  if (m === 'local') {
    backendToken = haLocal.token;
    backend = new HABackend(haLocal.url, haLocal.token);
  } else {
    backend = m === 'ha' ? new HABackend(settings.haUrl, settings.haToken) : new MockBackend();
  }
  backend.onChange(scheduleRender);
  backend.onStatus(setStatus);
  try {
    await backend.connect();
    entities = shownEntities();
  } catch (err) {
    setStatus('err', 'Hors ligne');
    toast(err.message);
  }
  if (view !== 'settings') render();
}

/* ============================== Actions ============================== */

const rgbFrom = (str) => str.split(',').map(Number);

const ACTIONS = {
  nav: (el) => (el.dataset.view === 'power' ? openPower() : setView(el.dataset.view)),

  'power-do': async (el) => {
    const what = el.dataset.what;
    const r = await window.frhios.system.power(what);
    if (r?.ok) {
      toast(what === 'reboot' ? 'Redémarrage…' : 'Extinction…');
      closeSheet();
    } else {
      toast(r?.error || 'Action refusée');
      closeSheet();
    }
  },

  toggle: (el) => {
    const e = byId(el.dataset.id);
    if (!e) return;
    // Télé : comme le bouton de la télécommande (télécommande + réveil par le réseau). Les lecteurs
    // multimédias n'acceptent pas toujours « toggle » (la télé Philips le refuse) : marche/arrêt explicite.
    if (e.domain === 'media_player' || e.domain === 'remote') {
      const { tv, remote } = tvEntities();
      if (e.id === tv?.id || e.id === remote?.id) { ACTIONS['tv-power'](); return; }
      if (e.domain === 'media_player') { call('media_player', isOn(e) ? 'turn_off' : 'turn_on', e.id); return; }
    }
    call(e.domain, 'toggle', e.id);
  },

  more: (el) => {
    const e = byId(el.dataset.id);
    if (!e) return;
    // La télé : sa télécommande ; une enceinte (Google Home…) : sa fenêtre de réglages
    if (e.domain === 'media_player' && e.id === tvEntities().tv?.id) setView('tv'); else openSheet(e.id);
  },

  'close-sheet': () => closeSheet(),

  'all-off': () => {
    const amb = ambilight();
    [...lights(), ...switches(), ...(amb && !lights().includes(amb) ? [amb] : [])]
      .filter(isOn).forEach((e) => call(e.domain, 'turn_off', e.id));
    toast('Lumières et prises éteintes');
  },

  ambiance: () => {
    lights().filter(hasTemp).forEach((e) =>
      call('light', 'turn_on', e.id, { brightness_pct: 30, color_temp_kelvin: 2700 }));
    toast('Ambiance chaude');
  },

  // Scène ou script Home Assistant (créé dans HA › Paramètres › Automatisations et scènes)
  'run-action': (el) => {
    const e = byId(el.dataset.id);
    if (!e) return;
    call(e.domain, 'turn_on', e.id);
    toast(e.name);
  },

  'light-color': (el) => call('light', 'turn_on', el.dataset.id, { rgb_color: rgbFrom(el.dataset.rgb) }),
  player: (el) => call('media_player', el.dataset.svc, el.dataset.id),
  'light-effect': (el) => call('light', 'turn_on', el.dataset.id, { effect: el.dataset.effect }),
  'light-temp': (el) => call('light', 'turn_on', el.dataset.id, { color_temp_kelvin: Number(el.dataset.k) }),

  'tv-power': async () => {
    const { tv, remote } = tvEntities();
    const on = (remote && isOn(remote)) || (tv && isOn(tv));
    if (on) {
      if (remote) call('remote', 'turn_off', remote.id); else call('media_player', 'turn_off', tv.id);
      return;
    }
    // Télé éteinte : en veille profonde elle n'écoute plus HA, on la réveille par le réseau
    // (Wake-on-LAN, 3 envois espacés), puis on lui demande de s'allumer quand elle répond.
    const mac = remote?.mac || tv?.mac || TV_MAC;
    if (window.frhios?.net) {
      toast('Allumage de la télé…');
      for (let i = 0; i < 3; i++) {
        window.frhios.net.wake(mac);
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    const target = remote || tv;
    if (target && !isUnavailable(target)) call(target.domain, 'turn_on', target.id);
  },
  'tv-vol': (el) => {
    const { tv } = tvEntities();
    if (!tv) return;
    if (el.dataset.svc === 'volume_mute') {
      call('media_player', 'volume_mute', tv.id, { is_volume_muted: !tv.attributes.is_volume_muted });
    } else call('media_player', el.dataset.svc, tv.id);
  },
  'tv-cmd': (el) => {
    const r = entities.find((e) => e.domain === 'remote');
    if (r) call('remote', 'send_command', r.id, { command: el.dataset.cmd });
    else toast('Entité « remote » introuvable pour la télé');
  },
  'tv-app': (el) => {
    const r = entities.find((e) => e.domain === 'remote');
    if (r) call('remote', 'turn_on', r.id, { activity: el.dataset.url });
    else toast('Entité « remote » introuvable pour la télé');
  },

  'set-backend': (el) => {
    settings.backend = el.dataset.value;
    persist();
    if (settings.backend !== 'ha') startBackend();   // 'ha' : on attend l'adresse et le jeton
    render();
  },
  'open-setup': () => setView('setup'),
  'app-open': (el) => {
    const id = Number(el.dataset.app);
    if (!findApp(id)) return;
    if (view !== 'app') viewBeforeApp = view;
    appView = id;
    setView('app');
  },
  'app-kbd': (el) => { const a = findApp(Number(el.dataset.app)); if (a) osk?.toggleApp({ id: a.id, name: appLabel(a) }); },
  'app-tile': (el) => { const id = Number(el.dataset.app); shownApp = null; window.frhios?.apps?.action(id, 'tile'); leaveAppView(); },
  'app-close': (el) => { const id = Number(el.dataset.app); shownApp = null; window.frhios?.apps?.action(id, 'close'); leaveAppView(); },
  'open-networks': () => { netEdit = null; netForget = null; setView('networks'); },
  'net-edit': (el) => { netEdit = netEdit === el.dataset.id ? null : el.dataset.id; render(); },
  'net-toggle': (el) => {
    const d = backend.deviceList().find((x) => x.id === el.dataset.id);
    if (!d) return;
    const nets = d.networks.includes(el.dataset.net) ? d.networks.filter((n) => n !== el.dataset.net) : [...d.networks, el.dataset.net];
    netCall(() => backend.setDeviceNetworks(d.id, nets));
  },
  'net-anywhere': (el) => netCall(() => backend.setDeviceNetworks(el.dataset.id, [])),
  'net-add-current': () => netCall(() => backend.addNetwork(network)),
  'net-forget': (el) => {
    if (netForget !== el.dataset.net) { netForget = el.dataset.net; render(); return; }
    netForget = null;
    netCall(() => backend.deleteNetwork(el.dataset.net));
  },
  'net-forget-cancel': () => { netForget = null; render(); },
  'open-jarvis': () => { jvForgetAll = false; jvHistory = false; setView('jarvis'); jvRefresh(); window.frhios.jarvis.cmd({ cmd: 'status' }); },
  'jv-install': async () => {
    const r = window.frhios.jarvis.install(false);
    jvRefresh();
    const res = await r;
    toast(res.ok ? 'Jarvis est installé : dis « Jarvis » !' : `Installation : ${res.error}`);
    jvRefresh();
  },
  'jv-models': async () => {
    const r = window.frhios.jarvis.install(true);
    jvRefresh();
    const res = await r;
    toast(res.ok ? 'Nouvelle IA locale installée' : `Téléchargement : ${res.error}`);
    jvRefresh();
  },
  'jv-set': async (el) => {
    let v; try { v = JSON.parse(el.dataset.value); } catch { return; }
    jv = await window.frhios.jarvis.set({ [el.dataset.key]: v });
    renderJarvisBtn(); render();
  },
  'jv-listen': () => { window.frhios.jarvis.cmd({ cmd: 'listen' }); },
  'jv-voice': async (el) => {
    const voice = el.dataset.value;
    jv = await window.frhios.jarvis.set({ voice });
    render();
    window.frhios.jarvis.cmd({ cmd: 'preview', voice });
  },
  // bouton « Parler à Jarvis » des Réglages : ouvre la conversation comme si on avait dit « Jarvis »
  'jv-talk': () => {
    if (!(jv?.running && jv.settings?.enabled)) { toast('Jarvis est en pause : activez-le dans Réglages › Jarvis'); return; }
    if (JV_ACTIVE.includes(jv.state)) return;   // déjà en conversation
    window.frhios.jarvis.cmd({ cmd: 'listen' });
  },
  'jarvis-btn': () => { window.frhios.jarvis.cmd({ cmd: JV_ACTIVE.includes(jv?.state) ? 'cancel' : 'listen' }); },
  'jv-cancel': () => { window.frhios.jarvis.cmd({ cmd: 'cancel' }); jvEnroll = null; jarvisBubble(); },
  'jv-send': () => {
    const input = $('#jv-text');
    const text = input?.value.trim();
    if (!text) return;
    input.value = '';
    osk?.hide?.();
    window.frhios.jarvis.cmd({ cmd: 'text', text });
  },
  'jv-check': () => { window.frhios.jarvis.cmd({ cmd: 'status', cloud: true }); toast('Vérification…'); },
  'jv-enroll': () => { jvEnroll = { step: 0, total: 8, phase: 'silence' }; jarvisBubble(); window.frhios.jarvis.cmd({ cmd: 'enroll' }); },
  'jv-retrain': () => { jvTrain = { step: 'début' }; render(); window.frhios.jarvis.cmd({ cmd: 'retrain' }); },
  'jv-webtrain': () => { jvWeb = { n: 0, total: 0 }; render(); window.frhios.jarvis.cmd({ cmd: 'webtrain' }); },
  'jv-learn': () => { jvTrain = { step: 'début', big: true }; render(); window.frhios.jarvis.cmd({ cmd: 'learn' }); },
  'jv-train-big': () => { jvTrain = { step: 'début', big: true }; render(); window.frhios.jarvis.cmd({ cmd: 'retrain', big: true }); },
  'jv-forget': (el) => { window.frhios.jarvis.cmd({ cmd: 'memory', op: 'delete', index: Number(el.dataset.index) }); },
  'jv-forget-ask': () => { jvForgetAll = true; render(); },
  'jv-fix': (el) => {
    jvFixing = el.dataset.id;
    render();
    const inp = $('#jv-fix');
    if (inp) { inp.focus(); inp.select(); }
  },
  'jv-fix-cancel': () => { jvFixing = null; render(); },
  'jv-apply-ask': () => { jvApplyAsk = true; render(); },
  'jv-apply-cancel': () => { jvApplyAsk = false; render(); },
  'jv-history': () => { jvHistory = !jvHistory; jvApplyAsk = false; render(); },
  'jv-apply': () => { jvApplyAsk = false; toast('Installation : l’interface redémarre…'); window.frhios.jarvis.cmd({ cmd: 'apply' }); },
  'jv-fix-save': (el) => {
    const text = ($('#jv-fix')?.value || '').trim();
    if (text) {
      window.frhios.jarvis.cmd({ cmd: 'correct', id: el.dataset.id, text });
      toast('Merci ! Jarvis retient ce mot');
    }
    jvFixing = null;
    render();
  },
  'jv-forget-cancel': () => { jvForgetAll = false; render(); },
  'jv-forget-all': () => { jvForgetAll = false; window.frhios.jarvis.cmd({ cmd: 'memory', op: 'clear' }); },
  'open-bluetooth': () => { btForget = null; setView('bluetooth'); btRefresh(); },
  'bt-power': async () => { await window.frhios.bluetooth.power(!bt?.powered); btRefresh(); },
  'bt-scan': async () => {
    bt = { ...bt, scanning: true, found: [] }; render();
    await window.frhios.bluetooth.scan();
    btRefresh();
  },
  'bt-pair': (el) => { const { mac } = el.dataset; btAction(mac, () => window.frhios.bluetooth.pair(mac), 'Appareil appairé et connecté'); },
  'bt-connect': (el) => { const { mac } = el.dataset; btAction(mac, () => window.frhios.bluetooth.connect(mac), 'Connecté'); },
  'bt-disconnect': (el) => { const { mac } = el.dataset; btAction(mac, () => window.frhios.bluetooth.disconnect(mac), 'Déconnecté'); },
  'bt-forget': (el) => { btForget = el.dataset.mac; render(); },
  'bt-forget-cancel': () => { btForget = null; render(); },
  'bt-remove': (el) => { const { mac } = el.dataset; btAction(mac, () => window.frhios.bluetooth.remove(mac), 'Appareil oublié'); },
  'toggle-ha-pw': () => { showHaPassword = !showHaPassword; render(); },
  'toggle-show-all': () => { settings.showAll = !settings.showAll; persist(); entities = shownEntities(); render(); },
  'save-settings': () => {
    settings.haUrl = $('#ha-url').value.trim();
    settings.haToken = $('#ha-token').value.trim();
    persist();
    startBackend();
  },
  'toggle-cursor': () => {
    settings.hideCursor = !settings.hideCursor;
    persist();
    applyCursor();
    render();
  },
  'open-admin': () => setView('admin'),
  'open-terminal': () => setView('terminal'),
  'cycle-osk': () => {
    settings.osk = { auto: 'on', on: 'off', off: 'auto' }[settings.osk] || 'auto';
    persist();
    render();
  },
  fullscreen: () => toggleFullscreen(),
};

function applyCursor() {
  document.body.classList.toggle('hide-cursor', !!settings.hideCursor);
}

function toggleFullscreen() {
  if (KIOSK_UI) return;
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => toast('Plein écran refusé'));
}

/* ============================== Initialisation ============================== */

function bind() {
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]');
    if (el) { ACTIONS[el.dataset.action]?.(el); return; }
    // clic sur le fond de la fenêtre de détail = fermer
    if (ev.target.id === 'sheet') closeSheet();
  });

  // Curseurs de la fenêtre de détail : on envoie la valeur au fil de l'eau (avec une petite pause)
  let sliderTimer = null;
  document.addEventListener('input', (ev) => {
    const vol = ev.target.classList?.contains('player-vol');
    const own = vol || ev.target.classList?.contains('light-bright');
    if (ev.target.id !== 'bright' && !own) return;
    const v = Number(ev.target.value);
    const label = own ? $(`[data-val="${ev.target.dataset.label}"]`) : $('#bright-val');
    if (label) label.textContent = `${v} %`;
    if (vol) {
      clearTimeout(sliderTimer);
      sliderTimer = setTimeout(() => call('media_player', 'volume_set', ev.target.dataset.id, { volume_level: v / 100 }), 120);
      return;
    }
    clearTimeout(sliderTimer);
    sliderTimer = setTimeout(() => call('light', 'turn_on', ev.target.dataset.id, { brightness_pct: v }), 120);
  });

  document.addEventListener('pointerdown', (ev) => { if (ev.target.type === 'range') dragging = true; });
  const release = () => { if (dragging) { dragging = false; scheduleRender(); } };
  document.addEventListener('pointerup', release);
  document.addEventListener('pointercancel', release);

  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && (sheetId || powerOpen)) closeSheet(); });

  $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
}

function init() {
  $('#btn-fullscreen').innerHTML = icons.fullscreen;
  $('#btn-fullscreen').hidden = KIOSK_UI;
  $('.view').innerHTML = '<div id="v-dyn"></div><div id="v-music" hidden></div><div id="v-admin" hidden></div><div id="v-terminal" hidden></div>';
  // Dans Electron : vrais sites YouTube/Deezer. Dans un navigateur : lecteurs intégrés via des liens.
  $('#brand-mark').innerHTML = icons.flower;
  osk = createOsk({ root: $('#osk'), getSettings: () => settings, bridge: window.frhios?.osk });
  if (window.frhios?.music) {
    pages.music = createElectronMusicPage($('#v-music'), settings, persist, icons, osk);
    pages.admin = createElectronMusicPage($('#v-admin'), settings, persist, icons, osk,
      { services: ADMIN_SERVICES, tabKey: 'adminTab' });
    if (window.frhios.terminal) pages.terminal = createTerminalPage($('#v-terminal'), icons, osk);
  } else {
    pages.music = createMusicPage($('#v-music'), settings, persist);
  }

  const params = new URLSearchParams(location.search);
  if (params.has('kiosk')) { settings.hideCursor = true; }
  if (params.has('lite')) document.documentElement.classList.add('lite');
  applyCursor();

  const fromHash = location.hash.slice(1);
  if (NAV.some((n) => n.id === fromHash)) view = fromHash;

  // Home Assistant local : quand il devient prêt (ou change de jeton), on (re)connecte l'interface
  onHaStatus((st) => {
    const was = haLocal;
    haLocal = st;
    if (mode() !== 'local') return;
    if (st.state === 'ready' && st.token && st.token !== backendToken) startBackend();
    else if (st.state !== 'ready') {
      setStatus(st.state === 'foreign' || st.state === 'error' ? 'err' : 'connecting', st.message);
      if (!backend && view !== 'settings' && view !== 'setup') render();
    }
    if (view === 'settings' && was?.state !== st.state) render();
  });

  bind();
  renderNav();
  render();
  setInterval(tickClock, 1000);
  startBackend();
  // Applis ouvertes depuis le terminal : barre en haut, plein écran, clavier à l'écran
  const appsApi = window.frhios?.apps;
  if (appsApi) {
    const onApps = (st) => {
      if (!st) return;
      extApps = st;
      if (view === 'app' && !findApp(appView)) { shownApp = null; leaveAppView(); return; }
      renderAppsBar();
    };
    appsApi.onState(onApps);
    appsApi.state().then(onApps).catch(() => {});
    // L'appli prend le focus (on l'a touchée) : si le clavier est ouvert, il tape dedans
    appsApi.onFocus((id) => {
      const a = findApp(id);
      if (a && osk?.isOpen()) osk.setAppTarget({ id: a.id, name: appLabel(a) });
    });
    // Toucher l'interface ailleurs que sur le clavier : les touches reviennent à l'interface (terminal…)
    document.addEventListener('pointerdown', (ev) => {
      if (!osk?.appTarget() || ev.target.closest?.('#osk, [data-action="app-kbd"]')) return;
      osk.setAppTarget(null);
    }, true);
    // La zone de contenu change de taille (clavier ouvert/fermé, rotation) : l'appli en plein écran suit
    new ResizeObserver(() => { if (view === 'app' && shownApp) { const r = appRect(); if (r) appsApi.setRect(r); } }).observe($('.view'));
  }

  // Jarvis : état de l'assistant (bulle quand il écoute ou parle, page Réglages › Jarvis)
  if (window.frhios?.jarvis) {
    window.frhios.jarvis.onInfo((info) => {
      const wasRunning = jv?.running;
      jv = info;
      if (info?.running && !wasRunning) jvAskLists();   // Jarvis (re)démarré : listes envoyées avant le chargement
      renderJarvisBtn();
      if (view === 'jarvis' && !document.activeElement?.matches?.('#jv-text')) render();
    });
    window.frhios.jarvis.onEvent(onJarvisEvent);
    jvAskLists();
    $('#btn-jarvis').innerHTML = icons.mic;
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && ev.target.id === 'jv-text') ACTIONS['jv-send']();
      if (ev.key === 'Enter' && ev.target.id === 'jv-fix') $('[data-action="jv-fix-save"]')?.click();
    });
    jvRefresh();
  }

  // Bluetooth : l'état arrive du processus principal pendant une recherche ou après un appairage
  if (window.frhios?.bluetooth) {
    window.frhios.bluetooth.onState((st) => { bt = st; if (view === 'bluetooth') render(); });
    window.frhios.bluetooth.onPasskey((code) => { btPasskey = code; if (view === 'bluetooth') render(); });
    // Connexion / déconnexion faite par l'appareil lui-même (casque éteint…) : la page reste à jour
    setInterval(() => { if (view === 'bluetooth' && !btBusy && !bt?.scanning) btRefresh(); }, 8000);
  }

  // Réseau actuel : au démarrage puis toutes les 15 s (appareils liés à un réseau, voir networks.js)
  refreshNetwork();
  setInterval(() => { refreshNetwork(); tagDevicesOnNetwork(); jvSendScope(); }, 15000);
  setTimeout(jvSendScope, 5000);

  // Mises à jour : pastille sur « Réglages » quand une version est disponible
  window.frhios?.update?.onState?.((st) => {
    const was = updateAvailable;
    updateAvailable = st?.state === 'available';
    if (updateAvailable !== was) renderNav();
    if (updateAvailable && !was) toast('Mise à jour disponible (Réglages)');
  });
  // Signale à l'appareil que l'interface a bien démarré (sinon retour automatique à la version précédente)
  window.frhios?.app?.ready?.();
}

init();
