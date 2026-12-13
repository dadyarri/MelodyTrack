import { type ReactNode, useCallback, useMemo, useState } from "react";
import { type Entry, StackContext } from "./paperDrawerStackContext";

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
