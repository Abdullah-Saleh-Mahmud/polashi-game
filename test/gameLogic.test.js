'use strict';

/**
 * Plain-node test suite for gameLogic.js / gameData.js.
 * No test framework, no dependencies — run with: node test/gameLogic.test.js
 */

const assert = require('assert');
const gameData = require('../src/gameData');
const logic = require('../src/gameLogic');
const { CHARACTERS } = gameData;

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  - ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  - ${name}`);
    console.log(`        ${err.message}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

// ---------------------------------------------------------------------------
section('Character distribution table sanity (roster size === player count)');
// ---------------------------------------------------------------------------
for (let n = 5; n <= 10; n++) {
  test(`${n} players: nabab + eic roster length === ${n}`, () => {
    const total =
      gameData.NABAB_ROSTER_BY_COUNT[n].length + gameData.EIC_ROSTER_BY_COUNT[n].length;
    assert.strictEqual(total, n);
  });
}

test('mirmodon exists in every player count roster (it is always in play)', () => {
  for (let n = 5; n <= 10; n++) {
    assert.ok(gameData.NABAB_ROSTER_BY_COUNT[n].includes('mirmodon'), `n=${n}`);
  }
});

test('mirjafar exists in every player count roster (it is always in play)', () => {
  for (let n = 5; n <= 10; n++) {
    assert.ok(gameData.EIC_ROSTER_BY_COUNT[n].includes('mirjafar'), `n=${n}`);
  }
});

test('omichand only appears from 7 players up', () => {
  assert.ok(!gameData.EIC_ROSTER_BY_COUNT[5].includes('omichand'));
  assert.ok(!gameData.EIC_ROSTER_BY_COUNT[6].includes('omichand'));
  for (let n = 7; n <= 10; n++) {
    assert.ok(gameData.EIC_ROSTER_BY_COUNT[n].includes('omichand'), `n=${n}`);
  }
});

test('ghasetibegum only appears at 10 players', () => {
  for (let n = 5; n <= 9; n++) {
    assert.ok(!gameData.EIC_ROSTER_BY_COUNT[n].includes('ghasetibegum'), `n=${n}`);
  }
  assert.ok(gameData.EIC_ROSTER_BY_COUNT[10].includes('ghasetibegum'));
});

test('mohanlal only appears from 6 players up', () => {
  assert.ok(!gameData.NABAB_ROSTER_BY_COUNT[5].includes('mohanlal'));
  for (let n = 6; n <= 10; n++) {
    assert.ok(gameData.NABAB_ROSTER_BY_COUNT[n].includes('mohanlal'), `n=${n}`);
  }
});

test('every character key referenced in rosters exists in CHARACTERS', () => {
  for (let n = 5; n <= 10; n++) {
    [...gameData.NABAB_ROSTER_BY_COUNT[n], ...gameData.EIC_ROSTER_BY_COUNT[n]].forEach((c) => {
      assert.ok(gameData.CHARACTERS[c], `missing metadata for ${c}`);
    });
  }
});

// ---------------------------------------------------------------------------
section('shuffle() — crypto-backed, multi-pass');
// ---------------------------------------------------------------------------
test('shuffle always returns a valid permutation (same elements, same length)', () => {
  const input = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  for (let i = 0; i < 100; i++) {
    const out = logic.shuffle(input);
    assert.strictEqual(out.length, input.length);
    assert.deepStrictEqual([...out].sort((a, b) => a - b), input);
  }
});
test('shuffle does not mutate the original array', () => {
  const input = [1, 2, 3, 4, 5];
  const copy = [...input];
  logic.shuffle(input);
  assert.deepStrictEqual(input, copy);
});
test('shuffle produces varied orderings across calls (not always the same)', () => {
  const input = Array.from({ length: 8 }, (_, i) => i);
  const seen = new Set();
  for (let i = 0; i < 30; i++) {
    seen.add(logic.shuffle(input).join(','));
  }
  // With 8! possible orderings, 30 draws landing on the same one every time
  // would be astronomically unlikely — this just guards against a shuffle
  // that's silently a no-op or badly biased.
  assert.ok(seen.size > 5, `expected varied output, got only ${seen.size} distinct orderings in 30 tries`);
});

// ---------------------------------------------------------------------------
section('assignCharacters()');
// ---------------------------------------------------------------------------
for (let n = 5; n <= 10; n++) {
  test(`${n} players: 200 random assignments always valid`, () => {
    for (let trial = 0; trial < 200; trial++) {
      const ids = Array.from({ length: n }, (_, i) => `p${i}`);
      const assignments = logic.assignCharacters(ids, n);
      assert.strictEqual(assignments.length, n);
      const chars = assignments.map((a) => a.character);
      assert.strictEqual(new Set(chars).size, n, 'no duplicate characters');
      const expectedRoster = new Set([
        ...gameData.NABAB_ROSTER_BY_COUNT[n],
        ...gameData.EIC_ROSTER_BY_COUNT[n],
      ]);
      chars.forEach((c) => assert.ok(expectedRoster.has(c), `unexpected character ${c}`));
      const idsCovered = new Set(assignments.map((a) => a.playerId));
      assert.strictEqual(idsCovered.size, n);
    }
  });
}

// ---------------------------------------------------------------------------
section('computeSightInfo() — 5 players (all EIC see each other + Mir Modon)');
// ---------------------------------------------------------------------------
test('5p: EIC members see each other, Mir Modon sees all EIC, no ambiguity', () => {
  const ids = ['siraj_p', 'debusi_p', 'mirmodon_p', 'raidurlabh_p', 'mirjafar_p'];
  const assignments = [
    { playerId: 'siraj_p', character: 'siraj' },
    { playerId: 'debusi_p', character: 'debusi' },
    { playerId: 'mirmodon_p', character: 'mirmodon' },
    { playerId: 'raidurlabh_p', character: 'raidurlabh' },
    { playerId: 'mirjafar_p', character: 'mirjafar' },
  ];
  const sight = logic.computeSightInfo(5, assignments);
  assert.deepStrictEqual(
    new Set(sight['raidurlabh_p'].knownEvil),
    new Set(['mirjafar_p'])
  );
  assert.deepStrictEqual(
    new Set(sight['mirjafar_p'].knownEvil),
    new Set(['raidurlabh_p'])
  );
  assert.deepStrictEqual(
    new Set(sight['mirmodon_p'].knownEvil),
    new Set(['raidurlabh_p', 'mirjafar_p'])
  );
  assert.strictEqual(sight['mirmodon_p'].ambiguousPair, null);
  // Non-special players learn nothing
  assert.strictEqual(sight['siraj_p'].knownEvil.length, 0);
  assert.strictEqual(sight['debusi_p'].knownEvil.length, 0);
});

// ---------------------------------------------------------------------------
section('computeSightInfo() — 6 players (adds unambiguous Mohan Lal -> Mir Modon)');
// ---------------------------------------------------------------------------
test('6p: Mohan Lal sees Mir Modon unambiguously', () => {
  const assignments = [
    { playerId: 'siraj_p', character: 'siraj' },
    { playerId: 'debusi_p', character: 'debusi' },
    { playerId: 'mohanlal_p', character: 'mohanlal' },
    { playerId: 'mirmodon_p', character: 'mirmodon' },
    { playerId: 'raidurlabh_p', character: 'raidurlabh' },
    { playerId: 'mirjafar_p', character: 'mirjafar' },
  ];
  const sight = logic.computeSightInfo(6, assignments);
  assert.strictEqual(sight['mohanlal_p'].seesMirModon, 'mirmodon_p');
  assert.strictEqual(sight['mohanlal_p'].ambiguousPair, null);
  assert.deepStrictEqual(new Set(sight['mirmodon_p'].knownEvil), new Set(['raidurlabh_p', 'mirjafar_p']));
});

// ---------------------------------------------------------------------------
section('computeSightInfo() — 7-9 players (Omichand isolated, Rai Durlabh hidden from Mir Modon)');
// ---------------------------------------------------------------------------
[7, 8, 9].forEach((n) => {
  test(`${n}p: Omichand is isolated one-directionally — others identify Omichand specifically, Omichand sees no one back`, () => {
    const baseNabab = gameData.NABAB_ROSTER_BY_COUNT[n];
    const assignments = [
      ...baseNabab.map((c, i) => ({ playerId: `${c}_p`, character: c })),
      { playerId: 'raidurlabh_p', character: 'raidurlabh' },
      { playerId: 'omichand_p', character: 'omichand' },
      { playerId: 'mirjafar_p', character: 'mirjafar' },
    ];
    const sight = logic.computeSightInfo(n, assignments);
    assert.strictEqual(sight['omichand_p'].knownEvil.length, 0, 'Omichand sees no one');
    assert.ok(
      sight['raidurlabh_p'].knownEvil.includes('omichand_p'),
      'Rai Durlabh CAN identify Omichand'
    );
    assert.ok(
      sight['mirjafar_p'].knownEvil.includes('omichand_p'),
      'Mir Jafar CAN identify Omichand'
    );
    assert.strictEqual(
      sight['raidurlabh_p'].knownOmichandId,
      'omichand_p',
      'Rai Durlabh should specifically know which of their knownEvil is Omichand'
    );
    assert.strictEqual(sight['mirjafar_p'].knownOmichandId, 'omichand_p');
    assert.ok(
      sight['raidurlabh_p'].knownEvil.includes('mirjafar_p'),
      'Rai Durlabh still sees Mir Jafar'
    );
  });

  test(`${n}p: Mir Modon sees Omichand + Mir Jafar but NOT Rai Durlabh, and does NOT know that player is specifically Omichand`, () => {
    const baseNabab = gameData.NABAB_ROSTER_BY_COUNT[n];
    const assignments = [
      ...baseNabab.map((c) => ({ playerId: `${c}_p`, character: c })),
      { playerId: 'raidurlabh_p', character: 'raidurlabh' },
      { playerId: 'omichand_p', character: 'omichand' },
      { playerId: 'mirjafar_p', character: 'mirjafar' },
    ];
    const sight = logic.computeSightInfo(n, assignments);
    const known = new Set(sight['mirmodon_p'].knownEvil);
    assert.ok(known.has('omichand_p'), "Mir Modon still knows that player is EIC");
    assert.ok(known.has('mirjafar_p'));
    assert.ok(!known.has('raidurlabh_p'), 'Rai Durlabh must be hidden from Mir Modon at 7+ players');
    assert.strictEqual(
      sight['mirmodon_p'].knownOmichandId,
      null,
      'Mir Modon must NOT know that player is specifically Omichand'
    );
  });

  test(`${n}p: Mohan Lal sees Mir Modon unambiguously (no Ghaseti Begum yet)`, () => {
    const baseNabab = gameData.NABAB_ROSTER_BY_COUNT[n];
    const assignments = [
      ...baseNabab.map((c) => ({ playerId: `${c}_p`, character: c })),
      { playerId: 'raidurlabh_p', character: 'raidurlabh' },
      { playerId: 'omichand_p', character: 'omichand' },
      { playerId: 'mirjafar_p', character: 'mirjafar' },
    ];
    const sight = logic.computeSightInfo(n, assignments);
    assert.strictEqual(sight['mohanlal_p'].seesMirModon, 'mirmodon_p');
    assert.strictEqual(sight['mohanlal_p'].ambiguousPair, null);
  });
});

// ---------------------------------------------------------------------------
section('computeSightInfo() — 10 players (Ghaseti Begum joins EIC + Percival-style ambiguity)');
// ---------------------------------------------------------------------------
test('10p: Ghaseti Begum is isolated like Omichand, and is visible to Mir Modon', () => {
  const assignments = [
    { playerId: 'siraj_p', character: 'siraj' },
    { playerId: 'debusi_p', character: 'debusi' },
    { playerId: 'sentfre_p', character: 'sentfre' },
    { playerId: 'mohanlal_p', character: 'mohanlal' },
    { playerId: 'lutfunnesa_p', character: 'lutfunnesa' },
    { playerId: 'mirmodon_p', character: 'mirmodon' },
    { playerId: 'raidurlabh_p', character: 'raidurlabh' },
    { playerId: 'omichand_p', character: 'omichand' },
    { playerId: 'ghasetibegum_p', character: 'ghasetibegum' },
    { playerId: 'mirjafar_p', character: 'mirjafar' },
  ];
  const sight = logic.computeSightInfo(10, assignments);

  // Rai Durlabh & Mir Jafar & Ghaseti Begum see each other; Omichand can be
  // specifically identified by all three, but doesn't see any of them back.
  assert.ok(sight['raidurlabh_p'].knownEvil.includes('ghasetibegum_p'));
  assert.ok(sight['ghasetibegum_p'].knownEvil.includes('mirjafar_p'));
  assert.strictEqual(sight['omichand_p'].knownEvil.length, 0);
  assert.ok(sight['raidurlabh_p'].knownEvil.includes('omichand_p'));
  assert.strictEqual(sight['raidurlabh_p'].knownOmichandId, 'omichand_p');
  assert.strictEqual(sight['ghasetibegum_p'].knownOmichandId, 'omichand_p');
  assert.strictEqual(sight['mirjafar_p'].knownOmichandId, 'omichand_p');

  // Mir Modon sees Omichand + Ghaseti Begum + Mir Jafar, not Rai Durlabh —
  // but doesn't know which of them is specifically Omichand.
  const known = new Set(sight['mirmodon_p'].knownEvil);
  assert.ok(known.has('omichand_p'));
  assert.ok(known.has('ghasetibegum_p'));
  assert.ok(known.has('mirjafar_p'));
  assert.ok(!known.has('raidurlabh_p'));
  assert.strictEqual(sight['mirmodon_p'].knownOmichandId, null);

  // Mohan Lal gets the AMBIGUOUS pair, not a direct answer
  assert.strictEqual(sight['mohanlal_p'].seesMirModon, undefined);
  assert.ok(Array.isArray(sight['mohanlal_p'].ambiguousPair));
  assert.strictEqual(sight['mohanlal_p'].ambiguousPair.length, 2);
  assert.deepStrictEqual(
    new Set(sight['mohanlal_p'].ambiguousPair),
    new Set(['mirmodon_p', 'ghasetibegum_p'])
  );
});

// ---------------------------------------------------------------------------
section('getChapterConfig() — full table check against the rules doc');
// ---------------------------------------------------------------------------
const EXPECTED_TEAM_SIZES = {
  5: [2, 3, 2, 3, 3],
  6: [2, 3, 4, 3, 4],
  7: [2, 3, 3, 4, 4],
  8: [3, 4, 4, 5, 5],
  9: [3, 4, 4, 5, 5],
  10: [3, 4, 4, 5, 5],
};
const EXPECTED_SPECIAL = { 5: [], 6: [], 7: [4], 8: [4], 9: [4], 10: [4] };

for (let n = 5; n <= 10; n++) {
  for (let ch = 1; ch <= 5; ch++) {
    test(`chapter config: ${n} players, chapter ${ch}`, () => {
      const cfg = logic.getChapterConfig(n, ch);
      assert.strictEqual(cfg.size, EXPECTED_TEAM_SIZES[n][ch - 1]);
      assert.strictEqual(cfg.requiresTwoRedForEIC, EXPECTED_SPECIAL[n].includes(ch));
    });
  }
}

// ---------------------------------------------------------------------------
section('resolveVotes()');
// ---------------------------------------------------------------------------
test('simple majority yes passes', () => {
  const r = logic.resolveVotes({ a: 'yes', b: 'yes', c: 'no' });
  assert.strictEqual(r.approved, true);
});
test('simple majority no fails', () => {
  const r = logic.resolveVotes({ a: 'yes', b: 'no', c: 'no' });
  assert.strictEqual(r.approved, false);
});
test('even split (tie) counts as rejected', () => {
  const r = logic.resolveVotes({ a: 'yes', b: 'yes', c: 'no', d: 'no' });
  assert.strictEqual(r.approved, false);
  assert.strictEqual(r.yes, 2);
  assert.strictEqual(r.no, 2);
});
test('unanimous yes passes', () => {
  const r = logic.resolveVotes({ a: 'yes', b: 'yes' });
  assert.strictEqual(r.approved, true);
});

// ---------------------------------------------------------------------------
section('resolveBattle()');
// ---------------------------------------------------------------------------
test('all green -> nabab wins (normal chapter)', () => {
  const r = logic.resolveBattle({ a: 'green', b: 'green', c: 'green' }, false);
  assert.strictEqual(r.winner, 'nabab');
});
test('one red -> eic wins (normal chapter)', () => {
  const r = logic.resolveBattle({ a: 'green', b: 'red', c: 'green' }, false);
  assert.strictEqual(r.winner, 'eic');
});
test('special chapter: one red is NOT enough, nabab wins', () => {
  const r = logic.resolveBattle({ a: 'green', b: 'red', c: 'green' }, true);
  assert.strictEqual(r.winner, 'nabab');
});
test('special chapter: two reds -> eic wins', () => {
  const r = logic.resolveBattle({ a: 'red', b: 'red', c: 'green' }, true);
  assert.strictEqual(r.winner, 'eic');
});

// ---------------------------------------------------------------------------
section('getMapGridPosition()');
// ---------------------------------------------------------------------------
test('grid matches described layout: [1,2,5] on top, [3,4] below', () => {
  assert.deepStrictEqual(logic.getMapGridPosition(1), { row: 1, col: 1 });
  assert.deepStrictEqual(logic.getMapGridPosition(2), { row: 1, col: 2 });
  assert.deepStrictEqual(logic.getMapGridPosition(5), { row: 1, col: 3 });
  assert.deepStrictEqual(logic.getMapGridPosition(3), { row: 2, col: 1 });
  assert.deepStrictEqual(logic.getMapGridPosition(4), { row: 2, col: 2 });
});

// ---------------------------------------------------------------------------
section('assassin phase');
// ---------------------------------------------------------------------------
test('getNababPlayerIds returns exactly the nabab-aligned players', () => {
  const assignments = [
    { playerId: 'p1', character: 'siraj' },
    { playerId: 'p2', character: 'mirmodon' },
    { playerId: 'p3', character: 'raidurlabh' },
    { playerId: 'p4', character: 'omichand' },
    { playerId: 'p5', character: 'mirjafar' },
  ];
  const naboIds = logic.getNababPlayerIds(assignments);
  assert.deepStrictEqual(new Set(naboIds), new Set(['p1', 'p2']));
});
test('picking Mir Modon flips the result to EIC', () => {
  const assignments = [
    { playerId: 'p1', character: 'siraj' },
    { playerId: 'p2', character: 'mirmodon' },
  ];
  const r = logic.resolveAssassinPick('p2', assignments);
  assert.strictEqual(r.winner, 'eic');
  assert.strictEqual(r.correct, true);
});
test('picking anyone else keeps Nabab win', () => {
  const assignments = [
    { playerId: 'p1', character: 'siraj' },
    { playerId: 'p2', character: 'mirmodon' },
  ];
  const r = logic.resolveAssassinPick('p1', assignments);
  assert.strictEqual(r.winner, 'nabab');
  assert.strictEqual(r.correct, false);
});

// ---------------------------------------------------------------------------
section('checkChapterWinner() / hasReachedMaxRejections()');
// ---------------------------------------------------------------------------
test('nabab wins at 3', () => {
  assert.strictEqual(logic.checkChapterWinner({ nabab: 3, eic: 1 }), 'nabab');
});
test('eic wins at 3', () => {
  assert.strictEqual(logic.checkChapterWinner({ nabab: 1, eic: 3 }), 'eic');
});
test('no winner yet', () => {
  assert.strictEqual(logic.checkChapterWinner({ nabab: 2, eic: 2 }), null);
});
test('3 consecutive rejections triggers auto loss', () => {
  assert.strictEqual(logic.hasReachedMaxRejections(3), true);
  assert.strictEqual(logic.hasReachedMaxRejections(2), false);
});

// ---------------------------------------------------------------------------
section('FULL RANDOM GAME SIMULATION (end-to-end, no sockets — pure logic loop)');
// ---------------------------------------------------------------------------
/**
 * Simulates an entire game using only gameLogic functions, with random
 * decisions at every choice point, and asserts it always terminates cleanly
 * with exactly one winner. This is the closest thing to an integration test
 * we can run without a browser/socket stack.
 */
function simulateOneGame(playerCount) {
  const playerIds = Array.from({ length: playerCount }, (_, i) => `player${i}`);
  const assignments = logic.assignCharacters(playerIds, playerCount);
  const sight = logic.computeSightInfo(playerCount, assignments);
  assert.strictEqual(Object.keys(sight).length, playerCount);

  const { seatingOrder } = logic.createSeating(playerIds);
  let generalIdx = Math.floor(Math.random() * seatingOrder.length);

  const chapterWins = { nabab: 0, eic: 0 };
  let chapter = 1;
  let safetyCounter = 0;

  while (chapter <= 5) {
    safetyCounter++;
    if (safetyCounter > 500) throw new Error('Simulation did not terminate — possible infinite loop');

    const cfg = logic.getChapterConfig(playerCount, chapter);
    let consecutiveRejections = 0;
    let battleHappened = false;

    while (!battleHappened) {
      safetyCounter++;
      if (safetyCounter > 500) throw new Error('Simulation did not terminate — possible infinite loop');

      // General proposes a random team of the right size.
      const general = seatingOrder[generalIdx];
      const others = playerIds.filter((p) => p !== general);
      const teamRest = logic.shuffle(others).slice(0, cfg.size - 1);
      const team = logic.shuffle([general, ...teamRest]);
      assert.strictEqual(new Set(team).size, cfg.size);

      // Everyone votes randomly.
      const votes = {};
      playerIds.forEach((p) => {
        votes[p] = Math.random() < 0.5 ? 'yes' : 'no';
      });
      const voteResult = logic.resolveVotes(votes);

      if (voteResult.approved) {
        battleHappened = true;
        const banners = {};
        team.forEach((p) => {
          const character = assignments.find((a) => a.playerId === p).character;
          const side = CHARACTERS[character].side;
          // A rational Nabab player never plays red against their own team;
          // only an EIC player has any reason to. This mirrors how the real
          // game is actually played (both banners are always offered to
          // every team member — nothing mechanically stops a Nabab player
          // from picking red — but no rational Nabab player would).
          banners[p] = side === 'nabab' ? 'green' : (Math.random() < 0.5 ? 'red' : 'green');
        });
        const battleResult = logic.resolveBattle(banners, cfg.requiresTwoRedForEIC);
        chapterWins[battleResult.winner]++;
      } else {
        consecutiveRejections++;
        if (logic.hasReachedMaxRejections(consecutiveRejections)) {
          chapterWins.eic++; // auto-loss for Nabab per the rules
          battleHappened = true; // exit inner loop; chapter is over
        } else {
          generalIdx = logic.nextGeneralIndex(seatingOrder, generalIdx);
        }
      }
    }

    const winner = logic.checkChapterWinner(chapterWins);
    if (winner) {
      if (winner === 'eic') {
        return { finalWinner: 'eic', reason: 'battles', chapter };
      }
      // Nabab hit 3 — assassin phase.
      const mirjafarId = logic.findPlayerIdByCharacter(assignments, 'mirjafar');
      assert.ok(mirjafarId, 'mirjafar must exist in every game');
      const nababIds = logic.getNababPlayerIds(assignments);
      assert.ok(nababIds.length > 0);
      const guess = nababIds[Math.floor(Math.random() * nababIds.length)];
      const assassinResult = logic.resolveAssassinPick(guess, assignments);
      return { finalWinner: assassinResult.winner, reason: 'assassin', chapter };
    }

    // Move to next chapter; General rotation continues seamlessly.
    generalIdx = logic.nextGeneralIndex(seatingOrder, generalIdx);
    chapter++;
  }

  throw new Error('Game reached chapter 6 without a winner — should be mathematically impossible');
}

for (let n = 5; n <= 10; n++) {
  test(`${n} players: 300 full random games always terminate with a valid winner`, () => {
    const outcomes = { nabab: 0, eic: 0 };
    for (let trial = 0; trial < 300; trial++) {
      const result = simulateOneGame(n);
      assert.ok(result.finalWinner === 'nabab' || result.finalWinner === 'eic');
      outcomes[result.finalWinner]++;
    }
    // Sanity: with random play, neither side should be winning literally 0%
    // or 100% of the time across 300 trials (would indicate a logic bug).
    assert.ok(outcomes.nabab > 0, 'nabab never won in 300 trials — suspicious');
    assert.ok(outcomes.eic > 0, 'eic never won in 300 trials — suspicious');
  });
}

// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
