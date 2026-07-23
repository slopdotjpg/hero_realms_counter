// ─────────────────────────────────────────────────────────────────────────
// RENDER/DISPATCH CONTRACT
//
// This is the interface engine.js expects a UI to implement. Any alternative
// UI can be built by importing engine.js and following this contract alone.
//
// CONSUMING STATE
//   engine.subscribe((state, action) => { render(state) })
//   engine.getState() returns the same shape synchronously (e.g. for initial render).
//
//   state shape:
//     {
//       phase:       'setup' | 'game',
//       playerCount: number,            // 2-6, drives the setup form only
//       players:     Player[],
//       focusedIdx:  number,            // meaningful during 'game' phase
//     }
//
//   Player shape:
//     {
//       name:            string,
//       hp:              number,        // current health
//       maxHp:           number,        // starting/max health, the heal cap
//       heroClass:       string | null, // e.g. 'Fighter'
//       heroClassColor:  string | null,
//       heroClassIcon:   string | null,
//       history:         Array<{ label: string, type: 'damage' | 'heal' }>, // newest first, max 20
//       prev:            { hp: number, history: Array<...> } | null,        // undo snapshot
//       pending:         number,        // uncommitted delta, unclamped until VALIDATE
//     }
//
// DISPATCHING ACTIONS
//   import { ACTIONS } from './engine.js'
//   dispatch({ type: ACTIONS.SET_PLAYER_COUNT, count })         // setup: choose 2-6 players
//   dispatch({ type: ACTIONS.START_GAME, players })             // players: Array<{ name, maxHp, heroClass, heroClassColor, heroClassIcon }>
//   dispatch({ type: ACTIONS.RESET_GAME })                      // "New Game": back to setup, keeps players/playerCount for prefill
//   dispatch({ type: ACTIONS.ADD_PENDING, idx, delta })         // accumulate an uncommitted HP delta for players[idx]
//   dispatch({ type: ACTIONS.CANCEL_PENDING, idx })             // discard players[idx]'s pending delta
//   dispatch({ type: ACTIONS.VALIDATE, idx })                   // commit players[idx]'s pending delta (clamped to [0, maxHp])
//   dispatch({ type: ACTIONS.UNDO, idx })                       // revert players[idx]'s last committed VALIDATE
//   dispatch({ type: ACTIONS.MOVE_FOCUS, delta })               // shift focusedIdx by delta, wrapping; delta is ±1 for Tab, or (targetIdx - focusedIdx) for a direct click
//
// SIDE EFFECTS THE UI OWNS
//   localStorage persistence — save { phase, playerCount, players, focusedIdx }
//     to localStorage on every subscribe callback where state.phase === 'game';
//     remove the saved key when the callback's action is ACTIONS.RESET_GAME.
//     On startup, read localStorage and pass the parsed value (or a fresh
//     initial state) into createGameEngine(initialState) — there is no
//     LOAD_STATE action, the engine just takes whatever initial state it's given.
//   Wake Lock API — request a screen wake lock on load and again whenever the
//     page becomes visible.
//   Keyboard shortcuts — Tab/Shift+Tab (MOVE_FOCUS ±1), ↑/↓ (ADD_PENDING ±1),
//     Shift+↑/↓ (ADD_PENDING ±5), Enter (VALIDATE), Esc (CANCEL_PENDING), all
//     scoped to the focused player and ignored while the setup screen is shown.
//   Window resize handling — recompute the players-grid column count and the
//     "compact" layout toggle from window.innerWidth on resize.
//   Any animation or theming — the focused-card scroll-into-view, the
//     focus badge, HP-based color thresholds (low/critical), and the
//     "☠ DEFEATED" state are all display-only derivations from `state`,
//     recomputed in render() and never stored.
// ─────────────────────────────────────────────────────────────────────────

import { ACTIONS, createInitialState, createGameEngine } from './engine.js';

const CLASSES = [
  { name: 'Cleric',  hp: 55, icon: '✝',  color: '#d4a820' },
  { name: 'Fighter', hp: 60, icon: '⚔',  color: '#c83030' },
  { name: 'Ranger',  hp: 58, icon: '🏹', color: '#3a8a3a' },
  { name: 'Thief',   hp: 52, icon: '🗡', color: '#8a4ab8' },
  { name: 'Wizard',  hp: 50, icon: '✦',  color: '#2a6ab8' },
];

const STORAGE_KEY = 'hero_realms_state';

const setupEl = document.getElementById('setup');
const gameEl = document.getElementById('game');
const countBtns = document.querySelectorAll('.count-btn');
const playerNamesDiv = document.getElementById('player-names');
const defaultHpInput = document.getElementById('start-health');
const gridEl = document.getElementById('players-grid');

// idx -> last-typed custom amount, preserved across re-renders (the grid is
// fully rebuilt on every dispatch, so this survives what index.html achieved
// by only ever patching the single card that changed).
const customInputs = {};

// ── Persistence (load) ──
function loadInitialState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialState();
    const s = JSON.parse(raw);
    if (!s.players?.length) return createInitialState();
    return { phase: 'game', playerCount: s.playerCount || 2, players: s.players, focusedIdx: s.focusedIdx || 0 };
  } catch (_) {
    return createInitialState();
  }
}

const engine = createGameEngine(loadInitialState());

// ── Persistence (save) + render ──
engine.subscribe((state, action) => {
  if (state.phase === 'game') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        playerCount: state.playerCount,
        players: state.players,
        focusedIdx: state.focusedIdx,
      }));
    } catch (_) {}
  }
  if (action.type === ACTIONS.RESET_GAME) {
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
  }

  render(state);

  if (action.type === ACTIONS.MOVE_FOCUS) {
    gridEl.querySelector(`[data-player-idx="${state.focusedIdx}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
});

// ── Setup screen ──
function renderNameInputs(n, players) {
  const defaultHp = Math.max(1, +defaultHpInput.value || 50);
  playerNamesDiv.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const block = document.createElement('div');
    block.className = 'player-block';
    block.dataset.playerIdx = i;

    const classBtnsHtml = CLASSES.map(c => `
      <button class="class-btn" data-hero-class="${c.name}" data-hp="${c.hp}" type="button">
        <span class="cls-icon">${c.icon}</span>
        <span class="cls-name">${c.name}</span>
      </button>
    `).join('');

    block.innerHTML = `
      <div class="player-name-row">
        <span>Player ${i + 1}</span>
        <input type="text" placeholder="Name" value="${escHtml(players[i]?.name || '')}" />
        <input type="number" class="per-player-hp" value="${players[i]?.maxHp || defaultHp}" min="1" max="999" title="Starting health" />
      </div>
      <div class="class-row">${classBtnsHtml}</div>
    `;

    // Class button click: set HP + active state
    block.querySelectorAll('.class-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        block.querySelectorAll('.class-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        block.querySelector('.per-player-hp').value = btn.dataset.hp;
      });
    });

    // Restore previously selected class (if coming back from game)
    const prevCls = players[i]?.heroClass;
    if (prevCls) {
      const prevBtn = block.querySelector(`.class-btn[data-hero-class="${prevCls}"]`);
      prevBtn?.classList.add('active');
    }

    playerNamesDiv.appendChild(block);
  }
}

defaultHpInput.addEventListener('input', () => {
  const val = Math.max(1, +defaultHpInput.value || 50);
  // Only update HP inputs that have no class selected
  playerNamesDiv.querySelectorAll('.player-block').forEach(block => {
    const hasClass = block.querySelector('.class-btn.active');
    if (!hasClass) block.querySelector('.per-player-hp').value = val;
  });
});

countBtns.forEach(b => b.addEventListener('click', () => {
  engine.dispatch({ type: ACTIONS.SET_PLAYER_COUNT, count: +b.dataset.n });
}));

document.getElementById('start-btn').addEventListener('click', () => {
  const blocks = playerNamesDiv.querySelectorAll('.player-block');
  const players = Array.from(blocks).map((block, i) => {
    const nameInp = block.querySelector('input[type="text"]');
    const hpInp = block.querySelector('.per-player-hp');
    const activeBtn = block.querySelector('.class-btn.active');
    const hp = Math.max(1, +hpInp.value || 50);
    const cls = activeBtn ? CLASSES.find(c => c.name === activeBtn.dataset.heroClass) : null;
    return {
      name: nameInp.value.trim() || `Player ${i + 1}`,
      maxHp: hp,
      heroClass: activeBtn?.dataset.heroClass || null,
      heroClassColor: cls?.color || null,
      heroClassIcon: cls?.icon || null,
    };
  });
  engine.dispatch({ type: ACTIONS.START_GAME, players });
});

document.getElementById('reset-btn').addEventListener('click', () => {
  engine.dispatch({ type: ACTIONS.RESET_GAME });
});

// ── Keyboard shortcuts ──
document.addEventListener('keydown', e => {
  const state = engine.getState();
  if (state.phase !== 'game') return;
  if (e.target.tagName === 'INPUT' && e.key !== 'Tab' && e.key !== 'Escape') return;

  switch (e.key) {
    case 'Tab':
      e.preventDefault();
      engine.dispatch({ type: ACTIONS.MOVE_FOCUS, delta: e.shiftKey ? -1 : 1 });
      break;
    case 'ArrowUp':
      e.preventDefault();
      engine.dispatch({ type: ACTIONS.ADD_PENDING, idx: state.focusedIdx, delta: e.shiftKey ? 5 : 1 });
      break;
    case 'ArrowDown':
      e.preventDefault();
      engine.dispatch({ type: ACTIONS.ADD_PENDING, idx: state.focusedIdx, delta: e.shiftKey ? -5 : -1 });
      break;
    case 'Enter':
      e.preventDefault();
      engine.dispatch({ type: ACTIONS.VALIDATE, idx: state.focusedIdx });
      break;
    case 'Escape':
      e.preventDefault();
      engine.dispatch({ type: ACTIONS.CANCEL_PENDING, idx: state.focusedIdx });
      break;
  }
});

// ── Render ──
function render(state) {
  if (state.phase === 'setup') {
    setupEl.style.display = 'block';
    gameEl.style.display = 'none';
    countBtns.forEach(b => b.classList.toggle('active', +b.dataset.n === state.playerCount));
    renderNameInputs(state.playerCount, state.players);
  } else {
    setupEl.style.display = 'none';
    gameEl.style.display = 'block';
    renderGame(state);
  }
}

function renderGame(state) {
  // preserve any typed-but-not-yet-applied custom amounts across the rebuild
  gridEl.querySelectorAll('.player-card').forEach(card => {
    const input = card.querySelector('.custom-input');
    if (input) customInputs[card.dataset.playerIdx] = input.value;
  });

  gridEl.innerHTML = '';
  const n = state.players.length;
  const w = window.innerWidth;

  let cols;
  if (w < 768) {
    cols = Math.min(n, 2);
  } else {
    cols = n <= 4 ? n : n <= 6 ? 3 : n;
  }

  gridEl.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  // compact on desktop for 4 players; compact on mobile whenever more than 1 player
  gridEl.classList.toggle('compact', (n === 4 && w >= 768) || (w < 768 && n >= 2));
  state.players.forEach((p, idx) => gridEl.appendChild(makeCard(p, idx, state.focusedIdx)));
}

window.addEventListener('resize', () => {
  const state = engine.getState();
  if (state.phase === 'game') renderGame(state);
});

function makeCard(p, idx, focusedIdx) {
  const isFocused = idx === focusedIdx;
  const card = document.createElement('div');
  card.className = 'player-card' + (p.hp <= 0 ? ' dead' : '') + (isFocused ? ' focused' : '');
  card.dataset.playerIdx = idx;

  const hpClass = p.hp <= 0 ? '' : p.hp <= p.maxHp * 0.25 ? 'critical' : p.hp <= p.maxHp * 0.5 ? 'low' : '';
  const projected = Math.min(p.maxHp, Math.max(0, p.hp + p.pending));

  const classBadgeHtml = p.heroClass
    ? `<div class="player-class-badge" style="color:${p.heroClassColor}">${p.heroClassIcon} ${p.heroClass}</div>`
    : '';

  let pendingHtml = '';
  if (p.pending !== 0) {
    const sign = p.pending > 0 ? `+${p.pending}` : `−${Math.abs(p.pending)}`;
    const cls  = p.pending < 0 ? 'negative' : 'positive';
    pendingHtml = `
      <div class="pending-row">
        <span class="pending-label">Pending</span>
        <span class="pending-delta ${cls}">${sign}</span>
        <span class="pending-arrow">→</span>
        <span class="pending-proj">${projected}</span>
      </div>
      <div class="action-row">
        <button class="validate-btn" data-action="validate">✓ Validate</button>
        <button class="cancel-pending-btn" data-action="cancel-pending">✗ Cancel</button>
      </div>`;
  }

  let undoHtml = '';
  if (p.prev !== null) {
    const delta = p.hp - p.prev.hp;
    const sign = delta >= 0 ? `+${delta}` : `−${Math.abs(delta)}`;
    undoHtml = `<button class="undo-btn" data-action="undo">↩ Undo ${sign}</button>`;
  }

  card.innerHTML = `
    ${isFocused ? '<span class="focus-badge">▶</span>' : ''}
    <div class="player-name">${escHtml(p.name)}</div>
    ${classBadgeHtml}
    <div class="health-value ${hpClass}">${p.hp}</div>
    <div class="ctrl-row">
      <button class="ctrl-btn btn-small minus" data-action="delta" data-delta="-5">−5</button>
      <button class="ctrl-btn btn-big   minus" data-action="delta" data-delta="-1">−</button>
      <button class="ctrl-btn btn-big   plus"  data-action="delta" data-delta="1">+</button>
      <button class="ctrl-btn btn-small plus"  data-action="delta" data-delta="5">+5</button>
    </div>
    <div class="custom-row">
      <button class="apply-minus" data-action="apply-minus">−</button>
      <input class="custom-input" type="number" value="${customInputs[idx] ?? 10}" min="1" placeholder="#" />
      <button class="apply-plus" data-action="apply-plus">+</button>
    </div>
    ${pendingHtml}
    ${undoHtml}
    <div class="history">${renderHistory(p.history)}</div>
  `;

  card.querySelectorAll('[data-action="delta"]').forEach(btn => {
    btn.addEventListener('click', () => engine.dispatch({ type: ACTIONS.ADD_PENDING, idx, delta: +btn.dataset.delta }));
  });

  const customInput = card.querySelector('.custom-input');
  card.querySelector('[data-action="apply-minus"]').addEventListener('click', () => {
    engine.dispatch({ type: ACTIONS.ADD_PENDING, idx, delta: -(Math.max(1, +customInput.value || 1)) });
  });
  card.querySelector('[data-action="apply-plus"]').addEventListener('click', () => {
    engine.dispatch({ type: ACTIONS.ADD_PENDING, idx, delta: +(Math.max(1, +customInput.value || 1)) });
  });

  card.querySelector('[data-action="validate"]')?.addEventListener('click', () => engine.dispatch({ type: ACTIONS.VALIDATE, idx }));
  card.querySelector('[data-action="cancel-pending"]')?.addEventListener('click', () => engine.dispatch({ type: ACTIONS.CANCEL_PENDING, idx }));
  card.querySelector('[data-action="undo"]')?.addEventListener('click', () => engine.dispatch({ type: ACTIONS.UNDO, idx }));

  card.addEventListener('click', () => {
    if (idx !== focusedIdx) engine.dispatch({ type: ACTIONS.MOVE_FOCUS, delta: idx - focusedIdx });
  });

  return card;
}

function renderHistory(hist) {
  if (!hist.length) return '<span>No changes yet</span>';
  return hist.map(h => `<div class="hist-entry ${h.type}">${h.label}</div>`).join('');
}

function escHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ── Wake Lock ──
let wakeLock = null;
async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch (_) {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') requestWakeLock();
});
requestWakeLock();

// ── Initial paint ──
render(engine.getState());
