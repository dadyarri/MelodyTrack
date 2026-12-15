import { createContext } from "react";
import type { Appearance } from "@/shared/lib/appearance";

export type ApplicationRouteProps = {
  invitation: string | null;
  recovery: string | null;
  appearance: Appearance;
  onToggleAppearance: () => void;
};

export const ApplicationRouteContext = createContext<ApplicationRouteProps | null>(null);
