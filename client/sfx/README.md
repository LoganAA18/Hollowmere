# Sound effects

Made with ElevenLabs sound effects (model eleven_text_to_sound_v3) on 2026-12-20, then trimmed,
made mono and peak-normalized with ffmpeg. `client/engine/sfx.js` loads them and sets how loud
each plays (FILES); if a file is missing it plays a small synthesized stand-in instead.

| File | Used for | Prompt |
|---|---|---|
| hit.mp3 | your hits | Sword hit on a creature, short sharp blade slash with a dull fleshy thud |
| crit.mp3 | critical hits | Heavy weapon impact with a bright metallic ring and a short punchy boom |
| hurt.mp3 | you take damage | A blunt body blow, thump and cloth rustle |
| miss.mp3 | misses and dodges | Quick sword whoosh through empty air |
| heal.mp3 | healing | Soft rising shimmer of chimes and a warm magical sparkle |
| skill.mp3 | using a skill | Quick magical energy whoosh with a bright crackle |
| victory.mp3 | winning or taming | Short triumphant fanfare on brass and plucked lute |
| defeat.mp3 | losing | Slow sad descending notes on a low cello and soft bell |
| levelup.mp3 | level up | Sparkling rising arpeggio of bells |
| coin.mp3 | gold gained outside fights | Gold coins clinking into a leather pouch |
| bite.mp3 | fishing bite | Water plop and splash with a tug of the line |
| clink.mp3 | mining hit | Pickaxe striking rock, stone clink and pebbles |

The ElevenLabs flow with all takes is "Hollowmere sound effects" in Logan's ElevenLabs account.
