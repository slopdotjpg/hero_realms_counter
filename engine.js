// Pure game-state logic for the Hero Realms health counter.
// No DOM access, no localStorage, no side effects at module load time.
// See counter.js for the render/dispatch contract a UI implements on top of this module.

export const ACTIONS = {
  SET_PLAYER_COUNT: 'SET_PLAYER_COUNT',
  START_GAME: 'START_GAME',
  RESET_GAME: 'RESET_GAME',
  ADD_PENDING: 'ADD_PENDING',
  CANCEL_PENDING: 'CANCEL_PENDING',
  VALIDATE: 'VALIDATE',
  UNDO: 'UNDO',
  MOVE_FOCUS: 'MOVE_FOCUS',
};

export function createInitialState() {
  return { phase: 'setup', playerCount: 2, players: [], focusedIdx: 0 };
}

function updatePlayer(state, idx, fn) {
  return {
    ...state,
    players: state.players.map((p, i) => (i === idx ? fn(p) : p)),
  };
}

export function reduce(state, action) {
  switch (action.type) {
    case ACTIONS.SET_PLAYER_COUNT:
      return { ...state, playerCount: action.count };

    case ACTIONS.START_GAME:
      return {
        ...state,
        phase: 'game',
        focusedIdx: 0,
        players: action.players.map(p => ({
          name: p.name,
          hp: p.maxHp,
          maxHp: p.maxHp,
          heroClass: p.heroClass ?? null,
          heroClassColor: p.heroClassColor ?? null,
          heroClassIcon: p.heroClassIcon ?? null,
          history: [],
          prev: null,
          pending: 0,
        })),
      };

    // Deliberately keeps players/playerCount/focusedIdx untouched so the setup
    // form can prefill from the previous game.
    case ACTIONS.RESET_GAME:
      return { ...state, phase: 'setup' };

    case ACTIONS.ADD_PENDING:
      return updatePlayer(state, action.idx, p => ({ ...p, pending: p.pending + action.delta }));

    case ACTIONS.CANCEL_PENDING:
      return updatePlayer(state, action.idx, p => ({ ...p, pending: 0 }));

    case ACTIONS.VALIDATE:
      return updatePlayer(state, action.idx, p => {
        if (p.pending === 0) return p;

        const next = Math.min(p.maxHp, Math.max(0, p.hp + p.pending));
        const actual = next - p.hp;

        if (actual === 0) return { ...p, hp: next, pending: 0, prev: null };

        const label = actual < 0 ? `−${Math.abs(actual)} → ${next}` : `+${actual} → ${next}`;
        const history = [{ label, type: actual < 0 ? 'damage' : 'heal' }, ...p.history];
        if (history.length > 20) history.pop();

        return { ...p, hp: next, pending: 0, prev: { hp: p.hp, history: p.history }, history };
      });

    case ACTIONS.UNDO:
      return updatePlayer(state, action.idx, p => {
        if (!p.prev) return p;
        return { ...p, hp: p.prev.hp, history: p.prev.history, prev: null };
      });

    case ACTIONS.MOVE_FOCUS: {
      const n = state.players.length;
      return { ...state, focusedIdx: ((state.focusedIdx + action.delta) % n + n) % n };
    }

    default:
      return state;
  }
}

export function createGameEngine(initialState) {
  let state = initialState;
  const listeners = new Set();

  function dispatch(action) {
    state = reduce(state, action);
    listeners.forEach(fn => fn(state, action));
    return state;
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function getState() {
    return state;
  }

  return { dispatch, subscribe, getState };
}
