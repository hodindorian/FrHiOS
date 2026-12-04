// Client Home Assistant via l'API WebSocket officielle.
// Doc : https://developers.home-assistant.io/docs/api/websocket
//
// Il faut un « jeton d'accès longue durée » : Home Assistant > Profil > Sécurité.
// Même interface que backend-mock.js.

import { parseNetLabel, sameNetwork, netDescription, netLabelName } from './networks.js';

const DOMAINS = new Set(['light', 'switch', 'media_player', 'remote', 'scene', 'script']);

export class HABackend {
  constructor(url, token) {
    this.url = String(url || '').trim().replace(/\/+$/, '');
    this.token = String(token || '').trim();
    this.entities = new Map();   // entity_id -> entité normalisée
    this.rooms = new Map();      // entity_id -> nom de pièce
    this.devices = new Map();    // entity_id -> id de l'appareil (télé : lecteur + télécommande)
    this.deviceNames = new Map(); // id de l'appareil -> nom
    this.deviceMacs = new Map();  // id de l'appareil -> adresse MAC
    this.meta = new Map();       // entity_id -> { secondary, platform }
    this.deviceLabels = new Map(); // id de l'appareil -> ids de ses étiquettes HA
    this.netLabels = new Map();    // id d'étiquette -> réseau { id, ssid, gw } (voir networks.js)
    this.changeCbs = new Set();
    this.statusCbs = new Set();
    this.pending = new Map();
    this.nextId = 1;
    this.ws = null;
    this.closed = false;
    this.everConnected = false;
  }

  onChange(cb) { this.changeCbs.add(cb); }
  onStatus(cb) { this.statusCbs.add(cb); }
  #emit() { this.changeCbs.forEach((cb) => cb()); }
  #status(kind, text) { this.statusCbs.forEach((cb) => cb(kind, text)); }

  get wsUrl() { return this.url.replace(/^http/i, 'ws') + '/api/websocket'; }

  connect() {
    if (!/^https?:\/\//i.test(this.url)) {
      return Promise.reject(new Error("Adresse invalide (ex. http://192.168.1.20:8123)"));
    }
    if (!this.token) return Promise.reject(new Error('Jeton d\'accès manquant'));

    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };

      let ws;
      try { ws = new WebSocket(this.wsUrl); } catch (e) { return reject(e); }
      this.ws = ws;

      ws.onmessage = async (ev) => {
        const msg = JSON.parse(ev.data);
        switch (msg.type) {
          case 'auth_required':
            ws.send(JSON.stringify({ type: 'auth', access_token: this.token }));
            break;
          case 'auth_invalid':
            this.closed = true; // inutile de réessayer avec un mauvais jeton
            done(reject, new Error('Jeton refusé par Home Assistant'));
            break;
          case 'auth_ok':
            try {
              await this.#init();
              this.everConnected = true;
              this.#status('ok', 'Home Assistant · connecté');
              done(resolve);
            } catch (e) { done(reject, e); }
            break;
          case 'result': {
            const p = this.pending.get(msg.id);
            if (p) {
              this.pending.delete(msg.id);
              msg.success ? p.resolve(msg.result) : p.reject(new Error(msg.error?.message || 'Erreur HA'));
            }
            break;
          }
          case 'event':
            if (msg.event?.event_type === 'state_changed') this.#onStateChanged(msg.event.data);
            else if (/_registry_updated$/.test(msg.event?.event_type || '')) this.#scheduleRegistry();
            break;
        }
      };

      ws.onerror = () => done(reject, new Error(`Connexion impossible à ${this.url}`));

      ws.onclose = () => {
        this.pending.forEach((p) => p.reject(new Error('Connexion fermée')));
        this.pending.clear();
        done(reject, new Error(`Connexion impossible à ${this.url}`));
        if (!this.closed && this.everConnected) {
          this.#status('err', 'Reconnexion…');
          setTimeout(() => { if (!this.closed) this.connect().catch(() => {}); }, 3000);
        }
      };
    });
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch { /* déjà fermé */ }
  }

  #request(payload) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, ...payload }));
    });
  }

  async #init() {
    await this.#loadRegistry();
    const states = await this.#request({ type: 'get_states' });
    this.entities.clear();
    states.forEach((s) => this.#upsert(s));
    await this.#request({ type: 'subscribe_events', event_type: 'state_changed' });
    // Appareil ajouté ou déplacé de pièce : on relit les registres (sinon ni pièce ni appareil)
    for (const ev of ['entity_registry_updated', 'device_registry_updated', 'area_registry_updated', 'label_registry_updated']) {
      await this.#request({ type: 'subscribe_events', event_type: ev }).catch(() => {});
    }
    this.#emit();
  }

  #registryTimer = null;
  #scheduleRegistry() {
    clearTimeout(this.#registryTimer);
    this.#registryTimer = setTimeout(async () => {
      await this.#loadRegistry();
      for (const e of this.entities.values()) {
        e.room = this.rooms.get(e.id) || null;
        Object.assign(e, this.#deviceInfo(e.id));
      }
      this.#emit();
    }, 1000);
  }

  async #loadRegistry() {
    // Pièces (« zones » dans Home Assistant) : facultatif, on n'échoue pas si refusé
    try {
      const [areas, devices, registry, labels] = await Promise.all([
        this.#request({ type: 'config/area_registry/list' }),
        this.#request({ type: 'config/device_registry/list' }),
        this.#request({ type: 'config/entity_registry/list' }),
        this.#request({ type: 'config/label_registry/list' }).catch(() => []),
      ]);
      // Étiquettes « Réseau : … » : l'appareil n'est visible que sur ce réseau (voir networks.js)
      this.netLabels = new Map(labels.map(parseNetLabel).filter(Boolean).map((n) => [n.id, n]));
      this.deviceLabels = new Map(devices.map((d) => [d.id, d.labels || []]));
      const areaName = new Map(areas.map((a) => [a.area_id, a.name]));
      const deviceArea = new Map(devices.map((d) => [d.id, d.area_id]));
      this.deviceNames = new Map(devices.map((d) => [d.id, d.name_by_user || d.name || '']));
      this.deviceModels = new Map(devices.map((d) => [d.id, [d.manufacturer, d.model].filter(Boolean).join(' ')]));
      // Adresse MAC de l'appareil (« connections » : [["mac", "aa:bb:…"]]) : sert au Wake-on-LAN de la télé
      this.deviceMacs = new Map(devices.map((d) => [d.id, (d.connections || []).find((c) => c[0] === 'mac')?.[1] || '']));
      this.rooms.clear();
      this.devices.clear();
      this.meta.clear();
      for (const r of registry) {
        if (r.device_id) this.devices.set(r.entity_id, r.device_id);
        // Entités secondaires d'un appareil (réglages « LED », « Arrêt automatique », diagnostics…)
        this.meta.set(r.entity_id, { secondary: Boolean(r.entity_category || r.hidden_by || r.disabled_by), platform: r.platform || '' });
        const area = r.area_id || deviceArea.get(r.device_id);
        if (area && areaName.has(area)) this.rooms.set(r.entity_id, areaName.get(area));
      }
    } catch { /* pas de pièces : tout ira dans « Sans pièce » */ }
  }

  #upsert(s) {
    const domain = s.entity_id.split('.')[0];
    if (!DOMAINS.has(domain)) return;
    this.entities.set(s.entity_id, {
      id: s.entity_id,
      name: s.attributes?.friendly_name || s.entity_id,
      domain,
      state: s.state,
      room: this.rooms.get(s.entity_id) || null,
      ...this.#deviceInfo(s.entity_id),
      attributes: s.attributes || {},
    });
  }

  #deviceInfo(id) {
    const device = this.devices.get(id) || null;
    return {
      device,
      deviceName: (device && this.deviceNames.get(device)) || '',
      mac: (device && this.deviceMacs.get(device)) || '',
      secondary: this.meta.get(id)?.secondary || false,
      platform: this.meta.get(id)?.platform || '', // intégration HA (philips_js, tplink…)
      networks: device ? (this.deviceLabels.get(device) || []).map((l) => this.netLabels.get(l)).filter(Boolean) : [],
    };
  }

  /**
   * Marque ces appareils avec l'étiquette du réseau actuel `cur` ({ ssid, gw }), créée au besoin.
   * Complète aussi l'adresse de la box d'une étiquette connue par son seul nom de Wi-Fi.
   */
  async tagNetwork(deviceIds, cur) {
    if (!cur || (!cur.ssid && !cur.gw)) return;
    let net = [...this.netLabels.values()].find((n) => sameNetwork(n, cur));
    if (net && cur.gw && !net.gw) {
      await this.#request({ type: 'config/label_registry/update', label_id: net.id, description: netDescription({ ssid: net.ssid || cur.ssid, gw: cur.gw }) });
    }
    if (!deviceIds.length) return;
    if (!net) {
      const label = await this.#request({ type: 'config/label_registry/create', name: netLabelName(cur), icon: 'mdi:wifi', description: netDescription(cur) });
      net = parseNetLabel(label);
      if (!net) return;
      this.netLabels.set(net.id, net);
    }
    for (const id of deviceIds) {
      const labels = this.deviceLabels.get(id) || [];
      if (labels.includes(net.id)) continue;
      await this.#request({ type: 'config/device_registry/update', device_id: id, labels: [...labels, net.id] });
      this.deviceLabels.set(id, [...labels, net.id]);
    }
    this.#scheduleRegistry();
  }

  /* ---- Page « Réseaux » ---- */

  /** Réseaux connus (étiquettes « Réseau : … ») */
  networks() {
    return [...this.netLabels.values()].sort((a, b) => (a.ssid || a.name).localeCompare(b.ssid || b.name, 'fr'));
  }

  /** Appareils pilotables (au moins une entité affichable) avec leurs réseaux */
  deviceList() {
    const byDevice = new Map();
    for (const e of this.entities.values()) {
      if (!e.device || e.secondary || !['light', 'switch', 'media_player'].includes(e.domain)) continue;
      if (!byDevice.has(e.device)) {
        byDevice.set(e.device, {
          id: e.device, name: e.deviceName || e.name, room: e.room, platform: e.platform, model: this.deviceModels?.get(e.device) || '',
          networks: (this.deviceLabels.get(e.device) || []).filter((l) => this.netLabels.has(l)),
        });
      }
    }
    return [...byDevice.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }

  /** Lie l'appareil à ces réseaux (liste vide : visible partout) ; ses autres étiquettes sont gardées */
  async setDeviceNetworks(deviceId, netIds) {
    const others = (this.deviceLabels.get(deviceId) || []).filter((l) => !this.netLabels.has(l));
    const labels = [...others, ...netIds.filter((id) => this.netLabels.has(id))];
    await this.#request({ type: 'config/device_registry/update', device_id: deviceId, labels });
    this.deviceLabels.set(deviceId, labels);
    this.#scheduleRegistry();
  }

  /** Ajoute le réseau actuel à la liste (sans appareil) */
  async addNetwork(cur) {
    if (!cur || (!cur.ssid && !cur.gw)) throw new Error('Pas de réseau');
    if ([...this.netLabels.values()].some((n) => sameNetwork(n, cur))) return;
    const label = await this.#request({ type: 'config/label_registry/create', name: netLabelName(cur), icon: 'mdi:wifi', description: netDescription(cur) });
    const net = parseNetLabel(label);
    if (net) this.netLabels.set(net.id, net);
    this.#scheduleRegistry();
  }

  /** Oublie un réseau : ses appareils deviennent visibles partout */
  async deleteNetwork(netId) {
    if (!this.netLabels.has(netId)) return;
    await this.#request({ type: 'config/label_registry/delete', label_id: netId });
    this.netLabels.delete(netId);
    for (const [dev, labels] of this.deviceLabels) this.deviceLabels.set(dev, labels.filter((l) => l !== netId));
    this.#scheduleRegistry();
  }

  #onStateChanged({ entity_id, new_state }) {
    if (new_state) this.#upsert(new_state);
    else this.entities.delete(entity_id);
    this.#emit();
  }

  getEntities() { return [...this.entities.values()]; }

  async call(domain, service, entityId, data = {}) {
    await this.#request({
      type: 'call_service',
      domain,
      service,
      service_data: data,
      target: { entity_id: entityId },
    });
  }
}
