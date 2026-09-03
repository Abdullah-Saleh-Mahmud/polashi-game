'use strict';

/* =========================================================================
   পলাশী (Polashi) — client app
   Single-file, no build step. Server pushes a full sanitized state snapshot
   after every action; this file's job is just: keep `state`, and re-render
   whatever the current phase needs.
   ========================================================================= */

const socket = io();

let state = null; // latest snapshot from the server
let myId = null;
let roleOverlayUserClosed = false; // don't force-reopen once the player has dismissed it post-reveal
let logDrawerOpen = false;
let announcementQueue = [];
let announcementTimer = null;
let lastMapPlacementCount = 0;
let lastPhase = null;

// ---------------------------------------------------------------------------
// DOM shortcuts
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const screens = {
  landing: $('screen-landing'),
  lobby: $('screen-lobby'),
  game: $('screen-game'),
  gameover: $('screen-gameover'),
};

function showScreen(name) {
  Object.entries(screens).forEach(([key, el]) => {
    el.classList.toggle('active', key === name);
  });
}

function toast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  $('toast-container').appendChild(el);
  setTimeout(() => el.remove(), 3300);
}

// ---------------------------------------------------------------------------
// Session persistence (so a page refresh / dropped connection can resume)
// ---------------------------------------------------------------------------
function saveSession(code, playerId, sessionToken) {
  try {
    localStorage.setItem('polashi_session', JSON.stringify({ code, playerId, sessionToken }));
  } catch (e) {
    /* ignore - private browsing etc. */
  }
}
function loadSession() {
  try {
    const raw = localStorage.getItem('polashi_session');
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}
function clearSession() {
  try {
    localStorage.removeItem('polashi_session');
  } catch (e) {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function nameOf(id) {
  if (!state) return '';
  const p = state.players.find((pl) => pl.id === id);
  return p ? p.name : '(unknown)';
}
function playerById(id) {
  return state.players.find((pl) => pl.id === id);
}
function isHostMe() {
  return state && state.hostId === myId;
}

// ---------------------------------------------------------------------------
// Landing screen
// ---------------------------------------------------------------------------
(function initLanding() {
  const params = new URLSearchParams(window.location.search);
  const roomParam = params.get('room');
  if (roomParam) {
    $('join-code').value = roomParam.toUpperCase();
    $('join-name').focus();
  }

  $('btn-create-room').addEventListener('click', () => {
    const name = $('create-name').value.trim();
    if (!name) {
      $('landing-error').textContent = 'Enter a name first.';
      return;
    }
    socket.emit('create_room', { name });
  });

  $('btn-join-room').addEventListener('click', () => {
    const code = $('join-code').value.trim().toUpperCase();
    const name = $('join-name').value.trim();
    if (!code || !name) {
      $('landing-error').textContent = 'Enter both a room code and a name.';
      return;
    }
    socket.emit('join_room', { code, name });
  });

  [$('create-name')].forEach((el) =>
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('btn-create-room').click();
    })
  );
  [$('join-code'), $('join-name')].forEach((el) =>
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('btn-join-room').click();
    })
  );
})();

$('btn-copy-link').addEventListener('click', async () => {
  const url = `${window.location.origin}${window.location.pathname}?room=${state.code}`;
  try {
    await navigator.clipboard.writeText(url);
    toast('Invite link copied!');
  } catch (e) {
    window.prompt('Copy this link:', url);
  }
});

$('btn-start-game').addEventListener('click', () => socket.emit('start_game', {}));
$('btn-play-again').addEventListener('click', () => socket.emit('play_again', {}));

$('btn-toggle-role').addEventListener('click', () => {
  roleOverlayUserClosed = false;
  openRoleOverlay();
});

$('log-drawer-handle').addEventListener('click', () => {
  logDrawerOpen = !logDrawerOpen;
  $('log-drawer').classList.toggle('open', logDrawerOpen);
  $('log-drawer-handle').textContent = logDrawerOpen ? 'Table log ▴' : 'Table log ▾';
});

$('btn-special-round-ok').addEventListener('click', () => {
  $('special-round-overlay').classList.remove('open');
});

// ---------------------------------------------------------------------------
// Socket events
// ---------------------------------------------------------------------------
socket.on('connect', () => {
  const saved = loadSession();
  if (saved && saved.code && saved.playerId && saved.sessionToken) {
    socket.emit('rejoin', saved);
  }
});

socket.on('joined', ({ code, playerId, sessionToken }) => {
  myId = playerId;
  saveSession(code, playerId, sessionToken);
});

socket.on('rejoin_failed', () => {
  clearSession();
  toast("Couldn't rejoin that game — it may have ended.");
});

socket.on('kicked', ({ message }) => {
  clearSession();
  state = null;
  showScreen('landing');
  $('landing-error').textContent = message || 'The host removed you from the room.';
});

socket.on('error_message', ({ message }) => toast(message));

socket.on('state', (newState) => {
  const prev = state;
  state = newState;
  myId = state.you.id;

  if (prev && prev.log) {
    queueNewAnnouncements(prev.log, state.log);
  } else if (state.log && state.log.length) {
    queueNewAnnouncements([], state.log);
  }

  const newMapCount = Object.keys(state.mapPlacements).length;
  if (prev && newMapCount > lastMapPlacementCount) {
    const newChapters = Object.keys(state.mapPlacements)
      .map(Number)
      .filter((ch) => !prev.mapPlacements[ch]);
    if (newChapters.length) {
      const ch = newChapters[newChapters.length - 1];
      showChapterResultOverlay(ch, state.mapPlacements[ch]);
    }
  }
  lastMapPlacementCount = newMapCount;

  render();
});

// ---------------------------------------------------------------------------
// Announcement ticker (cycles through table-log messages one at a time)
// ---------------------------------------------------------------------------
function queueNewAnnouncements(prevLog, newLog) {
  const prevLen = prevLog ? prevLog.length : 0;
  const newOnes = newLog.slice(prevLen);
  if (!newOnes.length) return;
  announcementQueue.push(...newOnes.map((l) => l.message));
  if (!announcementTimer) tickAnnouncements();
}
function tickAnnouncements() {
  const el = $('announcement-line');
  if (!announcementQueue.length) {
    announcementTimer = null;
    return;
  }
  const msg = announcementQueue.shift();
  el.textContent = msg;
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  announcementTimer = setTimeout(tickAnnouncements, 1800);
}

// ---------------------------------------------------------------------------
// Main render dispatch
// ---------------------------------------------------------------------------
function render() {
  if (!state) return;

  if (state.phase === 'lobby') {
    showScreen('lobby');
    renderLobby();
    lastAnnouncedSpecialRoundChapter = null; // fresh game (or replay) — allow re-announcing
  } else if (state.phase === 'gameover') {
    showScreen('gameover');
    renderGameOver();
  } else {
    showScreen('game');
    renderGame();
  }

  lastPhase = state.phase;
}

// ---------------------------------------------------------------------------
// Lobby
// ---------------------------------------------------------------------------
function renderLobby() {
  $('lobby-code').textContent = state.code;
  $('lobby-count').textContent = `(${state.players.length}/${state.maxPlayers})`;

  const iAmHost = isHostMe();
  $('lobby-players').innerHTML = state.players
    .map(
      (p) => `
      <li class="${p.connected ? '' : 'is-disconnected'}">
        <span class="status-dot"></span>
        <span>${escapeHtml(p.name)}</span>
        ${p.isHost ? '<span class="host-tag">Host</span>' : ''}
        ${iAmHost && !p.isHost ? `<button class="lobby-remove-btn" data-id="${p.id}" aria-label="Remove player">✕</button>` : ''}
      </li>`
    )
    .join('');

  $('lobby-players').querySelectorAll('.lobby-remove-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.id;
      const name = nameOf(targetId);
      if (window.confirm(`Remove ${name} from the room?`)) {
        socket.emit('remove_player', { targetId });
      }
    });
  });

  const startBtn = $('btn-start-game');
  const waitMsg = $('lobby-wait-msg');
  if (isHostMe()) {
    const n = state.players.length;
    const ok = n >= state.minPlayers && n <= state.maxPlayers;
    startBtn.style.display = '';
    startBtn.disabled = !ok;
    waitMsg.style.display = ok ? 'none' : 'block';
    waitMsg.textContent =
      n < state.minPlayers
        ? `Need at least ${state.minPlayers} players (${state.minPlayers - n} more to go).`
        : `Too many players (max ${state.maxPlayers}).`;
  } else {
    startBtn.style.display = 'none';
    waitMsg.style.display = 'block';
    waitMsg.textContent = 'Waiting for the host to start the game…';
  }
}

// ---------------------------------------------------------------------------
// Game screen — top-level
// ---------------------------------------------------------------------------
function renderGame() {
  $('topbar-chapter').textContent = `${state.chapter} / ${state.totalChapters}`;
  $('score-nabab').textContent = state.chapterWins.nabab;
  $('score-eic').textContent = state.chapterWins.eic;

  renderMapGrid();
  renderSeats();
  renderCenterPanel();
  renderRoleOverlayAuto();
  renderSpecialRoundAnnouncement();
  renderLog();
}

let lastAnnouncedSpecialRoundChapter = null;
function renderSpecialRoundAnnouncement() {
  const isSpecial = state.chapterConfig && state.chapterConfig.requiresTwoRedForEIC;
  if (state.phase === 'propose' && isSpecial && lastAnnouncedSpecialRoundChapter !== state.chapter) {
    lastAnnouncedSpecialRoundChapter = state.chapter;
    $('special-round-chapter').textContent = state.chapter;
    $('special-round-overlay').classList.add('open');
  }
}

function renderMapGrid() {
  document.querySelectorAll('.map-slot').forEach((slot) => {
    const ch = slot.dataset.chapter;
    const winner = state.mapPlacements[ch];
    const wasFilled = slot.classList.contains('filled');
    slot.classList.remove('won-nabab', 'won-eic', 'just-placed');
    slot.style.backgroundImage = '';
    if (winner) {
      slot.classList.add('filled', winner === 'green' ? 'won-nabab' : 'won-eic');
      slot.style.backgroundImage = `url('assets/map_${ch}_${winner}.png')`;
      if (!wasFilled) {
        // Small pop-in the first time this chapter's map card appears.
        requestAnimationFrame(() => slot.classList.add('just-placed'));
      }
    }
  });
}

function renderLog() {
  $('log-list').innerHTML = state.log
    .slice()
    .reverse()
    .map((l) => `<li class="log-${l.type}">${escapeHtml(l.message)}</li>`)
    .join('');
}

// ---------------------------------------------------------------------------
// Seats laid out around the table
// ---------------------------------------------------------------------------
function renderSeats() {
  const layer = $('seats-layer');
  layer.innerHTML = '';
  const players = state.players;
  const n = players.length;

  let teamIds = [];
  let lockedIds = [];
  if ((state.phase === 'vote' || state.phase === 'vote_reveal') && state.proposal) {
    teamIds = state.proposal.teamIds;
    lockedIds = state.proposal.lockedIn;
  } else if ((state.phase === 'battle' || state.phase === 'battle_reveal') && state.battle) {
    teamIds = state.battle.teamIds;
    lockedIds = state.battle.lockedIn;
  }
  const showingVoteCards = state.phase === 'vote_reveal' && state.proposal && state.proposal.revealed;

  // Horseshoe arc across the top and sides, open at the bottom, so the
  // bottom sheet always has a clear runway and never fights seats for space.
  const gapDeg = 80;
  const arcSpan = ((360 - gapDeg) * Math.PI) / 180;
  const arcStart = -Math.PI / 2 - arcSpan / 2;
  const cx = 50;
  const cy = 38;
  const rx = 42;
  const ry = 32;

  players.forEach((p, i) => {
    const angle = n > 1 ? arcStart + (arcSpan * i) / (n - 1) : -Math.PI / 2;
    const x = cx + rx * Math.cos(angle);
    const y = cy + ry * Math.sin(angle);

    const seat = document.createElement('div');
    seat.className = 'seat';
    if (p.id === state.generalId) seat.classList.add('is-general');
    if (!p.connected) seat.classList.add('is-disconnected');
    if (teamIds.includes(p.id)) seat.classList.add('is-on-team');
    if (p.id === myId) seat.classList.add('is-me');
    seat.style.left = `${x}%`;
    seat.style.top = `${y}%`;

    const initial = p.name.trim().charAt(0).toUpperCase() || '?';
    const isLocked = lockedIds.includes(p.id);
    const lockImg = state.phase === 'vote' ? 'voteback.png' : 'bannerback.png';

    // The vote reveal is the one moment every player's card is shown, face-up,
    // right at their seat — matching "the voting card will be shown" in front
    // of each player. Banner colors are never shown at a seat: that reveal is
    // deliberately anonymous and happens as a shuffled row in the panel below.
    let cardOverlay = '';
    if (showingVoteCards && state.proposal.votes[p.id]) {
      const voteImg = state.proposal.votes[p.id] === 'yes' ? 'yes.png' : 'no.png';
      cardOverlay = `<div class="seat__vote-card" style="background-image:url('assets/${voteImg}')"></div>`;
    } else if (isLocked && state.phase !== 'vote_reveal' && state.phase !== 'battle_reveal') {
      cardOverlay = `<div class="seat__lock" style="background-image:url('assets/${lockImg}')"></div>`;
    }

    seat.innerHTML = `
      <div class="seat__badge-row">
        <span>${escapeHtml(initial)}</span>
        ${cardOverlay}
        ${p.id === state.generalId ? `<img class="seat__general-icon" src="assets/general.png" alt="General" />` : ''}
        ${teamIds.includes(p.id) ? `<img class="seat__battlecard-icon" src="assets/battle_card.png" alt="On the battle team" />` : ''}
      </div>
      <div class="seat__name">${escapeHtml(p.name)}${p.id === myId ? ' (you)' : ''}</div>
      ${p.id === state.generalId ? '<div class="seat__tag">General</div>' : ''}
    `;
    layer.appendChild(seat);
  });
}

// ---------------------------------------------------------------------------
// Center panel — one function per phase
// ---------------------------------------------------------------------------
function renderCenterPanel() {
  const el = $('center-panel');
  switch (state.phase) {
    case 'reveal':
      el.innerHTML = `<div class="waiting-msg">Check your role card — tap "My role" up top if it's not showing.</div>`;
      break;
    case 'propose':
      renderProposePanel(el);
      break;
    case 'vote':
      renderVotePanel(el);
      break;
    case 'vote_reveal':
      renderVoteRevealPanel(el);
      break;
    case 'battle':
      renderBattlePanel(el);
      break;
    case 'battle_reveal':
      renderBattleRevealPanel(el);
      break;
    case 'assassin':
      renderAssassinPanel(el);
      break;
    default:
      el.innerHTML = '';
  }
}

let selectedTeam = new Set();
function renderProposePanel(el) {
  const cfg = state.chapterConfig;
  const isMeGeneral = state.generalId === myId;

  if (!isMeGeneral) {
    el.innerHTML = `
      <h3>Choosing the battle team</h3>
      <p class="desc">${escapeHtml(nameOf(state.generalId))} is the General and is picking ${cfg.size} player${cfg.size > 1 ? 's' : ''} for the battle.</p>
      <div class="waiting-msg">Waiting…</div>`;
    return;
  }

  el.innerHTML = `
    <h3>Choose your team</h3>
    <p class="desc">Pick exactly ${cfg.size} player${cfg.size > 1 ? 's' : ''} for the battle (you may include yourself).</p>
    <p class="pick-count"><span id="pick-count-val">${selectedTeam.size}</span> / ${cfg.size} selected</p>
    <ul class="pick-list" id="propose-pick-list">
      ${state.players
        .map(
          (p) => `
        <li data-id="${p.id}" class="${selectedTeam.has(p.id) ? 'selected' : ''}">
          <input type="checkbox" ${selectedTeam.has(p.id) ? 'checked' : ''} />
          <span>${escapeHtml(p.name)}${p.id === myId ? ' (you)' : ''}</span>
        </li>`
        )
        .join('')}
    </ul>
    <button class="btn btn--primary btn--large" id="btn-confirm-team" ${selectedTeam.size === cfg.size ? '' : 'disabled'}>
      Send to vote
    </button>
  `;

  el.querySelectorAll('#propose-pick-list li').forEach((li) => {
    li.addEventListener('click', () => {
      const id = li.dataset.id;
      if (selectedTeam.has(id)) {
        selectedTeam.delete(id);
      } else if (selectedTeam.size < cfg.size) {
        selectedTeam.add(id);
      }
      renderProposePanel(el);
    });
  });

  const confirmBtn = $('btn-confirm-team');
  if (confirmBtn) {
    confirmBtn.addEventListener('click', () => {
      socket.emit('propose_team', { teamIds: [...selectedTeam] });
      selectedTeam = new Set();
    });
  }
}

function renderVotePanel(el) {
  const p = state.proposal;
  const teamNames = p.teamIds.map(nameOf).join(', ');

  let body = `<p class="desc">Proposed for battle: <strong>${escapeHtml(teamNames)}</strong></p>`;

  if (p.myVote) {
    const lockedNames = p.lockedIn.map(nameOf).join(', ') || 'no one yet';
    body += `
      <div class="waiting-msg">You voted <strong>${p.myVote === 'yes' ? 'Yes' : 'No'}</strong>. Waiting on everyone to lock in…</div>
      <p class="desc">Locked in so far: ${escapeHtml(lockedNames)}</p>
    `;
  } else {
    body += `
      <div class="card-choice-row">
        <div class="card-choice" data-vote="yes" style="background-image:url('assets/yes.png')"></div>
        <div class="card-choice" data-vote="no" style="background-image:url('assets/no.png')"></div>
      </div>
      <button class="btn btn--primary btn--large" id="btn-lock-vote" disabled>Lock in vote</button>
    `;
  }

  el.innerHTML = `<h3>Election</h3>${body}`;

  if (!p.myVote) {
    let chosen = null;
    el.querySelectorAll('.card-choice').forEach((card) => {
      card.addEventListener('click', () => {
        chosen = card.dataset.vote;
        el.querySelectorAll('.card-choice').forEach((c) => c.classList.remove('selected'));
        card.classList.add('selected');
        $('btn-lock-vote').disabled = false;
      });
    });
    $('btn-lock-vote').addEventListener('click', () => {
      if (!chosen) return;
      socket.emit('submit_vote', { vote: chosen });
    });
  }
}

function renderVoteRevealPanel(el) {
  const p = state.proposal;
  const teamNames = p.teamIds.map(nameOf).join(', ');

  el.innerHTML = `
    <h3>Election result</h3>
    <p class="desc">Proposed for battle: <strong>${escapeHtml(teamNames)}</strong></p>
    <div class="result-tally"><span class="yes-count">${p.tally.yes}</span> : <span class="no-count">${p.tally.no}</span></div>
    <ul class="vote-reveal-list">
      ${state.players
        .map((pl) => {
          const v = p.votes[pl.id];
          return `<li><span>${escapeHtml(pl.name)}</span><span class="${v === 'yes' ? 'vote-yes' : 'vote-no'}">${v === 'yes' ? 'Yes' : 'No'}</span></li>`;
        })
        .join('')}
    </ul>
    <p class="desc">${p.approved ? 'Approved — the battle will take place.' : 'Rejected.'}</p>
    <div class="reveal-countdown"><div class="reveal-countdown__bar" id="vote-reveal-bar"></div></div>
  `;

  startCountdownBar('vote-reveal-bar', p.revealStartedAt, state.timing.voteRevealMs);
}

function renderBattlePanel(el) {
  const b = state.battle;
  const onTeam = b.teamIds.includes(myId);
  const teamNames = b.teamIds.map(nameOf).join(', ');

  let recap = '';
  if (state.proposal && state.proposal.revealed) {
    recap = `<p class="desc">Vote passed ${state.proposal.tally.yes}-${state.proposal.tally.no}.</p>`;
  }

  let body = `${recap}<p class="desc">On the battlefield: <strong>${escapeHtml(teamNames)}</strong></p>`;

  if (!onTeam) {
    const lockedNames = b.lockedIn.map(nameOf).join(', ') || 'no one yet';
    body += `<div class="waiting-msg">The battle team is deciding…</div><p class="desc">Locked in: ${escapeHtml(lockedNames)}</p>`;
  } else if (b.myChoice) {
    body += `<div class="waiting-msg">You chose your banner. Waiting on the rest of the team…</div>`;
  } else {
    body += `
      <div class="card-choice-row">
        <div class="card-choice" data-color="green" style="background-image:url('assets/green_banner.png')"></div>
        <div class="card-choice" data-color="red" style="background-image:url('assets/red_banner.png')"></div>
      </div>
      <button class="btn btn--primary btn--large" id="btn-lock-banner" disabled>Lock in banner</button>
    `;
  }

  el.innerHTML = `<h3>Battle</h3>${body}`;

  if (onTeam && !b.myChoice) {
    let chosen = null;
    el.querySelectorAll('.card-choice').forEach((card) => {
      card.addEventListener('click', () => {
        chosen = card.dataset.color;
        el.querySelectorAll('.card-choice').forEach((c) => c.classList.remove('selected'));
        card.classList.add('selected');
        $('btn-lock-banner').disabled = false;
      });
    });
    $('btn-lock-banner').addEventListener('click', () => {
      if (!chosen) return;
      socket.emit('submit_banner', { color: chosen });
    });
  }
}

function renderBattleRevealPanel(el) {
  const b = state.battle;
  const cfg = state.chapterConfig;

  const cardsHtml = b.shuffledColors
    .map((color) => `<div class="banner-reveal-card" style="background-image:url('assets/${color}_banner.png')"></div>`)
    .join('');

  el.innerHTML = `
    <h3>Battle result</h3>
    <p class="desc">The banners are shuffled and revealed — anonymously, no one knows who played which one.</p>
    <div class="banner-reveal-row">${cardsHtml}</div>
    <div class="result-tally"><span class="green-count">${b.tally.green}</span> : <span class="red-count">${b.tally.red}</span></div>
    ${cfg && cfg.requiresTwoRedForEIC ? '<p class="desc">This chapter needed 2 red banners for the EIC to win.</p>' : ''}
    <div class="reveal-countdown"><div class="reveal-countdown__bar" id="battle-reveal-bar"></div></div>
  `;

  startCountdownBar('battle-reveal-bar', b.revealStartedAt, state.timing.battleRevealMs);
}

let selectedAssassinTarget = null;
function renderAssassinPanel(el) {
  const a = state.assassin;
  if (myId === a.mirjafarId && !a.picked) {
    selectedAssassinTarget = selectedAssassinTarget || null;
    el.innerHTML = `
      <h3>মীর জাফর's choice</h3>
      <p class="desc">নবাব পক্ষ reached 3 victories. If you can find মীর মদন among them, ইস্ট ইন্ডিয়া কোম্পানী wins instead. Choose wisely — one guess only.</p>
      <ul class="pick-list" id="assassin-pick-list">
        ${a.candidates
          .map(
            (c) => `<li data-id="${c.id}" class="${selectedAssassinTarget === c.id ? 'selected' : ''}">
              <input type="radio" name="assassin" ${selectedAssassinTarget === c.id ? 'checked' : ''} />
              <span>${escapeHtml(c.name)}</span>
            </li>`
          )
          .join('')}
      </ul>
      <button class="btn btn--secondary btn--large" id="btn-confirm-assassin" ${selectedAssassinTarget ? '' : 'disabled'}>
        Reveal
      </button>
    `;
    el.querySelectorAll('#assassin-pick-list li').forEach((li) => {
      li.addEventListener('click', () => {
        selectedAssassinTarget = li.dataset.id;
        renderAssassinPanel(el);
      });
    });
    const btn = $('btn-confirm-assassin');
    if (btn) {
      btn.addEventListener('click', () => {
        socket.emit('submit_assassin_pick', { targetId: selectedAssassinTarget });
        selectedAssassinTarget = null;
      });
    }
  } else {
    el.innerHTML = `
      <h3>মীর জাফর's choice</h3>
      <p class="desc">${escapeHtml(a.mirjafarName)} is মীর জাফর and is deciding who মীর মদন is…</p>
      <div class="waiting-msg">Waiting…</div>
    `;
  }
}

// ---------------------------------------------------------------------------
// Role overlay
// ---------------------------------------------------------------------------
function renderRoleOverlayAuto() {
  if (state.phase === 'reveal' && !roleOverlayUserClosed) {
    openRoleOverlay();
  }
  if (state.phase !== 'reveal') {
    // Auto-close once the reveal phase has passed, unless the player reopened it manually.
    if ($('role-overlay').dataset.autoOpened === '1') {
      closeRoleOverlay();
    }
  }
}

function openRoleOverlay() {
  const overlay = $('role-overlay');
  const content = $('role-card-content');
  const you = state.you;

  if (!you.characterInfo) {
    content.innerHTML = `<div class="waiting-msg">Your character hasn't been dealt yet.</div>`;
    overlay.classList.add('open');
    return;
  }

  const sideLabel = you.characterInfo.side === 'nabab' ? 'নবাব পক্ষ' : 'ইস্ট ইন্ডিয়া কোম্পানী';
  const sideClass = you.characterInfo.side === 'nabab' ? 'side-nabab' : 'side-eic';

  let sightHtml = '';
  const sight = you.sight;
  if (sight) {
    if (sight.ambiguousPair && sight.ambiguousPair.length === 2) {
      const [a, b] = sight.ambiguousPair.map(nameOf);
      sightHtml = `<strong>${escapeHtml(a)}</strong> and <strong>${escapeHtml(b)}</strong> — one of them is মীর মদন, but you can't tell which.`;
    } else if (sight.seesMirModon) {
      sightHtml = `<strong>${escapeHtml(nameOf(sight.seesMirModon))}</strong> is মীর মদন.`;
    } else if (sight.knownEvil && sight.knownEvil.length) {
      const parts = sight.knownEvil.map((id) => {
        const label = `<strong>${escapeHtml(nameOf(id))}</strong>`;
        return id === sight.knownOmichandId ? `${label} <span class="sight-tag">(উমিচাঁদ)</span>` : label;
      });
      sightHtml = `${parts.join(', ')} ${sight.knownEvil.length > 1 ? 'serve' : 'serves'} ইস্ট ইন্ডিয়া কোম্পানী.`;
    }
  }
  if (!sightHtml) {
    sightHtml =
      you.characterInfo.side === 'eic'
        ? "You don't know who your fellow EIC conspirators are — watch votes and battles closely."
        : 'You have no special knowledge this game. Vote and watch closely.';
  }

  const showReadyButton = state.phase === 'reveal' && !state.players.find((p) => p.id === myId).hasAcked;
  const waitingOnOthers =
    state.phase === 'reveal' && state.players.find((p) => p.id === myId).hasAcked
      ? `<p class="panel-hint">Waiting on: ${escapeHtml(
          state.players
            .filter((p) => !p.hasAcked)
            .map((p) => p.name)
            .join(', ') || '—'
        )}</p>`
      : '';

  content.innerHTML = `
    <div class="role-card__image" style="background-image:url('${you.characterInfo.image}')"></div>
    <div class="role-card__name">${escapeHtml(you.characterInfo.name)}</div>
    <div class="role-card__side ${sideClass}">${sideLabel}</div>
    <div class="role-card__sight">${sightHtml}</div>
    ${
      showReadyButton
        ? `<button class="btn btn--primary btn--large" id="btn-role-ready">I'm ready</button>`
        : `<button class="btn btn--ghost btn--large" id="btn-role-close">Close</button>`
    }
    ${waitingOnOthers}
  `;

  overlay.classList.add('open');
  overlay.dataset.autoOpened = '1';

  const readyBtn = $('btn-role-ready');
  if (readyBtn) readyBtn.addEventListener('click', () => socket.emit('acknowledge_role', {}));
  const closeBtn = $('btn-role-close');
  if (closeBtn)
    closeBtn.addEventListener('click', () => {
      roleOverlayUserClosed = true;
      closeRoleOverlay();
    });
}
function closeRoleOverlay() {
  $('role-overlay').classList.remove('open');
  $('role-overlay').dataset.autoOpened = '0';
}

// ---------------------------------------------------------------------------
// Chapter result overlay
// ---------------------------------------------------------------------------
function showChapterResultOverlay(chapterNumber, color) {
  const overlay = $('chapter-result-overlay');
  $('chapter-result-map').style.backgroundImage = `url('assets/map_${chapterNumber}_${color}.png')`;
  $('chapter-result-text').textContent =
    color === 'green' ? 'এই অধ্যায়ে নবাবপক্ষের জয়' : 'এই অধ্যায়ে ইস্ট ইন্ডিয়া কোম্পানীর জয়';
  overlay.classList.remove('show');
  void overlay.offsetWidth;
  overlay.classList.add('show');
}

// ---------------------------------------------------------------------------
// Game over
// ---------------------------------------------------------------------------
function renderGameOver() {
  const won = state.finalResult.winner;
  const banner = $('gameover-banner');
  banner.className = `gameover-banner ${won === 'nabab' ? 'win-nabab' : 'win-eic'}`;
  $('gameover-title').textContent = won === 'nabab' ? 'নবাবপক্ষের জয়' : 'ইস্ট ইন্ডিয়া কোম্পানীর জয়';

  let subtitle = '';
  if (state.finalResult.reason === 'chapters') {
    subtitle = 'ইস্ট ইন্ডিয়া কোম্পানী won 3 chapters.';
  } else if (state.finalResult.reason === 'assassin') {
    subtitle =
      won === 'eic'
        ? 'মীর জাফর correctly identified মীর মদন.'
        : "মীর জাফর's guess was wrong — নবাবপক্ষ holds the day.";
  } else {
    subtitle = 'নবাবপক্ষ won 3 chapters.';
  }
  $('gameover-subtitle').textContent = subtitle;

  $('reveal-grid').innerHTML = state.finalResult.reveal
    .map(
      (r) => `
    <div class="reveal-item">
      <div class="reveal-item__image" style="background-image:url('${r.characterInfo.image}')"></div>
      <div class="reveal-item__player">${escapeHtml(r.name)}</div>
      <div class="reveal-item__char">${escapeHtml(r.characterInfo.name)}</div>
    </div>`
    )
    .join('');

  const playAgainBtn = $('btn-play-again');
  const waitMsg = $('gameover-wait-msg');
  if (isHostMe()) {
    playAgainBtn.style.display = '';
    waitMsg.style.display = 'none';
  } else {
    playAgainBtn.style.display = 'none';
    waitMsg.style.display = 'block';
  }

  if (lastPhase !== 'gameover') {
    launchFirecrackers(won === 'nabab' ? '#5c8a52' : '#a83341');
  }
}

function launchFirecrackers(color) {
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.inset = '0';
  container.style.pointerEvents = 'none';
  container.style.zIndex = '80';
  document.body.appendChild(container);

  for (let i = 0; i < 60; i++) {
    const p = document.createElement('div');
    p.className = 'firecracker';
    const angle = Math.random() * Math.PI * 2;
    const dist = 120 + Math.random() * 260;
    p.style.setProperty('--fx', `${Math.cos(angle) * dist}px`);
    p.style.setProperty('--fy', `${Math.sin(angle) * dist}px`);
    p.style.background = color;
    p.style.left = `${40 + Math.random() * 20}%`;
    p.style.top = `${35 + Math.random() * 20}%`;
    p.style.animationDelay = `${Math.random() * 300}ms`;
    container.appendChild(p);
  }
  setTimeout(() => container.remove(), 1600);
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------
function startCountdownBar(elementId, revealStartedAt, durationMs) {
  const bar = $(elementId);
  if (!bar || !revealStartedAt) return;
  const elapsed = Date.now() - revealStartedAt;
  const remaining = Math.max(200, durationMs - elapsed);
  const remainingPct = Math.max(0, Math.min(100, (remaining / durationMs) * 100));
  bar.style.transitionDuration = '0ms';
  bar.style.width = `${remainingPct}%`;
  // Force a reflow so the browser registers the starting width, then let the
  // transition carry it down to 0 over the actual remaining time.
  void bar.offsetWidth;
  requestAnimationFrame(() => {
    bar.style.transitionDuration = `${remaining}ms`;
    bar.style.width = '0%';
  });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
