'use strict';
// Exécuté dans YouTube / Deezer, dans un monde JavaScript isolé : la page ne voit ni ce script,
// ni ipcRenderer. Il n'expose rien. Rôles : signaler quand un champ de texte prend ou perd
// le focus, pour que l'interface affiche son clavier à l'écran ; et, dans Deezer, rendre le lecteur
// utilisable au doigt (voir setupDeezerTouch en bas).
const { ipcRenderer } = require('electron');

const TEXT_TYPES = new Set(['text', 'search', 'url', 'password', 'email', 'tel', '']);
let lastPointer = 'mouse';

function isEditable(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return !el.readOnly && !el.disabled;
  if (el.tagName === 'INPUT') {
    return TEXT_TYPES.has((el.type || 'text').toLowerCase()) && !el.readOnly && !el.disabled;
  }
  return false;
}

// Élément réellement actif, même dans un shadow DOM (YouTube en utilise beaucoup)
function deepActive() {
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  return a;
}

const notify = (editable) => ipcRenderer.send('osk:page-focus', { editable, touch: lastPointer === 'touch' });

window.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType; }, true);

window.addEventListener('focusin', (e) => {
  const target = (e.composedPath && e.composedPath()[0]) || e.target;
  if (isEditable(target)) notify(true);
}, true);

window.addEventListener('focusout', () => {
  setTimeout(() => {
    // Si la fenêtre elle-même perd le focus (on a tapé sur le clavier de l'interface), le champ
    // reste actif : ne pas fermer le clavier. On ne ferme que si le focus est passé à autre chose.
    if (document.hasFocus() && !isEditable(deepActive())) notify(false);
  }, 0);
}, true);

// Demandé par le bouton ✕ du clavier : quitter le champ
ipcRenderer.on('osk:blur', () => {
  const a = deepActive();
  if (a && typeof a.blur === 'function') a.blur();
});

/* ------------------------- Deezer au doigt -------------------------
 * Le lecteur de Deezer est pensé pour la souris :
 *  - le menu du volume s'ouvre au survol (mouseenter), un tap = clic = couper le son ;
 *  - les barres (progression, volume) n'appliquent la valeur qu'au relâchement de la souris
 *    (onMouseUp), ce qu'un doigt ne produit pas, et ne font que 12 px de haut.
 * Au doigt on simule donc la souris sur ces éléments, en n'envoyant que des événements DOM :
 * rien n'est exposé à la page. */
if (/(^|\.)deezer\.com$/.test(location.hostname)) setupDeezerTouch();

function setupDeezerTouch() {
  const SLIDERS = 'input.slider-track-input[type=range]';
  const VOL_BTN = '[data-testid^="volume_button"]';
  const VOL_MENU = '[data-testid="volume_menu"]';
  const SLOP = 22; // marge (px) autour des barres pour les attraper au doigt
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;

  const mouse = (el, type, t, extra = {}) => el.dispatchEvent(new MouseEvent(type, {
    bubbles: true, cancelable: true, composed: true, view: window,
    clientX: t.clientX, clientY: t.clientY, button: 0, buttons: type === 'mouseup' ? 0 : 1, ...extra,
  }));
  const visible = (el) => (el.checkVisibility
    ? el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    : el.getClientRects().length > 0);
  const closest = (node, sel) => (node && node.nodeType === 1 ? node.closest(sel) : null);

  function sliderAt(x, y) {
    let best = null;
    let bestDist = Infinity;
    for (const el of document.querySelectorAll(SLIDERS)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || !visible(el)) continue;
      const vertical = r.height > r.width;
      const inside = vertical
        ? y >= r.top - 4 && y <= r.bottom + 4 && x >= r.left - SLOP && x <= r.right + SLOP
        : x >= r.left - 4 && x <= r.right + 4 && y >= r.top - SLOP && y <= r.bottom + SLOP;
      if (!inside) continue;
      const d = vertical ? Math.abs(x - (r.left + r.width / 2)) : Math.abs(y - (r.top + r.height / 2));
      if (d < bestDist) { best = el; bestDist = d; }
    }
    return best;
  }

  function setFromPoint(el, t) {
    const r = el.getBoundingClientRect();
    const min = Number(el.min) || 0;
    const max = el.max === '' ? 100 : Number(el.max);
    const step = Number(el.step) || 1;
    const vertical = r.height > r.width;
    const ratio = vertical
      ? (r.bottom - Math.min(Math.max(t.clientY, r.top), r.bottom)) / r.height
      : (Math.min(Math.max(t.clientX, r.left), r.right) - r.left) / r.width;
    const v = Math.min(max, Math.max(min, min + Math.round((ratio * (max - min)) / step) * step));
    if (String(v) === el.value) return;
    valueSetter.call(el, String(v)); // contourne le suivi de valeur de React : il voit un vrai changement
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  let drag = null;   // { el, id }
  let volBtn = null; // bouton volume dont on a ouvert le menu par un survol simulé
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const touchOf = (e) => [...e.changedTouches].find((t) => t.identifier === drag?.id);

  function closeVolumeMenu() {
    if (volBtn) mouse(volBtn, 'mouseout', { clientX: 0, clientY: 0 }, { relatedTarget: null, buttons: 0 });
    volBtn = null;
  }

  window.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { drag = null; return; }
    const t = e.touches[0];

    // 1) Une barre (progression ou volume) : glisser = souris enfoncée qui se déplace
    const slider = sliderAt(t.clientX, t.clientY);
    if (slider) {
      stop(e);
      drag = { el: slider, id: t.identifier };
      mouse(slider, 'mouseover', t, { buttons: 0 });
      mouse(slider, 'mousedown', t);
      setFromPoint(slider, t);
      return;
    }

    // 2) Bouton volume : 1er tap = ouvrir le menu (survol) ; menu ouvert = couper/remettre le son
    const btn = closest(e.target, VOL_BTN);
    if (btn) {
      if (btn.getAttribute('aria-expanded') !== 'true') {
        stop(e);
        volBtn = btn;
        mouse(btn, 'mouseover', t, { relatedTarget: null, buttons: 0 });
      }
      return;
    }

    // 3) Tap ailleurs : refermer le menu du volume
    if (volBtn && !closest(e.target, VOL_MENU)) closeVolumeMenu();
  }, { capture: true, passive: false });

  window.addEventListener('touchmove', (e) => {
    const t = drag && touchOf(e);
    if (!t) return;
    stop(e);
    mouse(drag.el, 'mousemove', t);
    setFromPoint(drag.el, t);
  }, { capture: true, passive: false });

  const end = (e) => {
    const t = drag && touchOf(e);
    if (!t) return;
    stop(e);
    if (e.type === 'touchend') setFromPoint(drag.el, t);
    mouse(drag.el, 'mouseup', t); // c'est ici que Deezer applique la position / le volume
    drag = null;
  };
  window.addEventListener('touchend', end, { capture: true, passive: false });
  window.addEventListener('touchcancel', end, { capture: true, passive: false });
}
