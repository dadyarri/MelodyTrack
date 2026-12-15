import { createContext, useContext } from "react";
import type { TrainingProgress } from "./progress";

export interface TrainingContextValue {
  progress: TrainingProgress | null;
  ready: boolean;
  active: boolean;
  storageAvailable: boolean;
  openGuide: () => void;
  openClientGuide: () => void;
  openPaymentGuide: () => void;
  openVacationGuide: () => void;
  openWorkingScheduleGuide: () => void;
  openCalendarGuide: () => void;
  openCatalogueGuide: (
    page:
      | "client-sources"
      | "contact-kinds"
      | "expense-categories"
      | "rooms"
      | "services"
      | "users",
  ) => void;
}

export const TrainingContext = createContext<TrainingContextValue | null>(null);

export function useEmployeeTraining(): TrainingContextValue {
  const value = useContext(TrainingContext);
  if (!value) throw new Error("EmployeeTrainingProvider is required.");
  return value;
}
