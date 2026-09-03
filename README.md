# পলাশী (Polashi)

An online hidden-role game for 5–10 players, based on the Battle of Plassey (1757).
নবাব পক্ষ (Nabab) vs. ইস্ট ইন্ডিয়া কোম্পানী (EIC) — five chapters, secret characters,
a General who proposes battle teams, table-wide votes, and a final মীর জাফর
twist if Nabab wins first.

Built as a real-time multiplayer web app: Node.js + Express + Socket.IO on the
backend, plain HTML/CSS/JS on the frontend (no build step, no framework).
The interface is a bright, glossy mobile-card-game look (rounded everything,
3D-pressed buttons, a bottom action sheet, seats arranged in a horseshoe),
designed portrait-first for phones and scaling up for desktop.

---

## 1. Install Node.js (one-time)

You need **Node.js 18 or newer**. Check what you have:

```bash
node -v
```

If that fails or shows something older than v18, get it from
[nodejs.org](https://nodejs.org) (the "LTS" installer is fine) and re-check.

## 2. Unzip the project and install dependencies

```bash
cd polashi-game
npm install
```

This downloads two packages: `express` (web server) and `socket.io` (real-time
communication). It needs internet access; it'll take a few seconds.

## 3. Run it

```bash
npm start
```

You should see:

```
পলাশী (Polashi) server running: http://localhost:3000
```

Open **http://localhost:3000** in your browser. To sanity-check the whole flow
solo, open it in 5 browser tabs (or a couple of them in incognito windows),
create a room in one tab, and join with the others using the room code.

Run `npm test` any time to re-run the automated rules checks (character
distribction, mission sizes, vote/battle resolution, full simulated games,
etc.) — everything in `test/` runs with zero extra setup.

---

## 4. Playing with friends over the internet

The game only needs **one person (the host) to run the server** — everyone
else just opens a link in their browser. Pick whichever of these three fits:

### Option A — Everyone's in the same house / same Wi-Fi

Simplest option, zero setup. Run `npm start`, then find your computer's local
IP address (`ipconfig` on Windows, `ifconfig` or `ip addr` on Mac/Linux — look
for something like `192.168.1.23`). Friends on the same Wi-Fi open
`http://192.168.1.23:3000` (your actual IP, same port). Nothing to install,
nothing to deploy.

### Option B — Remote friends, just for tonight (no account needed)

This gives you a temporary public link for a single session, using
[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/)
— free, no signup, no bandwidth limit, and no 2-hour cutoff (unlike ngrok's
current free tier, which was cut down to short timed sessions in 2026).

1. Install `cloudflared`:
   - **Mac**: `brew install cloudflare/cloudflare/cloudflared`
   - **Windows**: `winget install Cloudflare.cloudflared`
   - **Linux (Debian/Ubuntu)**:
     ```bash
     wget https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
     sudo dpkg -i cloudflared-linux-amd64.deb
     ```
2. In one terminal, start the game server: `npm start` (leave it running)
3. In a second terminal, run:
   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```
4. It'll print a `https://random-words.trycloudflare.com` URL — share that
   link (or `?room=CODE` appended to it, see below) with your friends.
5. When you're done for the night, close both terminals.

### Option C — A permanent link you can reuse (proper deploy)

If you want a link that's always available without your computer running,
deploy it to a host that supports WebSockets:

**[Render](https://render.com)** currently offers this for free with no credit
card typically required:
1. Push this project to a GitHub repo (Render deploys from Git).
2. On Render: **New → Web Service**, connect the repo.
3. Build command: `npm install`. Start command: `npm start`.
4. Deploy. You'll get a `https://your-app-name.onrender.com` URL.

Two things worth knowing about Render's free tier specifically: a service
spins down after **15 minutes with no traffic at all** and takes about a
minute to spin back up on the next visit — but as long as at least one
player's tab stays open, Socket.IO's own background heartbeat counts as
traffic, so an active game won't get interrupted. It's only a fully-empty,
untouched room that would eventually idle out (harmless — the room's data
just resets, same as restarting the server yourself). Also, since all game
state lives in memory (see "Known limitations" below), every redeploy clears
any rooms in progress.

Railway is a reasonable alternative if you'd rather use that, with a similar
setup (connect repo, it auto-detects `npm start`); its free allowance is
smaller and time-limited rather than indefinite.

### Sharing a room specifically (any option above)

Once someone creates a room, the lobby screen has a **"Copy invite link"**
button — it copies a link like `.../?room=ABCDE` that pre-fills the room code
for whoever opens it, so friends just need to type their name. Before the
game starts, the host also sees a small ✕ next to every other name in the
lobby, to remove someone who joined by mistake, took the wrong seat, etc.

---

## 5. Project structure

```
polashi-game/
├── server.js              # Express + Socket.IO wiring — the entry point
├── src/
│   ├── gameData.js         # Every table from the rules: rosters, mission
│   │                       #   sizes, special chapters, map layout
│   ├── gameLogic.js         # Pure rule functions (no I/O) — character
│   │                       #   assignment, sight rules, vote/battle
│   │                       #   resolution, win checks, assassin phase
│   ├── Room.js              # One game session's state machine
│   └── RoomManager.js       # Creates/looks up rooms by code
├── public/
│   ├── index.html
│   ├── css/style.css
│   ├── js/app.js           # All client-side logic (single file, no build)
│   └── assets/             # Every image from Polashi.zip, renamed to
│                           #   plain ASCII filenames (see note below)
└── test/
    ├── gameLogic.test.js    # Unit tests + 1,800 simulated random games
    └── room.test.js         # Integration tests against the real session
                             #   state machine, including info-leak checks
```

## 6. How the rules were interpreted

The source PDF's Bengali text came through OCR quite garbled in several
places (e.g. "নোে সসরাজ-উদ-বদৌলা" for "নবাব সিরাজ-উদ-দৌলা", "কেবুসি" for a name
I could only recover correctly from the actual image filenames in the zip).
Where the prose was ambiguous, I cross-checked against:
- the actual filenames inside `Polashi.zip` (ground truth for names/spelling)
- the mission-size table, which — once decoded — turned out to match the
  well-known social-deduction game **Avalon/The Resistance** mission-size
  table exactly for every player count. That gave me a reliable way to
  resolve a few genuinely ambiguous rules by checking which reading matched
  the underlying design the table was clearly built from:
  - **General rotation**: only the very first General is random; after that,
    rotation continues in one fixed direction (on a rejected proposal *and*
    across chapter boundaries), rather than re-randomizing each chapter.
  - **Map layout**: chapters 1, 2, 5 sit in a top row and 3, 4 in the row
    below (matches the "beside/below" wording literally).
  - **মীর জাফর's candidate list**: authoritative, not just "whoever Mir Jafar
    already suspects" — this matters because at 7+ players, Mir Jafar
    doesn't automatically know that উমিচাঁদ (or ঘষেটি বেগম at 10 players) is
    on EIC's side either.
  - **A tie in voting** (only possible with an even player count) counts as
    rejected — "yes" needs a strict majority, not just a plurality.

If any of these read differently than you intended, `src/gameData.js` and
`src/gameLogic.js` are where to make changes — they're isolated from the
networking code specifically so rule tweaks don't require touching anything
else in the game.

## 7. Known limitations (things I'd build next)

- **No persistent database** — all rooms live in memory, so restarting the
  server (or a redeploy) clears any game in progress. Fine for a casual game
  night; would need a database (e.g. Redis) to survive restarts.
- **A player who disconnects and never returns** won't block votes or
  battles forever (the game resolves based on whoever's still connected, and
  a disconnected General is automatically skipped). The host can remove
  someone outright from the lobby before the game starts (a ✕ next to their
  name); there's no equivalent "kick mid-game" — once characters are dealt,
  removing a player would unbalance the roster, so that's intentionally not
  supported.
- **No spectator mode** and no in-game text chat — voice call alongside the
  browser tab is the assumption.
- **No accessibility pass beyond basics** (keyboard focus states, alt text on
  a few icons) — screen-reader support for a game this visual would need
  dedicated work.

## 8. Customizing

- **Swap art**: replace files under `public/assets/` (keep the same
  filenames, or update the paths in `src/gameData.js` / `public/js/app.js`).
- **Change team colors/fonts**: the CSS custom properties at the top of
  `public/css/style.css` (`--nabab-green`, `--eic-red`, `--gold`, etc.)
  control the whole palette from one place.
- **Rebalance rosters or mission sizes**: edit the tables in
  `src/gameData.js` — `npm test` will immediately tell you if a change
  breaks the internal consistency checks (e.g. roster size not matching
  player count).
- **Reveal pacing**: `VOTE_REVEAL_MS` and `BATTLE_REVEAL_MS` in
  `src/gameData.js` control how long the vote reveal (10s) and the
  anonymous banner reveal (10s) hold on screen before the game moves on —
  change either freely.
