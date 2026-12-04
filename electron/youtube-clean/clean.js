'use strict';
// Pubs vidéo de YouTube qui passeraient malgré uBlock Origin Lite : on les coupe et on les saute.
// Pendant une pub, le lecteur porte la classe « ad-showing » : son, puis fin de la pub (la vidéo de pub
// est amenée à sa fin), et clic sur « Ignorer » dès qu'il apparaît. Le son est rendu ensuite.
(() => {
  const SKIP = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button';
  let mutedByUs = null; // élément <video> qu'on a rendu muet

  function check() {
    const player = document.querySelector('.html5-video-player');
    if (!player) return;
    const video = player.querySelector('video');
    if (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) {
      if (video) {
        if (!video.muted) { video.muted = true; mutedByUs = video; }
        if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.1) {
          video.currentTime = video.duration - 0.05;
        }
        video.playbackRate = 16;
      }
      document.querySelectorAll(SKIP).forEach((b) => b.click());
    } else if (mutedByUs) {
      if (mutedByUs.isConnected) { mutedByUs.muted = false; mutedByUs.playbackRate = 1; }
      mutedByUs = null;
    }
  }

  let queued = false;
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; check(); }); } };
  new MutationObserver(schedule).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  setInterval(check, 500);
})();
