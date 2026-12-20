# Gemini art pipeline

Sends Hollowmere art prompts straight to Google Gemini's image model, saves what
comes back, and cuts it into clean game-size sprites. No more copying prompts
back and forth by hand.

## One-time setup (Logan)
1. Make a key at https://aistudio.google.com/apikey and turn on billing for it
   (image models are not in Gemini's free API tier).
2. Store it as an environment variable named `GEMINI_API_KEY`:
   - Claude cloud sessions: Project settings > Cloud environment > gear > environment variables.
   - Your own PC (Windows): `setx GEMINI_API_KEY "<key>"` in a terminal, then open a new terminal.
   Never commit the key or paste it into chat.

## Use
```
pip install pillow numpy
python tools/gemini-art/gemini_art.py list
python tools/gemini-art/gemini_art.py gen fen-monsters --tries 2
python tools/gemini-art/gemini_art.py cut old-mudjaw my_gemini_sheet.png   # sheet made by hand in the Gemini app
```
Options: `--model` (default `gemini-nano-banana-3`, about 5 cents per 2K image;
also `gemini-3.1-flash-image`, `gemini-3-pro-image`), `--size 1K|2K|4K`,
`--magenta` (ask for a magenta sheet instead of real transparency),
`--extra "more words"` (tweak the prompt for one run), `--out <folder>`
(or env `HOLLOWMERE_ART_OUT`; default `tools/gemini-art/art-out/`, git-ignored).

Each take lands in `<out>/<job>/<time>-takeN/`: `raw.png` (Gemini's image),
`request.json` (exact prompt), one PNG per sprite at game size, and
`preview_x4.png` to review.

## What the cleanup does
1. Removes the background: real transparency from Nano Banana 3, or the magenta
   key colour, or (for older white sheets) only background reachable from the
   edge, so eye whites and armour shine survive.
2. Cuts the sheet into objects by empty rows/columns, drops name labels and
   specks, and matches the biggest objects to the job's item list in reading order.
3. Scales each one to its game height (`height` in jobs.json) on a true
   1 art px = 1 game px grid, hard alpha edge (no semi-transparent pixels).
4. Cuts colours to 32, merges orphan single pixels into their neighbours,
   draws the house 1px outline `#1e1416` and removes pure black
   (same rules as `hollowmere-art/style-audit/tools/fix.py` and the pixel style guide).

## Adding jobs
Add an entry to `jobs.json`: `prompt` (the group prompt from the art master
list, with the brackets filled in), `aspect` (`1:1`, `3:2`, `16:9`...), and
`items` in left-to-right order with `id`, `name`, `height` in game pixels
(monsters 90-110, bosses 160-200, characters ~128, icons 32).
The shared style block at the top is added to every prompt.
