import { createContext } from "react";
import type { CurrentRelease } from "@/entities/app-release";

export type LoadState<T> =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: T };
type ReleaseNotesContextValue = {
  current: LoadState<CurrentRelease>;
  canViewHistory: boolean;
  canOpen: boolean;
  openHistory: () => void;
};

export const ReleaseNotesContext = createContext<ReleaseNotesContextValue | null>(null);
