# Energy

Logan, 2026-12-19: add energy as an extra layer, used by fights and job actions, and base it on stats.
Logan's stat split: Vitality = HP + energy cap, Dexterity = Defense + energy refill, Spirit = MP + magic defense.

## How it works
- One shared bar for hunting and jobs. It refills over time, online or offline.
- **Vitality** sets the size of the bar: 500 + 2 per Vitality (about 510 at the start, 800 at Vitality 150).
- **Dexterity** sets how fast it refills: 1 a minute, +1% per 3 Dexterity (1.5 a minute at Dexterity 150).
- Points past 150 (from promotions or gear) add nothing more to energy.
- Costs: a hunt or a wandering monster 5, one mining/fishing try 1, one brew/forge/refine 1, a breeding pair 10.
  An hour of hunting (about 80 fights) and an hour of job work cost about the same, ~400.
- Novices (below level 10) use no energy while they learn the game.
- Out of energy: hunts and job actions are blocked with a "full in N minutes" message. Wandering monsters
  leave you alone, so you can always walk home. Gathering ambushes stay free.
- Party fights: each member pays 5. A member without energy sits that fight out.
- Paid bed at the inn (or resting at the clan castle): "well rested" +100 energy, once every 6 hours.
  The free patch-up after losing a fight gives no bonus.
- Brewer potions: Vigor Draught (+100, Brewing 15) and Hearty Vigor Brew (+250, Brewing 45).
  At most 300 energy from potions in any 24 hours, so gold alone can't buy endless grinding.

## Pacing (tools/balance/energy.js)
| Vit & Dex | Bar | Action hours a day (refill only / with inn + potions) | Days to Lv100 if only fighting |
|---|---|---|---|
| 5 | 512 | 3.7 / 4.9 | 82 / 61 |
| 60 | 622 | 4.3 / 5.6 | 69 / 54 |
| 150 | 800 | 5.4 / 6.7 | 56 / 45 |

A player who plays 1 to 3 hours a day rarely runs dry; energy only slows the 10-hour-a-day grinder.
Jobs share the bar, so someone leveling a job and fighting splits the same daily energy.

## Open questions for Logan
- Daily action hours: is ~4 to 5 hours of non-stop action a day right, or tighter/looser?
- Should jobs share the bar with fights, or have their own?
- Clan perk for faster refill? Energy gear (Vitality/Dexterity lines on gear already help)?
