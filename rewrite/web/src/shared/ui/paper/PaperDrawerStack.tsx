import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

type Entry = { id: string; parentId: string | null; width?: string | undefined };
type DrawerStack = {
  entries: Entry[];
  register: (id: string, parentId: string | null) => () => void;
  updateWidth: (id: string, width: string | undefined) => void;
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
  const updateWidth = useCallback((id: string, width: string | undefined) => {
    setEntries((previous) => {
      const current = previous.find((entry) => entry.id === id);
      if (!current || current.width === width) return previous;
      return previous.map((entry) => (entry.id === id ? { ...entry, width } : entry));
    });
  }, []);
  const value = useMemo(
    () => ({ entries, register, updateWidth }),
    [entries, register, updateWidth],
  );
  return <StackContext.Provider value={value}>{children}</StackContext.Provider>;
}

export function useDrawerStack(id: string, open: boolean, width: string | undefined) {
  const stack = useContext(StackContext);
  const parentId = useContext(ParentDrawerContext);
  const register = stack?.register;
  useLayoutEffect(() => {
    if (open) return register?.(id, parentId);
  }, [id, open, parentId, register]);
  const updateWidth = stack?.updateWidth;
  useLayoutEffect(() => {
    if (open) updateWidth?.(id, width);
  }, [id, open, width, updateWidth]);
  const index = stack?.entries.findIndex((entry) => entry.id === id) ?? -1;
  // Retain both the layer and inherited width throughout the exit transition.
  const [lastLayout, setLastLayout] = useState({ depth: 0, width });
  const inheritedWidth = index >= 0 ? stack?.entries[0]?.width : lastLayout.width;
  const [returning, setReturning] = useState(false);
  const active = open && (!stack || (index >= 0 && index === stack.entries.length - 1));
  useLayoutEffect(() => {
    if (index >= 0) {
      setLastLayout((previous) =>
        previous.depth === index && previous.width === inheritedWidth
          ? previous
          : { depth: index, width: inheritedWidth },
      );
    }
    if (!open) setReturning(false);
    else if (index >= 0 && !active) setReturning(true);
  }, [index, open, active, inheritedWidth]);
  const depth = index >= 0 ? index : lastLayout.depth;
  return {
    active,
    hasPrevious: depth > 0,
    depth,
    returning,
    width: stack ? inheritedWidth : width,
  };
}
