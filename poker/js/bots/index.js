// Public API of the bot AI (docs/ARCHITECTURE.md, BOTS).
//
//   import { createBot, adviseHero, PROFILES } from './js/bots/index.js';
//   const bot = createBot('tag', rng.fork('seat-3'), { difficulty: 'normal' });
//   const view = table.getBotView(seat); view.tournament = td.botInfo();
//   await sleep(bot.thinkTimeMs(view) / speed);
//   table.applyAction(seat, bot.decide(view));
//   const hint = adviseHero(table.getBotView(heroSeat));   // { action, reason, equity?, potOdds?, mRatio?, bb?, chart? }

export { createBot, sanitize, isLegalAction, thinkTime } from './bot.js';
export { adviseHero } from './advice.js';
export { PROFILES, PROFILE_IDS, DIFFICULTY, resolveProfile } from './profiles.js';
export { OpponentModel } from './opponents.js';
