'use strict';

/**
 * পলাশী (Polashi) — pure game logic.
 *
 * Every function here is a pure function of its inputs (no I/O, no sockets,
 * no shared mutable state) so it can be unit-tested directly with plain
 * `node`. All the "is this rule implemented correctly" risk should live here,
 * not in server.js or Room.js.
 */

const crypto = require('crypto');
const {
  NABAB_ROSTER_BY_COUNT,
  EIC_ROSTER_BY_COUNT,
  CHARACTERS,
  getChapterConfig,
  CHAPTERS_TO_WIN,
  MAX_CONSECUTIVE_REJECTIONS,
  MAP_GRID_POSITIONS,
} = require('./gameData');

/** One Fisher-Yates pass using crypto.randomInt (OS-grade randomness,
 * stronger than Math.random()) rather than a weaker source. */
function shuffleOnce(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Shuffles `arr`. A single Fisher-Yates pass is already a mathematically
 * unbiased permutation, but this runs several passes back-to-back (each one
 * itself unbiased) purely for extra assurance — never fewer, never a repeat
 * of the same ordering. Used everywhere randomness matters: character
 * assignment, seating/General order, and the anonymous battle-card reveal.
 */
function shuffle(arr, passes = 3) {
  let result = arr;
  for (let p = 0; p < passes; p++) {
    result = shuffleOnce(result);
  }
  return result;
}

/**
 * Randomly assigns one character to each player id.
 * @returns {Array<{playerId: string, character: string}>}
 */
function assignCharacters(playerIds, playerCount) {
  if (playerIds.length !== playerCount) {
    throw new Error('playerIds.length must equal playerCount');
  }
  const naboRoster = NABAB_ROSTER_BY_COUNT[playerCount];
  const eicRoster = EIC_ROSTER_BY_COUNT[playerCount];
  if (!naboRoster || !eicRoster) {
    throw new Error(`Unsupported player count: ${playerCount}`);
  }
  const allChars = [...naboRoster, ...eicRoster];
  if (allChars.length !== playerCount) {
    throw new Error('Roster size mismatch with player count — check gameData tables');
  }
  const shuffledChars = shuffle(allChars);
  return playerIds.map((playerId, i) => ({ playerId, character: shuffledChars[i] }));
}

/**
 * Establishes a random seating order (used for General rotation) and a
 * random starting General index.
 */
function createSeating(playerIds) {
  const seatingOrder = shuffle(playerIds);
  const startIndex = Math.floor(Math.random() * seatingOrder.length);
  return { seatingOrder, generalIndex: startIndex };
}

function nextGeneralIndex(seatingOrder, currentIndex) {
  return (currentIndex + 1) % seatingOrder.length;
}

/**
 * Computes, for each player, what they learn during the setup ("sight")
 * round: which other players they know to be EIC, and (for Mohan Lal at 10
 * players) an ambiguous pair they cannot resolve.
 *
 * Returns a map: playerId -> {
 *   knownEvil: string[]      // other playerIds this player knows are EIC
 *   knownOmichandId: string | null  // set only for the "regular" EIC group
 *                                   // (Rai Durlabh / Mir Jafar / Ghaseti Begum) —
 *                                   // they know exactly which of their
 *                                   // knownEvil is Omichand. Mir Modon also
 *                                   // has Omichand's player in knownEvil, but
 *                                   // only as generic "this is EIC" — this
 *                                   // stays null for him.
 *   ambiguousPair: string[] | null   // exactly 2 playerIds, unordered, only for Mohan Lal @ 10p
 * }
 */
function computeSightInfo(playerCount, assignments) {
  const byChar = {};
  assignments.forEach((a) => {
    byChar[a.character] = a.playerId;
  });

  const sight = {};
  assignments.forEach((a) => {
    sight[a.playerId] = { knownEvil: [], knownOmichandId: null, ambiguousPair: null };
  });

  const eicRoster = EIC_ROSTER_BY_COUNT[playerCount];
  const omichandIsolated = playerCount >= 7; // Omichand doesn't exist below 7p anyway
  const excludeRaidurlabhFromMirModon = playerCount >= 7;
  const omichandId = byChar['omichand'];

  // The "regular" EIC members (everyone except Omichand) see each other
  // mutually.
  const mutualGroup = eicRoster.filter((c) => !(omichandIsolated && c === 'omichand'));
  mutualGroup.forEach((c1) => {
    const p1 = byChar[c1];
    mutualGroup.forEach((c2) => {
      if (c1 !== c2) sight[p1].knownEvil.push(byChar[c2]);
    });
  });

  // Omichand is isolated one-directionally, not mutually: the *other* EIC
  // members can specifically identify Omichand (not just "some EIC member" —
  // they know exactly who holds that card), but Omichand does not see any of
  // them back.
  if (omichandIsolated && omichandId) {
    mutualGroup.forEach((c) => {
      const pid = byChar[c];
      sight[pid].knownEvil.push(omichandId);
      sight[pid].knownOmichandId = omichandId;
    });
  }

  // Mir Modon sees all EIC (including Omichand's player), except Rai Durlabh
  // once player count reaches 7 — but only as generic "this is EIC", never
  // specifically identified as Omichand. Only the regular EIC group above
  // gets that specific identification.
  const mirmodonId = byChar['mirmodon'];
  if (mirmodonId) {
    const visibleToMirModon = eicRoster.filter(
      (c) => !(excludeRaidurlabhFromMirModon && c === 'raidurlabh')
    );
    visibleToMirModon.forEach((c) => sight[mirmodonId].knownEvil.push(byChar[c]));
  }

  // Mohan Lal sees Mir Modon directly, UNLESS Ghaseti Begum is also in the
  // game (10 players only), in which case he sees both of them as an
  // undifferentiated pair.
  const mohanlalId = byChar['mohanlal'];
  if (mohanlalId && mirmodonId) {
    const ghasetiId = byChar['ghasetibegum'];
    if (playerCount === 10 && ghasetiId) {
      sight[mohanlalId].ambiguousPair = shuffle([mirmodonId, ghasetiId]);
    } else {
      sight[mohanlalId].knownEvil = sight[mohanlalId].knownEvil; // no change
      sight[mohanlalId].seesMirModon = mirmodonId;
    }
  }

  return sight;
}

/**
 * yes > no required to pass; a tie (only possible with an even player count)
 * counts as rejected, per the rules doc.
 */
function resolveVotes(votesByPlayerId) {
  const values = Object.values(votesByPlayerId);
  const yes = values.filter((v) => v === 'yes').length;
  const no = values.filter((v) => v === 'no').length;
  return { yes, no, approved: yes > no };
}

function resolveBattle(bannersByPlayerId, requiresTwoRedForEIC) {
  const values = Object.values(bannersByPlayerId);
  const green = values.filter((v) => v === 'green').length;
  const red = values.filter((v) => v === 'red').length;
  const winner = requiresTwoRedForEIC ? (red >= 2 ? 'eic' : 'nabab') : (red >= 1 ? 'eic' : 'nabab');
  return { green, red, winner };
}

function getMapGridPosition(chapterNumber) {
  return MAP_GRID_POSITIONS[chapterNumber] || null;
}

/**
 * Call after a chapter resolves (by battle OR by 3 consecutive rejections).
 * Returns the leading side if either has reached CHAPTERS_TO_WIN, else null.
 */
function checkChapterWinner(chapterWins) {
  if (chapterWins.nabab >= CHAPTERS_TO_WIN) return 'nabab';
  if (chapterWins.eic >= CHAPTERS_TO_WIN) return 'eic';
  return null;
}

function hasReachedMaxRejections(consecutiveRejections) {
  return consecutiveRejections >= MAX_CONSECUTIVE_REJECTIONS;
}

/**
 * The Mir Jafar "assassin" phase: list of every player whose character is on
 * the Nabab side (this is authoritative — it is NOT simply "everyone Mir
 * Jafar doesn't already know", because at 7+ players Mir Jafar does not
 * necessarily know Omichand's or Ghaseti Begum's side).
 */
function getNababPlayerIds(assignments) {
  return assignments
    .filter((a) => CHARACTERS[a.character].side === 'nabab')
    .map((a) => a.playerId);
}

function resolveAssassinPick(pickedPlayerId, assignments) {
  const picked = assignments.find((a) => a.playerId === pickedPlayerId);
  const correct = !!picked && picked.character === 'mirmodon';
  return { winner: correct ? 'eic' : 'nabab', correct };
}

function findPlayerIdByCharacter(assignments, character) {
  const found = assignments.find((a) => a.character === character);
  return found ? found.playerId : null;
}

module.exports = {
  shuffle,
  assignCharacters,
  createSeating,
  nextGeneralIndex,
  computeSightInfo,
  resolveVotes,
  resolveBattle,
  getMapGridPosition,
  checkChapterWinner,
  hasReachedMaxRejections,
  getNababPlayerIds,
  resolveAssassinPick,
  findPlayerIdByCharacter,
  getChapterConfig,
};
