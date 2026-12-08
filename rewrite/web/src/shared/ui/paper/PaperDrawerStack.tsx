import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

type Entry = { id: string; parentId: string | null };
type DrawerStack = {
  entries: Entry[];
  register: (id: string, parentId: string | null) => () => void;
};

const StackContext = createContext<DrawerStack | null>(null);
export const ParentDrawerContext = createContext<string | null>(null);

/** One navigation history for drawers, including drawers rendered as siblings. */
export function PaperDrawerStackProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const register = useCallback((id: string, parentId: string | null) => {
    setEntries((previous) => {
      if (previous.some((entry) => entry.id === id)) return previous;
      // Nested layout effects run before their parent's layout effect.
      const childIndex = previous.findIndex((entry) => entry.parentId === id);
      const next = [...previous];
      next.splice(childIndex < 0 ? next.length : childIndex, 0, { id, parentId });
      return next;
    });
    return () => setEntries((previous) => previous.filter((entry) => entry.id !== id));
  }, []);
  const value = useMemo(() => ({ entries, register }), [entries, register]);
  return <StackContext.Provider value={value}>{children}</StackContext.Provider>;
}

export function useDrawerStack(id: string, open: boolean) {
  const stack = useContext(StackContext);
  const parentId = useContext(ParentDrawerContext);
  const register = stack?.register;
  useLayoutEffect(() => {
    if (open) return register?.(id, parentId);
  }, [id, open, parentId, register]);
  const index = stack?.entries.findIndex((entry) => entry.id === id) ?? -1;
  return {
    active: open && (!stack || (index >= 0 && index === stack.entries.length - 1)),
    hasPrevious: index > 0,
  };
}
