// Loads the hand-built maps from client/maps/ (Tiled JSON) on the server, so the
// server decides where players can walk and rolls encounters. Same engine code
// as the browser: client/engine/tilemap.js.
const fs = require('fs');
const path = require('path');
const HM = require('../../client/engine/tilemap.js');

const MAP_DIR = path.join(__dirname, '..', '..', 'client', 'maps');
const DEFAULT_MAP = 'reedhaven';

// Until the game data switches to the new races, show old races with the closest new look.
const RACE_SPRITES = new Set(['human', 'elf', 'dwarf', 'orc', 'dragonoid', 'fae', 'revenant', 'automaton']);
const OLD_RACE_LOOK = { vael: 'human', thornkin: 'elf', cindrel: 'dragonoid', grimhide: 'orc' };
function spriteFor(race) { return RACE_SPRITES.has(race) ? race : OLD_RACE_LOOK[race] || 'human'; }

function readMap(file) {
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  json.tilesets = (json.tilesets || []).map(t => {
    if (!t.source) return t;
    const ts = JSON.parse(fs.readFileSync(path.resolve(path.dirname(file), t.source), 'utf8'));
    return { ...ts, firstgid: t.firstgid, source: t.source };
  });
  return new HM.TileMap(json);
}

class Maps {
  constructor(dir = MAP_DIR) { this.dir = dir; this.cache = new Map(); }
  get(id) {
    if (!/^[a-z0-9_-]{1,40}$/.test(String(id))) return null;
    if (!this.cache.has(id)) {
      const file = path.join(this.dir, `${id}.json`);
      if (!fs.existsSync(file)) return null;
      this.cache.set(id, readMap(file));
    }
    return this.cache.get(id);
  }
  // Every map id there is (for staff teleports).
  list() {
    try { return fs.readdirSync(this.dir).filter(f => f.endsWith('.json') && !/tiles|catalog/.test(f)).map(f => f.slice(0, -5)).filter(id => this.get(id)); } catch { return []; }
  }
}

module.exports = { Maps, DEFAULT_MAP, spriteFor, readMap };
