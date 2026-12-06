// Map preview: walk around a map made in the editor, offline. Monster and
// rare-visitor rolls happen here in the browser just to show how a map feels;
// in the real game the server rolls them.
(async () => {
  'use strict';
  const qs = new URLSearchParams(location.search);
  const $ = id => document.getElementById(id);

  let map;
  try {
    if (qs.get('local')) {
      const json = JSON.parse(localStorage.getItem('hm.editor.playtest') || 'null');
      if (!json) throw new Error('Nothing to play-test yet. Open the editor and press Play.');
      map = await HMMap.prepare(json, new URL('../editor/', location.href).href);
      $('editLink').textContent = 'Back to editor';
    } else {
      map = await HMMap.load(qs.get('map') || '../maps/reedhaven.json');
    }
  } catch (e) {
    document.body.textContent = 'Could not load the map: ' + e.message;
    return;
  }
  const mapName = HMMap.props(map.json).name || 'Map preview';
  const nice = id => id.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  function log(text, cls) {
    const d = document.createElement('div'); d.textContent = text; if (cls) d.className = cls;
    $('log').prepend(d); setTimeout(() => d.remove(), 4000);
    while ($('log').children.length > 4) $('log').lastChild.remove();
  }
  function talk(name, text) {
    $('dlgName').textContent = name; $('dlgText').textContent = text || '…';
    $('dialog').hidden = false; mv.paused = true;
  }
  $('dlgClose').onclick = () => { $('dialog').hidden = true; mv.paused = false; };

  const mv = new HMMapView($('view'), {
    spriteBase: '../sprites/map/',
    onTalk: n => talk(n.name, n.dialog),
    onAction: () => { if (!$('dialog').hidden) $('dlgClose').click(); else if (!$('prompt').hidden) $('promptBtn').click(); },
    onArrive(x, y) {
      const place = map.placeAt(x, y);
      if (place) {
        $('promptText').textContent = place.text || place.name;
        $('promptBtn').onclick = () => log(`(${place.name} would open here: "${place.action || 'none'}")`);
        $('prompt').hidden = false;
      } else $('prompt').hidden = true;
      const ev = map.rollStep(x, y);
      if (ev && ev.kind === 'monster') { log(`A wild ${nice(ev.monster)} (Lv ${ev.level}) appears in ${ev.zone}!`, 'fight'); mv.hero.path = []; }
      if (ev && ev.kind === 'npc') log(`A rare visitor appears: ${nice(ev.npc)}!`);
      const z = map.encounterAt(x, y);
      $('where').textContent = z && z.chance ? `${mapName} · ${z.name} · ${z.chance}% per step` : z ? `${mapName} · ${z.name}` : mapName;
    },
  });
  mv.setMap(map);
  const s = map.spawn();
  mv.setHero({ x: s.x, y: s.y, sprite: qs.get('race') || 'human' });
  if (qs.get('overview')) mv.setOverview(true);
  $('mapBtn').onclick = () => { mv.setOverview(!mv.overview); $('mapBtn').textContent = mv.overview ? 'Close map' : 'Map'; };
  for (const b of document.querySelectorAll('#pad button')) {
    const d = b.dataset.d;
    b.addEventListener('pointerdown', e => { e.preventDefault(); mv.press(d); b.setPointerCapture(e.pointerId); });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => mv.release(d));
  }
  mv.opts.onArrive(s.x, s.y);
  mv.start();
  window.__hm = { map, mv, get hero() { return mv.hero; } };
})();
