import { useCallback, useState } from "react";

export type Present<T> = T & { entering: boolean; leaving: boolean };

// Keeps a removed item in its place, marked as leaving, until its animation
// reports back through `remove`. Items added after the first render enter.
export function usePresence<T extends { key: string }>(items: T[]) {
  const [state, setState] = useState(() => ({
    items, shown: items.map((item): Present<T> => ({ ...item, entering: false, leaving: false })),
  }));
  if (state.items !== items) {
    const previous = new Map(state.shown.map(item => [item.key, item]));
    const kept = new Set(items.map(item => item.key));
    const shown = items.map((item): Present<T> => ({ ...item, entering: previous.get(item.key)?.entering ?? true, leaving: false }));
    let after = -1;
    for (const old of state.shown) {
      const at = shown.findIndex(item => item.key === old.key);
      if (at !== -1) after = at;
      else if (!kept.has(old.key)) shown.splice(++after, 0, { ...old, leaving: true });
    }
    setState({ items, shown });
  }
  const remove = useCallback((key: string) => {
    setState(current => ({ ...current, shown: current.shown.filter(item => item.key !== key || !item.leaving) }));
  }, []);
  return [state.shown, remove] as const;
}
