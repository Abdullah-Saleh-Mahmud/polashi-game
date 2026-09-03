'use strict';

/**
 * Integration tests against the real Room / RoomManager classes — the
 * stateful orchestration layer that server.js drives. gameLogic.test.js
 * covers the pure rules; this covers "does Room wire it all together
 * correctly, and does it ever leak hidden information."
 *
 * Vote/battle resolution now pauses in a real timed "reveal" phase before
 * continuing (see Room.js). Rooms created here use tiny injected durations
 * (a few ms) instead of the real 20s/10s so the suite stays fast, but the
 * actual timer-based code path is still what's being exercised.
 *
 * Run with: node test/room.test.js
 */

const assert = require('assert');
const RoomManager = require('../src/RoomManager');
const { CHARACTERS } = require('../src/gameData');

const TEST_VOTE_REVEAL_MS = 10;
const TEST_BATTLE_REVEAL_MS = 10;
const SETTLE_MS = 40; // comfortably longer than the reveal timers above

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  - ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  - ${name}`);
    console.log(`        ${err.stack.split('\n').slice(0, 3).join('\n        ')}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeRoomWithPlayers(n) {
  const rm = new RoomManager();
  const room = rm.createRoom({ voteRevealMs: TEST_VOTE_REVEAL_MS, battleRevealMs: TEST_BATTLE_REVEAL_MS });
  const players = [];
  for (let i = 0; i < n; i++) {
    const r = room.addPlayer(`Player${i}`);
    assert.ok(r.ok, `addPlayer failed: ${r.error}`);
    room.attachSocket(r.playerId, `socket-${i}`);
    players.push({ id: r.playerId, name: `Player${i}`, sessionToken: r.sessionToken });
  }
  return { rm, room, players };
}

/** Casts every vote then waits out the (tiny, test-only) vote_reveal timer. */
async function voteAndSettle(room, players, voteFn) {
  players.forEach((p) => {
    const r = room.submitVote(p.id, voteFn(p));
    assert.ok(r.ok, r.error);
  });
  assert.strictEqual(room.phase, 'vote_reveal', 'should enter vote_reveal immediately after the last vote');
  await sleep(SETTLE_MS);
}

/** Submits every team member's banner then waits out the battle_reveal timer. */
async function bannerAndSettle(room, teamIds, colorFn) {
  teamIds.forEach((pid) => {
    const r = room.submitBanner(pid, colorFn(pid));
    assert.ok(r.ok, r.error);
  });
  assert.strictEqual(room.phase, 'battle_reveal', 'should enter battle_reveal immediately after the last banner');
  await sleep(SETTLE_MS);
}

/** Checks that a player's state snapshot never contains another player's character. */
function assertNoLeak(room, players) {
  players.forEach((viewer) => {
    const state = room.getStateFor(viewer.id);
    // The only place character info for OTHERS may legitimately appear is
    // the post-game full reveal.
    if (state.finalResult && state.finalResult.reveal) return;
    // "you" block must only ever describe the viewer.
    if (state.you.character) {
      assert.strictEqual(state.you.id, viewer.id);
    }
    // No stray "character" fields anywhere else in the payload.
    const serialized = JSON.stringify(state);
    players.forEach((other) => {
      if (other.id === viewer.id) return;
      const otherChar = room.players.get(other.id).character;
      if (!otherChar) return;
      // The character *key* (e.g. "mirmodon") should not appear in another
      // player's snapshot outside of the reveal.
      const leakPattern = new RegExp(`"character":"${otherChar}"`);
      assert.ok(!leakPattern.test(serialized), `${viewer.name} can see ${other.name}'s character (${otherChar})`);
    });
  });
}

function rationalBanner(room, playerId) {
  const character = room.players.get(playerId).character;
  const side = CHARACTERS[character].side;
  if (side === 'nabab') return 'green';
  return Math.random() < 0.5 ? 'red' : 'green';
}

/** Drives one full game to completion via the real Room API, asserting no leaks at every step. */
async function playFullGame(playerCount, { forceAllReject = false } = {}) {
  const { room, players } = makeRoomWithPlayers(playerCount);

  const start = room.startGame(players[0].id);
  assert.ok(start.ok, start.error);
  assert.strictEqual(room.phase, 'reveal');
  assertNoLeak(room, players);

  players.forEach((p) => {
    const r = room.acknowledgeRole(p.id);
    assert.ok(r.ok, r.error);
  });
  assert.strictEqual(room.phase, 'propose');
  assertNoLeak(room, players);

  let safety = 0;
  while (room.phase !== 'gameover') {
    safety++;
    if (safety > 400) throw new Error('playFullGame did not terminate');

    if (room.phase === 'propose') {
      const generalId = room.getStateFor(players[0].id).generalId;
      assert.ok(generalId, 'no general set during propose phase');
      const cfg = room.getStateFor(generalId).chapterConfig;
      const others = players.map((p) => p.id).filter((id) => id !== generalId);
      const team = [generalId, ...others.slice(0, cfg.size - 1)];

      // Non-general proposing should fail.
      const impostor = others[others.length - 1];
      const badProposal = room.proposeTeam(impostor, team);
      assert.strictEqual(badProposal.ok, false);

      // Wrong size should fail.
      const wrongSize = room.proposeTeam(generalId, team.slice(0, Math.max(0, team.length - 1)));
      assert.strictEqual(wrongSize.ok, false);

      const proposal = room.proposeTeam(generalId, team);
      assert.ok(proposal.ok, proposal.error);
      assert.strictEqual(room.phase, 'vote');
    } else if (room.phase === 'vote') {
      await voteAndSettle(room, players, () => (forceAllReject ? 'no' : Math.random() < 0.5 ? 'yes' : 'no'));
      assertNoLeak(room, players);
    } else if (room.phase === 'battle') {
      const teamIds = room.getStateFor(players[0].id).battle.teamIds;

      // A non-team-member submitting a banner must fail.
      const outsider = players.find((p) => !teamIds.includes(p.id));
      if (outsider) {
        const bad = room.submitBanner(outsider.id, 'green');
        assert.strictEqual(bad.ok, false);
      }

      await bannerAndSettle(room, teamIds, (pid) => rationalBanner(room, pid));
      assertNoLeak(room, players);
    } else if (room.phase === 'assassin') {
      const state = room.getStateFor(room.assassin.mirjafarId);
      assert.ok(state.assassin.candidates && state.assassin.candidates.length > 0);

      // A non-Mir-Jafar player attempting the pick must fail.
      const someoneElse = players.find((p) => p.id !== room.assassin.mirjafarId);
      const badPick = room.submitAssassinPick(someoneElse.id, state.assassin.candidates[0].id);
      assert.strictEqual(badPick.ok, false);

      const pick = state.assassin.candidates[0].id;
      const r = room.submitAssassinPick(room.assassin.mirjafarId, pick);
      assert.ok(r.ok, r.error);
      assert.strictEqual(room.phase, 'gameover');
    } else if (room.phase === 'vote_reveal' || room.phase === 'battle_reveal') {
      // Shouldn't normally observe this (voteAndSettle/bannerAndSettle already
      // wait it out), but if a rejection chain lands us here, just wait.
      await sleep(SETTLE_MS);
    } else {
      throw new Error(`Unexpected phase: ${room.phase}`);
    }
  }

  assert.ok(room.finalResult.winner === 'nabab' || room.finalResult.winner === 'eic');
  // Once the game is over, the reveal should show every player's real character.
  const finalState = room.getStateFor(players[0].id);
  assert.strictEqual(finalState.finalResult.reveal.length, playerCount);
  return room.finalResult.winner;
}

async function main() {
  // -------------------------------------------------------------------------
  section('Lobby validation');
  // -------------------------------------------------------------------------
  await test('cannot start with fewer than 5 players', () => {
    const { room, players } = makeRoomWithPlayers(4);
    const r = room.startGame(players[0].id);
    assert.strictEqual(r.ok, false);
  });

  await test('cannot start with more than 10 players (11th join rejected)', () => {
    const { room } = makeRoomWithPlayers(10);
    const r = room.addPlayer('Overflow');
    assert.strictEqual(r.ok, false);
  });

  await test('non-host cannot start the game', () => {
    const { room, players } = makeRoomWithPlayers(5);
    const r = room.startGame(players[1].id);
    assert.strictEqual(r.ok, false);
  });

  await test('duplicate names in the same room are rejected', () => {
    const { room } = makeRoomWithPlayers(1);
    const r = room.addPlayer('Player0');
    assert.strictEqual(r.ok, false);
  });

  await test('cannot join after the game has started', () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    const r = room.addPlayer('Latecomer');
    assert.strictEqual(r.ok, false);
  });

  // -------------------------------------------------------------------------
  section('Host removing players from the lobby');
  // -------------------------------------------------------------------------
  await test('host can remove another player before the game starts', () => {
    const { room, players } = makeRoomWithPlayers(6);
    const r = room.removePlayer(players[0].id, players[3].id);
    assert.ok(r.ok, r.error);
    assert.strictEqual(r.removedName, 'Player3');
    assert.strictEqual(room.players.has(players[3].id), false);
    assert.ok(!room.playerOrder.includes(players[3].id));
    assert.strictEqual(room.playerCount(), 5);
  });

  await test('removePlayer returns the removed socket id so the caller can notify them directly', () => {
    const { room, players } = makeRoomWithPlayers(6);
    const r = room.removePlayer(players[0].id, players[3].id);
    assert.strictEqual(r.removedSocketId, 'socket-3');
  });

  await test('non-host cannot remove a player', () => {
    const { room, players } = makeRoomWithPlayers(6);
    const r = room.removePlayer(players[1].id, players[3].id);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(room.playerCount(), 6, 'no one should have been removed');
  });

  await test('host cannot remove themselves', () => {
    const { room, players } = makeRoomWithPlayers(6);
    const r = room.removePlayer(players[0].id, players[0].id);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(room.playerCount(), 6);
  });

  await test('removing an unknown/already-removed player fails cleanly', () => {
    const { room, players } = makeRoomWithPlayers(6);
    room.removePlayer(players[0].id, players[3].id);
    const again = room.removePlayer(players[0].id, players[3].id);
    assert.strictEqual(again.ok, false);
  });

  await test('players cannot be removed once the game has started', () => {
    const { room, players } = makeRoomWithPlayers(6);
    room.startGame(players[0].id);
    const r = room.removePlayer(players[0].id, players[3].id);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(room.playerCount(), 6, 'no one should have been removed mid-game');
  });

  await test('after a removal, the room can still start normally with the remaining players', () => {
    const { room, players } = makeRoomWithPlayers(6);
    room.removePlayer(players[0].id, players[5].id);
    assert.strictEqual(room.playerCount(), 5);
    const start = room.startGame(players[0].id);
    assert.ok(start.ok, start.error);
  });

  await test('if the host removes enough players to drop below the minimum, starting fails until more join', () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.removePlayer(players[0].id, players[4].id);
    assert.strictEqual(room.playerCount(), 4);
    const start = room.startGame(players[0].id);
    assert.strictEqual(start.ok, false);
    const rejoinResult = room.addPlayer('NewPlayer');
    assert.ok(rejoinResult.ok);
    assert.strictEqual(room.playerCount(), 5);
    assert.ok(room.startGame(players[0].id).ok);
  });

  // -------------------------------------------------------------------------
  section('Reconnection + host migration');
  // -------------------------------------------------------------------------
  await test('rejoin with correct token succeeds and restores connected state', () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.handleDisconnect('socket-2');
    assert.strictEqual(room.players.get(players[2].id).connected, false);
    const ok = room.rejoin(players[2].id, players[2].sessionToken, 'socket-2-new');
    assert.strictEqual(ok, true);
    assert.strictEqual(room.players.get(players[2].id).connected, true);
  });

  await test('rejoin with wrong token fails', () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.handleDisconnect('socket-2');
    const ok = room.rejoin(players[2].id, 'wrong-token', 'socket-2-new');
    assert.strictEqual(ok, false);
  });

  await test('host migrates to next connected player when host disconnects', () => {
    const { room, players } = makeRoomWithPlayers(5);
    assert.strictEqual(room.hostId, players[0].id);
    room.handleDisconnect('socket-0');
    assert.strictEqual(room.hostId, players[1].id);
  });

  // -------------------------------------------------------------------------
  section('Vote reveal / battle reveal are real timed phases');
  // -------------------------------------------------------------------------
  await test('vote phase moves to vote_reveal (not straight to battle) the instant the last vote is in', () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));
    const generalId = room._currentGeneralId();
    const cfg = room.getStateFor(generalId).chapterConfig;
    const others = players.map((p) => p.id).filter((id) => id !== generalId);
    room.proposeTeam(generalId, [generalId, ...others.slice(0, cfg.size - 1)]);
    players.forEach((p, i) => {
      if (i < players.length - 1) room.submitVote(p.id, 'yes');
    });
    assert.strictEqual(room.phase, 'vote', 'still voting until the last player locks in');
    room.submitVote(players[players.length - 1].id, 'yes');
    assert.strictEqual(room.phase, 'vote_reveal', 'must pause on vote_reveal, not jump straight to battle');
    assert.strictEqual(room.currentProposal.revealed, true);
    assert.deepStrictEqual(room.currentProposal.tally, { yes: 5, no: 0 });
  });

  await test('vote_reveal actually shows every vote attributed by player id', () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));
    const generalId = room._currentGeneralId();
    const cfg = room.getStateFor(generalId).chapterConfig;
    const others = players.map((p) => p.id).filter((id) => id !== generalId);
    room.proposeTeam(generalId, [generalId, ...others.slice(0, cfg.size - 1)]);
    players.forEach((p, i) => room.submitVote(p.id, i === 0 ? 'no' : 'yes'));

    const state = room.getStateFor(players[0].id);
    assert.strictEqual(state.phase, 'vote_reveal');
    assert.strictEqual(state.proposal.votes[players[0].id], 'no');
    assert.strictEqual(state.proposal.votes[players[1].id], 'yes');
    assert.strictEqual(state.proposal.approved, true);
  });

  await test('after the vote_reveal window elapses, an approved vote continues on to battle', async () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));
    const generalId = room._currentGeneralId();
    const cfg = room.getStateFor(generalId).chapterConfig;
    const others = players.map((p) => p.id).filter((id) => id !== generalId);
    room.proposeTeam(generalId, [generalId, ...others.slice(0, cfg.size - 1)]);
    await voteAndSettle(room, players, () => 'yes');
    assert.strictEqual(room.phase, 'battle');
  });

  await test('battle resolution pauses on battle_reveal with anonymous shuffled colors before the chapter result', async () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));
    const generalId = room._currentGeneralId();
    const cfg = room.getStateFor(generalId).chapterConfig;
    const others = players.map((p) => p.id).filter((id) => id !== generalId);
    const team = [generalId, ...others.slice(0, cfg.size - 1)];
    room.proposeTeam(generalId, team);
    await voteAndSettle(room, players, () => 'yes');
    assert.strictEqual(room.phase, 'battle');
    const battleTeam = room.currentBattle.teamIds;
    battleTeam.forEach((pid) => room.submitBanner(pid, 'green'));
    assert.strictEqual(room.phase, 'battle_reveal', 'must pause before announcing the chapter winner');
    const state = room.getStateFor(players[0].id);
    assert.strictEqual(state.battle.revealed, true);
    assert.ok(Array.isArray(state.battle.shuffledColors));
    assert.strictEqual(state.battle.shuffledColors.length, battleTeam.length);
    assert.ok(state.battle.shuffledColors.every((c) => c === 'green' || c === 'red'));
    // Chapter win must NOT have been recorded yet — that only happens after
    // the reveal window elapses.
    assert.strictEqual(room.chapterWins.nabab, 0);
    assert.strictEqual(room.chapterWins.eic, 0);
  });

  await test('after the battle_reveal window elapses, the chapter result is finally recorded', async () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));
    const generalId = room._currentGeneralId();
    const cfg = room.getStateFor(generalId).chapterConfig;
    const others = players.map((p) => p.id).filter((id) => id !== generalId);
    const team = [generalId, ...others.slice(0, cfg.size - 1)];
    room.proposeTeam(generalId, team);
    await voteAndSettle(room, players, () => 'yes');
    const teamIds = room.currentBattle.teamIds;
    await bannerAndSettle(room, teamIds, () => 'green');
    assert.strictEqual(room.chapterWins.nabab, 1);
    assert.strictEqual(room.mapPlacements[1], 'green');
  });

  // -------------------------------------------------------------------------
  section('Forced 3-consecutive-rejections auto-loss, and reset-per-chapter');
  // -------------------------------------------------------------------------
  await test('3 consecutive rejected proposals hands the chapter to EIC', async () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));

    for (let i = 0; i < 3; i++) {
      const generalId = room._currentGeneralId();
      const cfg = room.getStateFor(generalId).chapterConfig;
      const others = players.map((p) => p.id).filter((id) => id !== generalId);
      const team = [generalId, ...others.slice(0, cfg.size - 1)];
      const proposal = room.proposeTeam(generalId, team);
      assert.ok(proposal.ok, proposal.error);
      await voteAndSettle(room, players, () => 'no');
    }

    assert.strictEqual(room.chapterWins.eic, 1);
    assert.strictEqual(room.mapPlacements[1], 'red');
    assert.strictEqual(room.chapter, 2, 'should have advanced to chapter 2');
    assert.strictEqual(room.consecutiveRejections, 0, 'rejection counter must reset for the new chapter');
  });

  await test('a rejection in chapter 2 does not carry over a phantom loss from chapter 1', async () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));

    // Reject twice in chapter 1 (not three).
    for (let i = 0; i < 2; i++) {
      const generalId = room._currentGeneralId();
      const cfg = room.getStateFor(generalId).chapterConfig;
      const others = players.map((p) => p.id).filter((id) => id !== generalId);
      const team = [generalId, ...others.slice(0, cfg.size - 1)];
      room.proposeTeam(generalId, team);
      await voteAndSettle(room, players, () => 'no');
    }
    assert.strictEqual(room.phase, 'propose');
    assert.strictEqual(room.chapter, 1, 'still chapter 1 after only 2 rejections');
  });

  // -------------------------------------------------------------------------
  section('Play again / reset to lobby');
  // -------------------------------------------------------------------------
  await test('resetToLobby clears characters and returns to lobby phase', () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    assert.notStrictEqual(room.phase, 'lobby');
    const r = room.resetToLobby(players[0].id);
    assert.ok(r.ok, r.error);
    assert.strictEqual(room.phase, 'lobby');
    players.forEach((p) => assert.strictEqual(room.players.get(p.id).character, null));
    // Should be startable again immediately.
    const restart = room.startGame(players[0].id);
    assert.ok(restart.ok, restart.error);
  });

  await test('resetToLobby mid-reveal cancels the pending timer (no stale transition later)', async () => {
    const { room, players } = makeRoomWithPlayers(5);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));
    const generalId = room._currentGeneralId();
    const cfg = room.getStateFor(generalId).chapterConfig;
    const others = players.map((p) => p.id).filter((id) => id !== generalId);
    room.proposeTeam(generalId, [generalId, ...others.slice(0, cfg.size - 1)]);
    players.forEach((p) => room.submitVote(p.id, 'yes'));
    assert.strictEqual(room.phase, 'vote_reveal');

    room.resetToLobby(players[0].id);
    assert.strictEqual(room.phase, 'lobby');
    await sleep(SETTLE_MS); // let the (cancelled) timer's original deadline pass
    assert.strictEqual(room.phase, 'lobby', 'a stale timer must not resurrect an old phase after reset');
  });

  // -------------------------------------------------------------------------
  section('Full games end-to-end for every supported player count (with leak checks)');
  // -------------------------------------------------------------------------
  for (let n = 5; n <= 10; n++) {
    await test(`${n} players: 15 full games via the real Room API, no leaks, valid winner`, async () => {
      const outcomes = { nabab: 0, eic: 0 };
      for (let i = 0; i < 15; i++) {
        const winner = await playFullGame(n);
        outcomes[winner]++;
      }
    });
  }

  await test('forced-rejection path also reaches a valid, leak-free game over (5 players)', async () => {
    const winner = await playFullGame(5, { forceAllReject: true });
    assert.ok(winner === 'nabab' || winner === 'eic');
  });

  // -------------------------------------------------------------------------
  section('Disconnect resilience (a player leaving for good must not stall the room)');
  // -------------------------------------------------------------------------
  await test('a vote resolves once all CONNECTED players lock in, even if one never voted', async () => {
    const { room, players } = makeRoomWithPlayers(6);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));

    const generalId = room._currentGeneralId();
    const cfg = room.getStateFor(generalId).chapterConfig;
    const others = players.map((p) => p.id).filter((id) => id !== generalId);
    const team = [generalId, ...others.slice(0, cfg.size - 1)];
    room.proposeTeam(generalId, team);

    const voters = players.filter((p) => p.id !== players[5].id);
    room.handleDisconnect('socket-5'); // Player5 vanishes before voting
    voters.forEach((p) => room.submitVote(p.id, 'yes'));

    assert.strictEqual(room.phase, 'vote_reveal', 'should have resolved without Player5 too');
    await sleep(SETTLE_MS);
    assert.notStrictEqual(room.phase, 'vote_reveal');
  });

  await test('a battle resolves once all CONNECTED team members lock in banners', async () => {
    const { room, players } = makeRoomWithPlayers(6);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));

    const generalId = room._currentGeneralId();
    const cfg = room.getStateFor(generalId).chapterConfig;
    const others = players.map((p) => p.id).filter((id) => id !== generalId);
    const team = [generalId, ...others.slice(0, cfg.size - 1)];
    room.proposeTeam(generalId, team);
    await voteAndSettle(room, players, () => 'yes');
    assert.strictEqual(room.phase, 'battle');

    const teamIds = room.currentBattle.teamIds;
    const vanishingMember = teamIds[1];
    const vanishingSocket = [...room.players.values()].find((p) => p.id === vanishingMember).socketId;
    room.handleDisconnect(vanishingSocket);

    teamIds.filter((id) => id !== vanishingMember).forEach((id) => room.submitBanner(id, 'green'));

    assert.strictEqual(room.phase, 'battle_reveal', 'battle should resolve without the disconnected member');
    await sleep(SETTLE_MS);
    assert.notStrictEqual(room.phase, 'battle_reveal');
  });

  await test('a disconnected General is automatically skipped so proposals can continue', () => {
    const { room, players } = makeRoomWithPlayers(6);
    room.startGame(players[0].id);
    players.forEach((p) => room.acknowledgeRole(p.id));

    const generalId = room._currentGeneralId();
    const generalSocket = [...room.players.values()].find((p) => p.id === generalId).socketId;
    room.handleDisconnect(generalSocket);

    const newGeneralId = room._currentGeneralId();
    assert.notStrictEqual(newGeneralId, generalId, 'a disconnected General must be replaced');
    assert.strictEqual(room.players.get(newGeneralId).connected, true);

    const cfg = room.getStateFor(newGeneralId).chapterConfig;
    const rest = players.map((p) => p.id).filter((id) => id !== newGeneralId && id !== generalId);
    const proposal = room.proposeTeam(newGeneralId, [newGeneralId, ...rest.slice(0, cfg.size - 1)]);
    assert.ok(proposal.ok, proposal.error);
  });

  // ---------------------------------------------------------------------------
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
