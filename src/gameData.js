'use strict';

/**
 * পলাশী (Polashi) — static game data.
 *
 * This encodes the tables from the rules doc directly. If you ever want to
 * rebalance the game (different roster per player count, different mission
 * sizes, etc.) this is the only file you should need to touch.
 */

const MIN_PLAYERS = 5;
const MAX_PLAYERS = 10;

// ---------------------------------------------------------------------------
// Characters
// ---------------------------------------------------------------------------
// `side` is 'nabab' (green) or 'eic' (red).
// `image` is relative to /public/assets/.
const CHARACTERS = {
  siraj: {
    name: 'নবাব সিরাজ-উদ-দৌলা',
    side: 'nabab',
    image: 'assets/characters/siraj.png',
  },
  debusi: {
    name: 'ডেবুসি',
    side: 'nabab',
    image: 'assets/characters/debusi.png',
  },
  mohanlal: {
    name: 'মোহন লাল',
    side: 'nabab',
    image: 'assets/characters/mohanlal.png',
  },
  sentfre: {
    name: 'সেন্ট ফ্রে',
    side: 'nabab',
    image: 'assets/characters/sentfre.png',
  },
  lutfunnesa: {
    name: 'লুৎফুন্নেসা বেগম',
    side: 'nabab',
    image: 'assets/characters/lutfunnesa.png',
  },
  mirmodon: {
    name: 'মীর মদন',
    side: 'nabab',
    image: 'assets/characters/mirmodon.png',
  },
  raidurlabh: {
    name: 'রায় দুর্লভ',
    side: 'eic',
    image: 'assets/characters/raidurlabh.png',
  },
  omichand: {
    name: 'উমিচাঁদ',
    side: 'eic',
    image: 'assets/characters/omichand.png',
  },
  mirjafar: {
    name: 'মীর জাফর',
    side: 'eic',
    image: 'assets/characters/mirjafar.png',
  },
  ghasetibegum: {
    name: 'ঘষেটি বেগম',
    side: 'eic',
    image: 'assets/characters/ghasetibegum.png',
  },
};

// Which characters are in play, by player count. Order doesn't matter here,
// it's just the roster; assignment to players is randomized separately.
const NABAB_ROSTER_BY_COUNT = {
  5: ['siraj', 'debusi', 'mirmodon'],
  6: ['siraj', 'debusi', 'mohanlal', 'mirmodon'],
  7: ['siraj', 'debusi', 'mohanlal', 'mirmodon'],
  8: ['siraj', 'debusi', 'sentfre', 'mohanlal', 'mirmodon'],
  9: ['siraj', 'debusi', 'sentfre', 'mohanlal', 'lutfunnesa', 'mirmodon'],
  10: ['siraj', 'debusi', 'sentfre', 'mohanlal', 'lutfunnesa', 'mirmodon'],
};

const EIC_ROSTER_BY_COUNT = {
  5: ['raidurlabh', 'mirjafar'],
  6: ['raidurlabh', 'mirjafar'],
  7: ['raidurlabh', 'omichand', 'mirjafar'],
  8: ['raidurlabh', 'omichand', 'mirjafar'],
  9: ['raidurlabh', 'omichand', 'mirjafar'],
  10: ['raidurlabh', 'omichand', 'ghasetibegum', 'mirjafar'],
};

// Mission (battle) team size per chapter (index 0 = chapter 1) by player count.
const TEAM_SIZE_TABLE = {
  5: [2, 3, 2, 3, 3],
  6: [2, 3, 4, 3, 4],
  7: [2, 3, 3, 4, 4],
  8: [3, 4, 4, 5, 5],
  9: [3, 4, 4, 5, 5],
  10: [3, 4, 4, 5, 5],
};

// Chapters marked '*' in the rules doc: EIC needs >= 2 red banners to win
// that chapter (otherwise 1 red banner is enough). Only chapter 4, only for
// 7+ players.
const SPECIAL_CHAPTERS_BY_COUNT = {
  5: [],
  6: [],
  7: [4],
  8: [4],
  9: [4],
  10: [4],
};

const TOTAL_CHAPTERS = 5;
const CHAPTERS_TO_WIN = 3;
const MAX_CONSECUTIVE_REJECTIONS = 3;

// How long the table pauses on a reveal before automatically moving on.
// Tune these freely — nothing else depends on the exact numbers.
const VOTE_REVEAL_MS = 20000; // everyone's yes/no card sits face-up at their seat
const BATTLE_REVEAL_MS = 10000; // the anonymous green/red banners sit face-up in the middle

// Where each chapter's map card sits in the display grid, per the layout
// described in the rules doc:
//   [ch1] [ch2] [ch5]
//   [ch3] [ch4]
const MAP_GRID_POSITIONS = {
  1: { row: 1, col: 1 },
  2: { row: 1, col: 2 },
  5: { row: 1, col: 3 },
  3: { row: 2, col: 1 },
  4: { row: 2, col: 2 },
};

function getChapterConfig(playerCount, chapterNumber) {
  const sizes = TEAM_SIZE_TABLE[playerCount];
  if (!sizes) throw new Error(`Unsupported player count: ${playerCount}`);
  const size = sizes[chapterNumber - 1];
  const special = (SPECIAL_CHAPTERS_BY_COUNT[playerCount] || []).includes(chapterNumber);
  return { size, requiresTwoRedForEIC: special };
}

module.exports = {
  MIN_PLAYERS,
  MAX_PLAYERS,
  CHARACTERS,
  NABAB_ROSTER_BY_COUNT,
  EIC_ROSTER_BY_COUNT,
  TEAM_SIZE_TABLE,
  SPECIAL_CHAPTERS_BY_COUNT,
  TOTAL_CHAPTERS,
  CHAPTERS_TO_WIN,
  MAX_CONSECUTIVE_REJECTIONS,
  VOTE_REVEAL_MS,
  BATTLE_REVEAL_MS,
  MAP_GRID_POSITIONS,
  getChapterConfig,
};
