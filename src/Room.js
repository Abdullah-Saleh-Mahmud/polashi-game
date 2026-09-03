'use strict';

const crypto = require('crypto');
const EventEmitter = require('events');
const logic = require('./gameLogic');
const {
  CHARACTERS,
  MIN_PLAYERS,
  MAX_PLAYERS,
  TOTAL_CHAPTERS,
  VOTE_REVEAL_MS,
  BATTLE_REVEAL_MS,
} = require('./gameData');

/**
 * One Room = one game session. Room never touches sockets directly — every
 * mutating method returns { ok, error? }, and the caller (server.js) reads
 * fresh state afterward via getStateFor() to decide what to emit. This keeps
 * all the "who is allowed to know what" logic in one place (getStateFor)
 * instead of scattered across socket handlers.
 *
 * Most actions resolve synchronously and server.js broadcasts right after
 * the call returns. A couple of transitions (vote reveal -> next phase,
 * battle reveal -> next phase) are deliberately timed instead, so the table
 * gets a real moment to see the reveal before the game moves on. Since those
 * happen on a server-side timer rather than in response to a socket event,
 * Room extends EventEmitter and fires 'change' when one of those timers
 * completes; server.js listens for that once per room.
 */
class Room extends EventEmitter {
  constructor(code, options = {}) {
    super();
    this.code = code;
    // Configurable so tests can use near-zero durations instead of the real
    // 20s/10s — production always uses the real constants (see RoomManager).
    this.voteRevealMs = options.voteRevealMs ?? VOTE_REVEAL_MS;
    this.battleRevealMs = options.battleRevealMs ?? BATTLE_REVEAL_MS;

    this.players = new Map(); // playerId -> player object
    this.playerOrder = []; // join order, for host fallback + lobby display
    this.hostId = null;

    this.phase = 'lobby'; // lobby | reveal | propose | vote | vote_reveal | battle | battle_reveal | assassin | gameover
    this.chapter = 1;
    this.chapterWins = { nabab: 0, eic: 0 };
    this.mapPlacements = {}; // { [chapterNumber]: 'green' | 'red' }
    this.log = [];

    this.seatingOrder = [];
    this.generalIndex = 0;
    this.consecutiveRejections = 0;

    this.assignments = null; // [{playerId, character}] — secret
    this.sightInfo = null; // playerId -> {knownEvil, ambiguousPair, seesMirModon}
    this.acked = new Set(); // playerIds who confirmed they've read their role

    this.currentProposal = null; // {teamIds, generalId, votes, lockedIn}
    this.currentBattle = null; // {teamIds, banners, lockedIn}
    this.assassin = null; // {mirjafarId}
    this.finalResult = null; // {winner, reason}

    this._pendingTimers = new Set();

    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();
  }

  _scheduleTimer(fn, ms) {
    const handle = setTimeout(() => {
      this._pendingTimers.delete(handle);
      fn();
    }, ms);
    this._pendingTimers.add(handle);
    return handle;
  }

  _clearPendingTimers() {
    this._pendingTimers.forEach((t) => clearTimeout(t));
    this._pendingTimers.clear();
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  addLog(message, type = 'info') {
    this.log.push({ message, type, ts: Date.now() });
    if (this.log.length > 200) this.log.shift();
  }

  // ---------------------------------------------------------------------
  // Player lifecycle
  // ---------------------------------------------------------------------

  playerCount() {
    return this.players.size;
  }

  connectedPlayers() {
    return [...this.players.values()].filter((p) => p.connected);
  }

  addPlayer(name) {
    const trimmed = (name || '').trim().slice(0, 24);
    if (!trimmed) return { ok: false, error: 'Enter a name.' };
    if (this.phase !== 'lobby') return { ok: false, error: 'This game has already started.' };
    if (this.playerCount() >= MAX_PLAYERS) {
      return { ok: false, error: `Room is full (max ${MAX_PLAYERS} players).` };
    }
    const nameTaken = [...this.players.values()].some(
      (p) => p.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (nameTaken) return { ok: false, error: 'That name is taken in this room — try another.' };

    const playerId = crypto.randomUUID();
    const sessionToken = crypto.randomUUID();
    const player = {
      id: playerId,
      name: trimmed,
      socketId: null,
      sessionToken,
      connected: true,
      character: null,
    };
    this.players.set(playerId, player);
    this.playerOrder.push(playerId);
    if (!this.hostId) this.hostId = playerId;
    this.touch();
    return { ok: true, playerId, sessionToken };
  }

  /**
   * Host-only, lobby-only: remove another player from the room before the
   * game starts. Returns the removed player's name/socketId so the caller
   * (server.js) can notify that specific socket and clean it up — once
   * removed here, Room itself has no more reference to them.
   */
  removePlayer(requestingPlayerId, targetPlayerId) {
    if (requestingPlayerId !== this.hostId) {
      return { ok: false, error: 'Only the host can remove players.' };
    }
    if (this.phase !== 'lobby') {
      return { ok: false, error: 'Players can only be removed before the game starts.' };
    }
    if (targetPlayerId === requestingPlayerId) {
      return { ok: false, error: "You can't remove yourself." };
    }
    const target = this.players.get(targetPlayerId);
    if (!target) return { ok: false, error: 'That player is no longer in the room.' };

    const removedSocketId = target.socketId;
    const removedName = target.name;
    this.players.delete(targetPlayerId);
    this.playerOrder = this.playerOrder.filter((id) => id !== targetPlayerId);
    this.addLog(`${removedName} was removed from the room by the host.`, 'system');
    this.touch();
    return { ok: true, removedSocketId, removedName };
  }

  attachSocket(playerId, socketId) {
    const player = this.players.get(playerId);
    if (!player) return false;
    player.socketId = socketId;
    player.connected = true;
    this.touch();
    return true;
  }

  rejoin(playerId, sessionToken, socketId) {
    const player = this.players.get(playerId);
    if (!player || player.sessionToken !== sessionToken) return false;
    player.socketId = socketId;
    player.connected = true;
    this.touch();
    return true;
  }

  handleDisconnect(socketId) {
    const player = [...this.players.values()].find((p) => p.socketId === socketId);
    if (!player) return;
    player.connected = false;
    player.socketId = null;
    if (this.hostId === player.id) {
      const nextHost = this.playerOrder
        .map((id) => this.players.get(id))
        .find((p) => p && p.connected);
      if (nextHost) this.hostId = nextHost.id;
    }
    if (this.phase === 'propose') {
      this._skipDisconnectedGenerals();
    }
    this.touch();
  }

  isEmpty() {
    return this.connectedPlayers().length === 0;
  }

  // ---------------------------------------------------------------------
  // Starting the game
  // ---------------------------------------------------------------------

  canStart(requestingPlayerId) {
    if (requestingPlayerId !== this.hostId) return { ok: false, error: 'Only the host can start the game.' };
    if (this.phase !== 'lobby') return { ok: false, error: 'Game already started.' };
    const n = this.playerCount();
    if (n < MIN_PLAYERS) return { ok: false, error: `Need at least ${MIN_PLAYERS} players.` };
    if (n > MAX_PLAYERS) return { ok: false, error: `Max ${MAX_PLAYERS} players.` };
    return { ok: true };
  }

  startGame(requestingPlayerId) {
    const check = this.canStart(requestingPlayerId);
    if (!check.ok) return check;

    this._clearPendingTimers();

    const playerIds = this.playerOrder.filter((id) => this.players.has(id));
    const n = playerIds.length;

    this.assignments = logic.assignCharacters(playerIds, n);
    this.sightInfo = logic.computeSightInfo(n, this.assignments);
    this.assignments.forEach(({ playerId, character }) => {
      this.players.get(playerId).character = character;
    });

    const { seatingOrder, generalIndex } = logic.createSeating(playerIds);
    this.seatingOrder = seatingOrder;
    this.generalIndex = generalIndex;

    this.chapter = 1;
    this.chapterWins = { nabab: 0, eic: 0 };
    this.mapPlacements = {};
    this.consecutiveRejections = 0;
    this.acked = new Set();
    this.currentProposal = null;
    this.currentBattle = null;
    this.assassin = null;
    this.finalResult = null;
    this.log = [];

    this.phase = 'reveal';
    this.addLog('The characters have been shuffled and dealt. Check your role.', 'system');
    this.touch();
    return { ok: true };
  }

  acknowledgeRole(playerId) {
    if (this.phase !== 'reveal') return { ok: false, error: 'Not in the reveal phase.' };
    if (!this.players.has(playerId)) return { ok: false, error: 'Unknown player.' };
    this.acked.add(playerId);
    if (this.acked.size >= this.playerCount()) {
      this._beginProposalPhase();
    }
    this.touch();
    return { ok: true };
  }

  _currentGeneralId() {
    return this.seatingOrder[this.generalIndex];
  }

  /**
   * If whoever is supposed to be General right now is disconnected, hand
   * the role to the next connected player in seating order instead — a
   * disconnected General must never be able to stall the whole room.
   * Does NOT count as a rejection; it's just a housekeeping skip.
   */
  _skipDisconnectedGenerals() {
    if (!this.seatingOrder.length) return;
    const n = this.seatingOrder.length;
    for (let attempts = 0; attempts < n; attempts++) {
      const candidate = this.players.get(this._currentGeneralId());
      if (candidate && candidate.connected) return;
      this.generalIndex = logic.nextGeneralIndex(this.seatingOrder, this.generalIndex);
    }
  }

  _beginProposalPhase() {
    this._skipDisconnectedGenerals();
    this.phase = 'propose';
    this.currentProposal = null;
    this.currentBattle = null;
    const generalName = this.players.get(this._currentGeneralId()).name;
    this.addLog(`Chapter ${this.chapter} — ${generalName} is the General.`, 'system');
  }

  // ---------------------------------------------------------------------
  // Proposal + voting
  // ---------------------------------------------------------------------

  proposeTeam(playerId, teamIds) {
    if (this.phase !== 'propose') return { ok: false, error: 'Not time to propose a team.' };
    if (playerId !== this._currentGeneralId()) return { ok: false, error: 'Only the General can propose a team.' };
    const cfg = logic.getChapterConfig(this.playerCount(), this.chapter);
    const uniqueTeam = [...new Set(teamIds)].filter((id) => this.players.has(id));
    if (uniqueTeam.length !== cfg.size) {
      return { ok: false, error: `You must choose exactly ${cfg.size} player(s).` };
    }

    this.currentProposal = {
      teamIds: uniqueTeam,
      generalId: playerId,
      votes: {},
      lockedIn: new Set(),
      revealed: false,
    };
    this.phase = 'vote';
    const names = uniqueTeam.map((id) => this.players.get(id).name).join(', ');
    this.addLog(`${names} ${uniqueTeam.length > 1 ? 'have' : 'has'} been chosen for the battle.`, 'system');
    this.touch();
    return { ok: true };
  }

  submitVote(playerId, vote) {
    if (this.phase !== 'vote' || !this.currentProposal) return { ok: false, error: 'No vote in progress.' };
    if (!this.players.has(playerId)) return { ok: false, error: 'Unknown player.' };
    if (vote !== 'yes' && vote !== 'no') return { ok: false, error: 'Invalid vote.' };
    if (this.currentProposal.lockedIn.has(playerId)) {
      return { ok: false, error: 'You already voted.' };
    }
    this.currentProposal.votes[playerId] = vote;
    this.currentProposal.lockedIn.add(playerId);

    // Resolve once every currently-connected player has locked in. This is a
    // deliberate simplification: a player who reconnects mid-vote can still
    // vote normally (they're connected again before this check runs), but a
    // player who has left for good will not stall the game forever.
    if (this.currentProposal.lockedIn.size >= this.connectedPlayers().length) {
      this._resolveVotePhase();
    }
    this.touch();
    return { ok: true };
  }

  _resolveVotePhase() {
    const result = logic.resolveVotes(this.currentProposal.votes);
    this.currentProposal.revealed = true;
    this.currentProposal.tally = { yes: result.yes, no: result.no };
    this.currentProposal.approved = result.approved;
    this.currentProposal.revealStartedAt = Date.now();
    this.phase = 'vote_reveal';

    if (result.approved) {
      this.addLog(`Vote passed (${result.yes}-${result.no}). The battle will take place.`, 'result');
    } else {
      this.addLog(`Vote failed (${result.yes}-${result.no}).`, 'result');
    }

    this._scheduleTimer(() => {
      if (this.phase !== 'vote_reveal') return; // room was reset/replayed while this was pending
      this._completeVoteReveal(result.approved);
      this.emit('change');
    }, this.voteRevealMs);
  }

  _completeVoteReveal(approved) {
    if (approved) {
      this.consecutiveRejections = 0;
      this._beginBattlePhase(this.currentProposal.teamIds);
    } else {
      this.consecutiveRejections++;
      if (logic.hasReachedMaxRejections(this.consecutiveRejections)) {
        this.addLog('Three proposals in a row were rejected — the EIC wins this chapter by default.', 'result');
        this._finishChapter('eic');
      } else {
        this.generalIndex = logic.nextGeneralIndex(this.seatingOrder, this.generalIndex);
        this._beginProposalPhase();
      }
    }
  }

  // ---------------------------------------------------------------------
  // Battle
  // ---------------------------------------------------------------------

  _beginBattlePhase(teamIds) {
    this.phase = 'battle';
    this.currentBattle = {
      teamIds,
      banners: {},
      lockedIn: new Set(),
      revealed: false,
    };
  }

  submitBanner(playerId, color) {
    if (this.phase !== 'battle' || !this.currentBattle) return { ok: false, error: 'No battle in progress.' };
    if (!this.currentBattle.teamIds.includes(playerId)) {
      return { ok: false, error: 'You are not part of this battle.' };
    }
    if (color !== 'green' && color !== 'red') return { ok: false, error: 'Invalid banner.' };
    if (this.currentBattle.lockedIn.has(playerId)) {
      return { ok: false, error: 'You already chose.' };
    }
    this.currentBattle.banners[playerId] = color;
    this.currentBattle.lockedIn.add(playerId);

    const connectedTeamCount = this.currentBattle.teamIds.filter(
      (id) => this.players.get(id) && this.players.get(id).connected
    ).length;
    if (this.currentBattle.lockedIn.size >= connectedTeamCount) {
      this._resolveBattlePhase();
    }
    this.touch();
    return { ok: true };
  }

  _resolveBattlePhase() {
    const cfg = logic.getChapterConfig(this.playerCount(), this.chapter);
    const result = logic.resolveBattle(this.currentBattle.banners, cfg.requiresTwoRedForEIC);
    this.currentBattle.revealed = true;
    this.currentBattle.tally = { green: result.green, red: result.red };
    this.currentBattle.winner = result.winner;
    // Shuffled so the on-screen order can't be used to infer who played what —
    // only the anonymous set of colors is shown, never attributed to a seat.
    this.currentBattle.shuffledColors = logic.shuffle(Object.values(this.currentBattle.banners));
    this.currentBattle.revealStartedAt = Date.now();
    this.phase = 'battle_reveal';

    this._scheduleTimer(() => {
      if (this.phase !== 'battle_reveal') return; // room was reset/replayed while this was pending
      const label = result.winner === 'nabab' ? 'এই অধ্যায়ে নবাবপক্ষের জয়' : 'এই অধ্যায়ে ইস্ট ইন্ডিয়া কোম্পানীর জয়';
      this.addLog(label, 'result');
      this._finishChapter(result.winner);
      this.emit('change');
    }, this.battleRevealMs);
  }

  _finishChapter(winnerSide) {
    this.chapterWins[winnerSide]++;
    this.mapPlacements[this.chapter] = winnerSide === 'nabab' ? 'green' : 'red';

    const overallWinner = logic.checkChapterWinner(this.chapterWins);
    if (overallWinner === 'eic') {
      this.finalResult = { winner: 'eic', reason: 'chapters' };
      this.phase = 'gameover';
      this.addLog('ইস্ট ইন্ডিয়া কোম্পানীর জয়!', 'final');
      return;
    }
    if (overallWinner === 'nabab') {
      this._beginAssassinPhase();
      return;
    }

    // Neither side has 3 yet — advance to the next chapter.
    this.chapter++;
    this.consecutiveRejections = 0;
    this.generalIndex = logic.nextGeneralIndex(this.seatingOrder, this.generalIndex);
    this._beginProposalPhase();
  }

  // ---------------------------------------------------------------------
  // Assassin (Mir Jafar) phase
  // ---------------------------------------------------------------------

  _beginAssassinPhase() {
    this.phase = 'assassin';
    const mirjafarId = logic.findPlayerIdByCharacter(this.assignments, 'mirjafar');
    const nababIds = logic.getNababPlayerIds(this.assignments);
    this.assassin = { mirjafarId, nababIds, picked: null };
    const mirjafarName = this.players.get(mirjafarId).name;
    this.addLog(`নবাবপক্ষ ৩টি অধ্যায় জিতেছে! ${mirjafarName} is মীর জাফর.`, 'system');
  }

  submitAssassinPick(playerId, targetId) {
    if (this.phase !== 'assassin' || !this.assassin) return { ok: false, error: 'Not the assassin phase.' };
    if (playerId !== this.assassin.mirjafarId) return { ok: false, error: 'Only মীর জাফর makes this choice.' };
    if (!this.assassin.nababIds.includes(targetId)) {
      return { ok: false, error: 'Pick must be one of the Nabab-side players.' };
    }
    const result = logic.resolveAssassinPick(targetId, this.assignments);
    this.assassin.picked = targetId;
    this.assassin.correct = result.correct;
    this.finalResult = { winner: result.winner, reason: 'assassin' };
    this.phase = 'gameover';
    const targetName = this.players.get(targetId).name;
    if (result.correct) {
      this.addLog(`${targetName} was indeed মীর মদন! ইস্ট ইন্ডিয়া কোম্পানীর জয়!`, 'final');
    } else {
      this.addLog(`${targetName} was not মীর মদন। নবাবপক্ষের জয়!`, 'final');
    }
    this.touch();
    return { ok: true };
  }

  // ---------------------------------------------------------------------
  // Replay
  // ---------------------------------------------------------------------

  resetToLobby(requestingPlayerId) {
    if (requestingPlayerId !== this.hostId) return { ok: false, error: 'Only the host can start a new game.' };
    this._clearPendingTimers();
    this.phase = 'lobby';
    this.chapter = 1;
    this.chapterWins = { nabab: 0, eic: 0 };
    this.mapPlacements = {};
    this.seatingOrder = [];
    this.generalIndex = 0;
    this.consecutiveRejections = 0;
    this.assignments = null;
    this.sightInfo = null;
    this.acked = new Set();
    this.currentProposal = null;
    this.currentBattle = null;
    this.assassin = null;
    this.finalResult = null;
    this.log = [];
    this.players.forEach((p) => {
      p.character = null;
    });
    this.touch();
    return { ok: true };
  }

  // ---------------------------------------------------------------------
  // State snapshot for a given viewer
  // ---------------------------------------------------------------------

  getStateFor(viewerId) {
    const players = this.playerOrder
      .filter((id) => this.players.has(id))
      .map((id) => {
        const p = this.players.get(id);
        return {
          id: p.id,
          name: p.name,
          connected: p.connected,
          isHost: p.id === this.hostId,
          isGeneral: this.phase !== 'lobby' && this.phase !== 'reveal' && id === this._currentGeneralId(),
          hasAcked: this.acked.has(p.id),
        };
      });

    const chapterConfig =
      this.phase === 'lobby' || this.playerCount() < MIN_PLAYERS
        ? null
        : logic.getChapterConfig(this.playerCount(), this.chapter);

    const state = {
      code: this.code,
      phase: this.phase,
      chapter: this.chapter,
      totalChapters: TOTAL_CHAPTERS,
      chapterWins: this.chapterWins,
      mapPlacements: this.mapPlacements,
      players,
      hostId: this.hostId,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      generalId: this.phase === 'lobby' || this.phase === 'reveal' ? null : this._currentGeneralId(),
      chapterConfig,
      log: this.log,
      timing: { voteRevealMs: this.voteRevealMs, battleRevealMs: this.battleRevealMs },
      you: { id: viewerId },
    };

    const me = this.players.get(viewerId);
    if (me && me.character) {
      state.you.character = me.character;
      state.you.characterInfo = CHARACTERS[me.character];
      if (this.sightInfo && this.sightInfo[viewerId]) {
        state.you.sight = this.sightInfo[viewerId];
      }
    }

    if (this.currentProposal) {
      state.proposal = {
        teamIds: this.currentProposal.teamIds,
        generalId: this.currentProposal.generalId,
        lockedIn: [...this.currentProposal.lockedIn],
        revealed: !!this.currentProposal.revealed,
        votes: this.currentProposal.revealed ? this.currentProposal.votes : null,
        tally: this.currentProposal.revealed ? this.currentProposal.tally : null,
        approved: this.currentProposal.revealed ? this.currentProposal.approved : null,
        revealStartedAt: this.currentProposal.revealStartedAt || null,
        myVote: this.currentProposal.votes[viewerId] || null,
      };
    } else {
      state.proposal = null;
    }

    if (this.currentBattle) {
      state.battle = {
        teamIds: this.currentBattle.teamIds,
        lockedIn: [...this.currentBattle.lockedIn],
        revealed: !!this.currentBattle.revealed,
        tally: this.currentBattle.revealed ? this.currentBattle.tally : null,
        winner: this.currentBattle.revealed ? this.currentBattle.winner : null,
        shuffledColors: this.currentBattle.revealed ? this.currentBattle.shuffledColors : null,
        revealStartedAt: this.currentBattle.revealStartedAt || null,
        myChoice: this.currentBattle.banners[viewerId] || null,
      };
    } else {
      state.battle = null;
    }

    if (this.assassin) {
      state.assassin = {
        mirjafarId: this.assassin.mirjafarId,
        mirjafarName: this.players.get(this.assassin.mirjafarId).name,
        picked: this.assassin.picked,
      };
      if (viewerId === this.assassin.mirjafarId && !this.assassin.picked) {
        state.assassin.candidates = this.assassin.nababIds.map((id) => ({
          id,
          name: this.players.get(id).name,
        }));
      }
    } else {
      state.assassin = null;
    }

    if (this.finalResult) {
      state.finalResult = { ...this.finalResult };
      if (this.assignments) {
        state.finalResult.reveal = this.assignments.map((a) => ({
          playerId: a.playerId,
          name: this.players.get(a.playerId).name,
          character: a.character,
          characterInfo: CHARACTERS[a.character],
        }));
      }
    } else {
      state.finalResult = null;
    }

    return state;
  }
}

module.exports = Room;
