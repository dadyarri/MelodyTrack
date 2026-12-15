import { createContext, useContext } from "react";
import type {
  CatalogueCommand,
  CatalogueCommandInput,
} from "@/entities/catalogues/model/catalogueOffline";

type CatalogueOfflineContextValue = {
  ready: boolean;
  syncing: boolean;
  sendingCommandId?: string | null;
  error: string | null;
  commands: CatalogueCommand[];
  enqueue(input: CatalogueCommandInput, expectedDraft?: unknown): Promise<void>;
  retry(commandId: string): Promise<void>;
  discard(commandId: string): Promise<void>;
  revision: number;
  acceptedCommandIds: string[];
};

export const CatalogueOfflineContext = createContext<CatalogueOfflineContextValue | null>(null);

export function useCatalogueOffline(): CatalogueOfflineContextValue {
  const value = useContext(CatalogueOfflineContext);
  if (!value) throw new Error("CatalogueOfflineProvider is required.");
  return value;
}
