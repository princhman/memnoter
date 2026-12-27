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
    const position = new Map(items.map((item, index) => [item.key, index]));
    // Leaving items, by the position of the item that stays ahead of them.
    const leaving = new Map<number, Present<T>[]>();
    let after = -1;
    for (const old of state.shown) {
      const at = position.get(old.key);
      if (at !== undefined) after = at;
      else leaving.set(after, [...leaving.get(after) ?? [], { ...old, leaving: true }]);
    }
    const shown: Present<T>[] = [...leaving.get(-1) ?? []];
    items.forEach((item, index) => {
      shown.push({ ...item, entering: previous.get(item.key)?.entering ?? true, leaving: false });
      for (const old of leaving.get(index) ?? []) shown.push(old);
    });
    setState({ items, shown });
  }
  const remove = useCallback((key: string) => {
    setState(current => ({ ...current, shown: current.shown.filter(item => item.key !== key || !item.leaving) }));
  }, []);
  return [state.shown, remove] as const;
}
