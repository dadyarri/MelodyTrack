import { useEffect, useId, useRef, useState } from "react";
import { useStaffSession } from "@/entities/session";
import {
  apiOptions,
  type applicationApi,
  invalidResponse,
  isAbortError,
  isObject,
  toApiError,
} from "@/shared/api";
import { PaperCombobox } from "@/shared/ui/paper";
import styles from "./vacations.module.css";

export type VacationSubjectOption = { id: string; name: string };
export async function getVacationSubjects(
  api: ReturnType<typeof applicationApi>,
  signal: AbortSignal,
  kind: "client" | "staff",
  q = "",
  page = 1,
  id?: string,
) {
  const value = await api.vacations.subjects.get({
    ...apiOptions(signal),
    queryParameters: { kind, q, page, id },
  });
  if (!isObject(value) || !Array.isArray(value.items) || typeof value.hasMore !== "boolean")
    throw invalidResponse("vacation subjects");
  return {
    items: value.items.map((entry: unknown): VacationSubjectOption => {
      if (!isObject(entry) || typeof entry.id !== "string" || typeof entry.name !== "string")
        throw invalidResponse("vacation subject");
      return { id: entry.id, name: entry.name };
    }),
    hasMore: value.hasMore,
  };
}

export function VacationSubjectPicker({
  kind,
  value,
  onChange,
  disabled = false,
}: {
  kind: "client" | "staff";
  value: VacationSubjectOption | null;
  onChange: (value: VacationSubjectOption | null) => void;
  disabled?: boolean;
}) {
  const { request, status } = useStaffSession();
  const fieldId = useId();
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<VacationSubjectOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    const controller = new AbortController();
    const current = ++generation.current;
    if (status !== "authenticated") return () => controller.abort();
    setLoading(true);
    setError(null);
    request((api, signal) => getVacationSubjects(api, signal, kind, q), controller.signal)
      .then((result) => {
        if (controller.signal.aborted || generation.current !== current) return;
        setOptions(result.items);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted && !isAbortError(failure))
          setError(toApiError(failure).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [kind, q, request, status]);
  const entries =
    value && !options.some((entry) => entry.id === value.id) ? [value, ...options] : options;
  return (
    <div className={styles.field}>
      <label htmlFor={fieldId}>{kind === "client" ? "Клиент" : "Сотрудник"}</label>
      <PaperCombobox
        id={fieldId}
        aria-label={kind === "client" ? "Клиент" : "Сотрудник"}
        placeholder={kind === "client" ? "Найти клиента" : "Найти сотрудника"}
        disabled={disabled || status !== "authenticated"}
        value={value?.id ?? null}
        options={entries.map((entry) => ({ value: entry.id, label: entry.name }))}
        onValueChange={(id) => onChange(entries.find((entry) => entry.id === id) ?? null)}
        onSearchChange={(next) => {
          onChange(null);
          setOptions([]);
          setSearch(next);
        }}
      />
      {loading ? <span role="status">Загрузка…</span> : null}
      {error ? (
        <span role="alert" className={styles.error}>
          {error}
        </span>
      ) : null}
    </div>
  );
}
