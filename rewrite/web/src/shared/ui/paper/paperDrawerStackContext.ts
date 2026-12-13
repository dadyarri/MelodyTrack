import { createContext, useContext, useLayoutEffect, useState } from "react";

export type Entry = { id: string; parentId: string | null; width?: string | undefined };
type DrawerStack = {
  entries: Entry[];
  register: (id: string, parentId: string | null) => () => void;
  updateWidth: (id: string, width: string | undefined) => void;
};

export const StackContext = createContext<DrawerStack | null>(null);
export const ParentDrawerContext = createContext<string | null>(null);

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
