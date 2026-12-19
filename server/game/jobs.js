'use strict';
const { cutFee } = require('./fees');
// Jobs (design doc "Hollowmere jobs and crafting design", decided with Logan 2026-12-19).
// Every character picks exactly ONE job, for good. Each job levels 1 to 100 on its own,
// separate from the character level. Mining and Breeder are exclusive: only characters
// with that job can mine or breed. Step J1 is the job core: picking a job, job levels,
// XP, titles and race bonuses. Gathering, brewing, smithing and breeding actions come in
// later steps and call gainJobXp().

// You can pick your job from this character level.
const JOB_LEVEL = 5;
const MAX_JOB_LEVEL = 100;

const JOBS = {
  mining:   { name: 'Mining',   noun: 'Miner',   type: 'gathering', exclusive: true,
    blurb: 'Work ore veins and gem seams. Only Miners can mine, so every smith needs you.',
    makes: 'Ore for every tier, gems for gear upgrades, rare relics.' },
  fishing:  { name: 'Fishing',  noun: 'Fisher',  type: 'gathering', exclusive: false,
    blurb: 'Fish the fen pools, the coast, the docks, the oasis and the frozen lakes.',
    makes: 'Fish for brewing and companion feed, shells, sunken trinkets.' },
  // xpMult (Logan 12-19: crafting should be a marathon too): crafting XP per action is scaled
  // so a Smith or Brewer who keeps crafting reaches level 100 in about 300 hours (it was about
  // 37 and 27 hours). Getting materials makes it longer in practice.
  smithing: { name: 'Smithing', noun: 'Smith',   type: 'crafting', exclusive: false, xpMult: 0.12,
    blurb: 'Forge every kind of gear, set gems, and one day try a Masterwork.',
    makes: 'Weapons, armor and charms of every kind, tools, gem upgrades.' },
  brewing:  { name: 'Brewing',  noun: 'Brewer',  type: 'crafting', exclusive: false, xpMult: 0.09,
    blurb: 'Brew at the cauldron: potions, elixirs and treats for companions.',
    makes: 'Tonics, draughts, buff elixirs, lures, beast treats, companion feasts.' },
  breeder:  { name: 'Breeder',  noun: 'Breeder', type: 'companion', exclusive: true,
    blurb: 'Only Breeders can breed companions and hatch eggs. Others hire you.',
    makes: 'Companion eggs and hatched babies.' },
};

// Titles by job level, like class promotions.
const JOB_TITLES = [[1, 'Novice'], [25, 'Apprentice'], [50, 'Journeyman'], [75, 'Expert'], [100, 'Grandmaster']];

// +10% job XP for one job per race (Logan kept these small on purpose).
const RACE_JOB_BONUS = {
  dwarf: 'smithing', automaton: 'smithing',
  orc: 'mining', dragonoid: 'mining',
  human: 'fishing',
  fae: 'brewing', revenant: 'brewing',
  elf: 'breeder',
};
const RACE_BONUS = 0.10;

// XP needed to go from job level L to L + 1 (draft curve, tunable).
const jobXpForLevel = level => Math.round(50 * Math.pow(level, 1.5));

const rankFor = level => JOB_TITLES.filter(([lv]) => level >= lv).pop()[1];
const jobTitle = job => (job && JOBS[job.id] ? `${rankFor(job.level)} ${JOBS[job.id].noun}` : null);
const hasJob = (ch, id) => !!(ch.job && ch.job.id === id);
const xpBonus = ch => (ch.job && RACE_JOB_BONUS[ch.race] === ch.job.id ? RACE_BONUS : 0);
// Everything a job XP gain is multiplied by: the race bonus and the job's own pace.
const xpFactor = ch => (1 + xpBonus(ch)) * ((ch.job && JOBS[ch.job.id] && JOBS[ch.job.id].xpMult) || 1);

class JobError extends Error {}

// Picks the character's one job. It can never be changed.
function chooseJob(ch, id) {
  if (ch.job) throw new JobError(`You are already a ${JOBS[ch.job.id].noun}. A job is for good; make a new character to try another.`);
  if (ch.level < JOB_LEVEL) throw new JobError(`Jobs open up at level ${JOB_LEVEL}.`);
  if (!JOBS[id]) throw new JobError('Unknown job.');
  ch.job = { id, level: 1, xp: 0, trained: 0 };
  return ch.job;
}

// Job trainers (step J6): every 10 job levels you pay your job's trainer in town to keep
// going. Without training, job XP fills the bar at levels 10, 20 ... 90 and stops there.
// Fee to open levels past 10k: 100 x (k + 1)^2 gold (400 at Lv 10 ... 10,000 at Lv 90). Draft.
const TRAIN_EVERY = 10;
// A job saved before trainers (no `trained`) counts the levels it already reached as trained.
const trainedOf = job => (Number.isInteger(job.trained) ? job.trained : Math.max(0, Math.floor(job.level / TRAIN_EVERY) - (job.level % TRAIN_EVERY === 0 ? 1 : 0)));
const trainCap = job => Math.min(MAX_JOB_LEVEL, TRAIN_EVERY * (trainedOf(job) + 1));
// Economy pass (J9): about 0.3 to 1.7 hours of fighting income at the level you'd pay it
// (2,000 gold past job level 10 ... 50,000 past 90). Was 100 * (k+1)^2 in the first draft.
const trainFee = job => 500 * (trainedOf(job) + 2) ** 2;
const needsTraining = job => !!job && job.level >= trainCap(job) && job.level < MAX_JOB_LEVEL;
function train(ch) {
  const job = ch.job;
  if (!job) throw new JobError('Pick a job first.');
  if (!needsTraining(job)) throw new JobError(`Your trainer has nothing new for you until ${JOBS[job.id].name} level ${trainCap(job)}.`);
  const fee = cutFee(ch, trainFee(job)); // clan Workshop discount
  if (ch.gold < fee) throw new JobError(`Training costs ${fee} gold.`);
  ch.gold -= fee;
  job.trained = trainedOf(job) + 1;
  return { fee, log: gainJobXp(ch, 0, true) };
}

// Adds job XP (race bonus included) and handles job level-ups. Returns messages.
function gainJobXp(ch, base, settle = false) {
  const log = [];
  if (!ch.job || !(base > 0 || settle)) return log;
  const job = ch.job;
  if (job.level >= MAX_JOB_LEVEL) return log;
  const amount = Math.round((base || 0) * xpFactor(ch));
  job.xp += amount;
  while (job.level < MAX_JOB_LEVEL && job.xp >= jobXpForLevel(job.level)) {
    if (job.level >= trainCap(job)) { job.xp = jobXpForLevel(job.level); break; } // full bar: train to go on
    job.xp -= jobXpForLevel(job.level);
    const before = rankFor(job.level);
    job.level += 1;
    log.push(`${JOBS[job.id].name} reached level ${job.level}!`);
    if (rankFor(job.level) !== before) log.push(`You are now ${/^[AEIOU]/.test(jobTitle(job)) ? 'an' : 'a'} ${jobTitle(job)}.`);
  }
  if (job.level >= MAX_JOB_LEVEL) job.xp = 0;
  return log;
}

// Cleans up a saved job (older saves have none).
function fixJob(ch) {
  const j = ch.job;
  if (!j || !JOBS[j.id]) { ch.job = null; return; }
  j.level = Math.min(MAX_JOB_LEVEL, Math.max(1, Math.floor(j.level) || 1));
  j.xp = Math.max(0, Math.floor(j.xp) || 0);
  // saves from before trainers: count the levels already reached as trained
  if (!Number.isInteger(j.trained)) j.trained = trainedOf(j);
}

// What the player's own client sees.
function jobView(ch) {
  const j = ch.job;
  return {
    job: j ? {
      id: j.id, name: JOBS[j.id].name, noun: JOBS[j.id].noun, type: JOBS[j.id].type,
      level: j.level, xp: j.xp, xpNext: j.level >= MAX_JOB_LEVEL ? 0 : jobXpForLevel(j.level),
      title: jobTitle(j), raceBonus: xpBonus(ch) > 0,
      nextTitle: (JOB_TITLES.find(([lv]) => lv > j.level) || null),
      needsTraining: needsTraining(j), trainFee: needsTraining(j) ? cutFee(ch, trainFee(j)) : null, trainCap: trainCap(j),
    } : null,
    canChooseJob: !j && ch.level >= JOB_LEVEL,
  };
}

// Static data for the client.
function content() {
  return {
    level: JOB_LEVEL, max: MAX_JOB_LEVEL, titles: JOB_TITLES, raceBonus: RACE_JOB_BONUS, raceBonusPct: Math.round(RACE_BONUS * 100),
    list: Object.entries(JOBS).map(([id, j]) => ({ id, ...j })),
  };
}

module.exports = { train, trainCap, trainFee, needsTraining, TRAIN_EVERY, JOBS, JOB_LEVEL, MAX_JOB_LEVEL, JOB_TITLES, RACE_JOB_BONUS, RACE_BONUS, JobError,
  jobXpForLevel, jobTitle, hasJob, xpBonus, xpFactor, chooseJob, gainJobXp, fixJob, jobView, content };
