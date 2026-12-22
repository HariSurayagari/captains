import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadGroup } from "@t3tools/contracts";
import { create } from "zustand";

import { threadKeyOf } from "./captains.logic";

type Thread = EnvironmentThreadShell;

interface Move {
  readonly group?: ThreadGroup | null;
  readonly pinnedAt?: string | null;
}

/**
 * Moves the server has not confirmed yet. The sidebar draws them at once, so a dropped row lands
 * where it was dropped instead of jumping back for a round trip.
 */
const usePendingMoves = create<{ moves: ReadonlyMap<string, Move> }>(() => ({ moves: new Map() }));

// The command can answer before the thread update arrives.
const SETTLE_MS = 1500;

function write(key: string, move: Move | null) {
  usePendingMoves.setState(({ moves }) => {
    const next = new Map(moves);
    if (move === null) next.delete(key);
    else next.set(key, { ...next.get(key), ...move });
    return { moves: next };
  });
}

/** Shows `move` on a thread now. Call the result with how the command ended. */
export function showMove(thread: Thread, move: Move): (landed: boolean) => void {
  const key = threadKeyOf(thread);
  write(key, move);
  const shown = usePendingMoves.getState().moves.get(key);
  return (landed) => {
    const clear = () => {
      // A later move of the same thread replaced this one and clears itself.
      if (usePendingMoves.getState().moves.get(key) === shown) write(key, null);
    };
    if (landed) setTimeout(clear, SETTLE_MS);
    else clear();
  };
}

export function useWithPendingMoves(threads: ReadonlyArray<Thread>): ReadonlyArray<Thread> {
  const moves = usePendingMoves((state) => state.moves);
  if (moves.size === 0) return threads;
  return threads.map((thread) => {
    const move = moves.get(threadKeyOf(thread));
    return move ? { ...thread, ...move } : thread;
  });
}
