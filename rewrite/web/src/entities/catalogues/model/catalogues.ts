export type ContactFormat = "phone" | "email" | "link";

export interface ClientSource {
  id: string;
  name: string;
  isUsed: boolean;
}

export interface ExpenseCategory {
  id: string;
  name: string;
  isUsed: boolean;
}

export interface ContactKind {
  id: string;
  name: string;
  format: ContactFormat;
  isArchived: boolean;
  hasBeenUsed: boolean;
}
