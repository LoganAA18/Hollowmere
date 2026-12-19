'use strict';
// Job fee discounts (clan Workshop wing: 10% off job station and trainer fees).
// Kept beside the character, never saved with it: the World sets it from the player's
// clan bonuses before job actions, so it always follows the clan's current state.
const CUT = new WeakMap();

function setFeeCut(ch, cut) {
  if (cut > 0) CUT.set(ch, Math.min(1, cut));
  else CUT.delete(ch);
}

// A fee after the player's discount. A fee that costs something never drops to 0.
function cutFee(ch, fee) {
  const c = (ch && CUT.get(ch)) || 0;
  return c && fee > 0 ? Math.max(1, Math.round(fee * (1 - c))) : fee;
}

module.exports = { setFeeCut, cutFee };
