const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const HM = require('../client/engine/tilemap.js');

const root = path.join(__dirname, '..');
function loadTown() {
  const json = JSON.parse(fs.readFileSync(path.join(root, 'client/maps/reedhaven.json'), 'utf8'));
  const tsjOf = src => JSON.parse(fs.readFileSync(path.resolve(root, 'client/maps', src), 'utf8'));
  json.tilesets = json.tilesets.map(t => (t.source ? { ...tsjOf(t.source), firstgid: t.firstgid, source: t.source } : t));
  return new HM.TileMap(json);
}
const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };

test('weighted tables parse and format', () => {
  assert.deepEqual(HM.parseTable('gnarlboar:60, wispling : 40,bogwarden'), [
    { id: 'gnarlboar', weight: 60 }, { id: 'wispling', weight: 40 }, { id: 'bogwarden', weight: 1 }]);
  assert.deepEqual(HM.parseTable(''), []);
  assert.equal(HM.formatTable([{ id: 'a', weight: 2 }, { id: 'b', weight: 0.5 }]), 'a:2, b:0.5');
});

test('flip flags are ignored when finding a tile', () => {
  const m = new HM.TileMap(HM.emptyMap(4, 4));
  m.tilesets = [{ firstgid: 1, columns: 4, tilewidth: 32, tileheight: 32, _info: HM.tilesetInfo({ columns: 4 }) }];
  const r = m.resolve((5 | HM.FLIP_H) >>> 0);
  assert.equal(r.id, 4); assert.equal(r.flipH, true);
});

test('auto-terrain picks edges, corners and inner corners', () => {
  const tiles = { tl: 'tl', t: 't', tr: 'tr', l: 'l', c: 'c', r: 'r', bl: 'bl', b: 'b', br: 'br', itl: 'itl', itr: 'itr', ibl: 'ibl', ibr: 'ibr' };
  // an L shape: 3x3 block missing the top-left cell
  const cells = new Set(['1,0', '2,0', '0,1', '1,1', '2,1', '0,2', '1,2', '2,2'].map(String));
  const has = (x, y) => cells.has(`${x},${y}`);
  assert.equal(HM.terrainTileFor(has, 1, 0, tiles), 'tl');
  assert.equal(HM.terrainTileFor(has, 2, 2, tiles), 'br');
  assert.equal(HM.terrainTileFor(has, 1, 1, tiles), 'itl');
  assert.equal(HM.terrainTileFor(has, 2, 1, tiles), 'r');
});

test('test town: start tile is walkable and every door and NPC can be reached', () => {
  const m = loadTown();
  const s = m.spawn();
  assert.equal(m.isSolid(s.x, s.y), false);
  for (const o of m.objects('place')) {
    const r = m.objectTiles(o);
    assert.equal(m.isSolid(r.x, r.y), false, `${o.name} door tile is blocked`);
    assert.ok(m.findPath(s.x, s.y, r.x, r.y), `cannot walk to ${o.name}`);
  }
  for (const n of m.npcs()) {
    const ok = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => !m.isSolid(n.tx + dx, n.ty + dy) && m.findPath(s.x, s.y, n.tx + dx, n.ty + dy));
    assert.ok(ok, `cannot reach ${n.name}`);
  }
  // buildings block movement
  const hall = m.objects('place').find(o => o.name === 'Town Hall');
  const r = m.objectTiles(hall);
  assert.equal(m.isSolid(r.x, r.y - 1), true);
});

test('encounters: town is safe, meadow rolls monsters and rare NPCs', () => {
  const m = loadTown();
  const town = m.encounterAt(23, 20);
  assert.equal(town.chance, 0);
  assert.equal(m.rollStep(23, 20, () => 0.99), null);
  assert.deepEqual(m.rollStep(23, 20, () => 0), { kind: 'npc', npc: 'wandering_bard', zone: 'Reedhaven streets' });

  const meadow = m.encounterAt(40, 33);
  assert.equal(meadow.name, 'Fenbrook Meadow');
  assert.equal(meadow.chance, 15);
  // rare npc roll misses (0.5*100 >= 2), monster roll hits (0.1*100 < 15), pick first weight, level roll
  const ev = m.rollStep(40, 33, seq(0.5, 0.1, 0.0, 0.99));
  assert.deepEqual(ev, { kind: 'monster', monster: 'sludgepup', level: 3, zone: 'Fenbrook Meadow' });
  // weight 50/35/15: 0.9 of 100 -> mirebeetle
  assert.equal(m.rollStep(40, 33, seq(0.5, 0.1, 0.9, 0)).monster, 'mirebeetle');
  // miss
  assert.equal(m.rollStep(40, 33, seq(0.5, 0.5)), null);
  // outside any zone
  assert.equal(m.encounterAt(0, 0), null);
});

test('a Collision layer blocks tiles on its own', () => {
  const j = HM.emptyMap(5, 5);
  j.layers.find(l => l.name === 'Collision').data[2 * 5 + 2] = 1;
  const m = new HM.TileMap(j);
  assert.equal(m.isSolid(2, 2), true);
  assert.equal(m.isSolid(1, 2), false);
  assert.equal(m.isSolid(-1, 0), true);
  assert.deepEqual(m.findPath(1, 2, 3, 2).length, 4);
});
