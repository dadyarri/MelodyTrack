import { createContext, useContext } from "react";
import type {
  CalendarAppointment,
  CalendarDraft,
  CalendarFilter,
  CalendarOptions,
  CalendarStaffAvailability,
  CalendarVacation,
  CreateAppointmentCommand,
  SaveAppointmentResultsCommand,
} from "@/entities/calendar";

export type CalendarPendingCommand = {
  command: CreateAppointmentCommand;
  state: "pending" | "conflict" | "rejected";
  error?: string;
  /** Once sent, this payload must be retried unchanged after an uncertain response. */
  attempted: boolean;
};
export class CalendarSubmissionUnknownError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalendarSubmissionUnknownError";
  }
}
type Value = {
  ready: boolean;
  calendar: CalendarAppointment[] | null;
  options: CalendarOptions | null;
  calendarRange: { firstHour: number; lastHour: number };
  clientVacations: CalendarVacation[];
  clientVacationsFor: string | null;
  staffAvailability: CalendarStaffAvailability | null;
  unknownCommand: CreateAppointmentCommand | null;
  pendingResults: Readonly<Record<string, SaveAppointmentResultsCommand>>;
  loading: boolean;
  saving: boolean;
  sendingCommandId?: string | null;
  offline: boolean;
  error: string | null;
  optionsError?: string | null;
  snapshotAt?: number | null;
  cacheWarning: string | null;
  queueError?: string | null;
  pending: CalendarPendingCommand[];
  revision: number;
  refresh(query: CalendarFilter): Promise<void>;
  loadOptions(clientId?: string): Promise<void>;
  create(command: CreateAppointmentCommand): Promise<{ queued: boolean }>;
  saveResults(appointmentId: string, command: SaveAppointmentResultsCommand): Promise<void>;
  retry(commandId: string): Promise<void>;
  discard(commandId: string): Promise<void>;
  readDraft(): Promise<CalendarDraft | null>;
  saveDraft(draft: CalendarDraft): Promise<void>;
  removeDraft(): Promise<void>;
};
export const CalendarOfflineContext = createContext<Value | null>(null);

export function useCalendarOffline() {
  const value = useContext(CalendarOfflineContext);
  if (!value) throw new Error("CalendarOfflineProvider is required.");
  return value;
}
