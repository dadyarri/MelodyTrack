import { Popover } from "@base-ui/react/popover";
import { useRef, useState } from "react";
import type {
  AppointmentResult,
  CalendarAppointment,
  SaveAppointmentResultsCommand,
} from "@/entities/calendar";
import { ApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { Icon } from "@/shared/ui/Icon";
import { PaperButton, PaperTooltip } from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import styles from "./calendar.module.css";

const resultLabels: Record<AppointmentResult, string> = {
  scheduled: "Запланировано",
  completed: "Завершено",
  burned: "Сгорело",
  cancelled: "Отменено",
};

export function AppointmentResultPopover({
  appointment,
  open,
  onOpenChange,
  onBusyChange,
  online,
  pendingCommand = null,
  onSubmit,
}: {
  appointment: CalendarAppointment;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  online: boolean;
  pendingCommand?: SaveAppointmentResultsCommand | null;
  onSubmit: (command: SaveAppointmentResultsCommand) => Promise<void>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [results, setResults] = useState<Record<string, AppointmentResult>>(() =>
    Object.fromEntries(
      pendingCommand?.participants.map((participant) => [
        participant.clientId,
        participant.status,
      ]) ?? [],
    ),
  );
  const [commandId, setCommandId] = useState(pendingCommand?.commandId ?? uuidv7);
  const [frozenCommand, setFrozenCommand] = useState<SaveAppointmentResultsCommand | null>(
    pendingCommand,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const disabledByTime = new Date(appointment.endsAt).getTime() > Date.now();
  const firstResults = appointment.participants.every((person) => person.status === "scheduled");
  const selectedResult = (person: CalendarAppointment["participants"][number]) =>
    results[person.clientId] ?? (firstResults && !disabledByTime ? "completed" : person.status);
  const changes = appointment.participants.flatMap((person) => {
    const status = selectedResult(person);
    return status !== person.status
      ? [{ clientId: person.clientId, expectedStatus: person.status, status }]
      : [];
  });
  const canSubmit = online && !busy && !frozenCommand && changes.length > 0;
  const canRetry = online && !busy && frozenCommand !== null;

  function changeResult(clientId: string, status: AppointmentResult) {
    if (frozenCommand || busy) return;
    const person = appointment.participants.find(
      (participant) => participant.clientId === clientId,
    );
    if (!person) return;
    setResults((current) => ({
      ...current,
      [clientId]: selectedResult(person) === status ? person.status : status,
    }));
    setCommandId(uuidv7());
    setError(null);
  }

  async function submit() {
    if (!canSubmit && !canRetry) return;
    const command: SaveAppointmentResultsCommand = frozenCommand ?? {
      commandId,
      participants: changes,
    };
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await onSubmit(command);
      setResults({});
      setFrozenCommand(null);
      setCommandId(uuidv7());
      setError(null);
      onOpenChange(false);
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : "Не удалось сохранить результаты занятия.";
      if (
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.status !== 429
      ) {
        setFrozenCommand(null);
        setCommandId(uuidv7());
        setError(`${message} Обновите календарь и проверьте выбранные результаты.`);
      } else {
        setFrozenCommand(command);
        setError(
          `${message} Не удалось подтвердить, сохранён ли результат. Нажмите «Повторить сохранение».`,
        );
      }
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (busy && !nextOpen) return;
        onOpenChange(nextOpen);
      }}
    >
      <div className={styles.completeAppointment}>
        <PaperTooltip
          title={disabledByTime ? "Будущее занятие можно отменить" : "Отметить результаты"}
        >
          <Popover.Trigger
            data-paper-icon-button=""
            ref={trigger}
            aria-label={`Отметить результаты: ${appointment.serviceName}, ${appointment.participants.map((person) => person.clientName).join(" и ")}`}
            onClick={(event) => event.stopPropagation()}
          >
            <Icon name="edit" />
          </Popover.Trigger>
        </PaperTooltip>
      </div>
      <Popover.Portal>
        <Popover.Positioner
          anchor={() => trigger.current?.closest("[data-appointment-id]") ?? null}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          collisionAvoidance={{ side: "flip", align: "shift" }}
          positionMethod="fixed"
          className={styles.resultPositioner}
        >
          <Popover.Popup
            className={styles.resultPopup}
            finalFocus={(interaction) => {
              if (interaction === "keyboard") return true;
              trigger.current?.blur();
              return false;
            }}
            data-popup-scroll-boundary=""
          >
            <div className={styles.resultHeader}>
              <Popover.Title className={styles.resultTitle}>Результат занятия</Popover.Title>
              <PaperTooltip title="Закрыть форму результатов">
                <Popover.Close
                  disabled={busy}
                  render={
                    <PaperButton
                      iconOnly
                      aria-label="Закрыть форму результатов"
                      icon={<Icon name="close" />}
                    />
                  }
                />
              </PaperTooltip>
            </div>
            <Popover.Description className={styles.resultHint}>
              Выберите результат для участников занятия.
            </Popover.Description>
            {appointment.participants.map((person) => (
              <div key={person.clientId} className={styles.resultRow}>
                <span>{person.clientName}</span>
                <fieldset className={styles.resultChoices}>
                  <legend className={styles.visuallyHidden}>Результат: {person.clientName}</legend>
                  {(["scheduled", "completed", "burned", "cancelled"] as const).map((status) => (
                    <PaperTooltip key={status} title={resultLabels[status]}>
                      <PaperButton
                        iconOnly
                        className={styles.resultIcon}
                        data-result={status}
                        aria-label={`${resultLabels[status]}: ${person.clientName}`}
                        aria-pressed={selectedResult(person) === status}
                        disabled={
                          busy ||
                          (disabledByTime && status !== "cancelled" && status !== "scheduled") ||
                          Boolean(frozenCommand)
                        }
                        icon={
                          <Icon
                            name={
                              status === "scheduled"
                                ? "restore"
                                : status === "completed"
                                  ? "check"
                                  : status === "burned"
                                    ? "flame"
                                    : "close"
                            }
                          />
                        }
                        onClick={() => changeResult(person.clientId, status)}
                      />
                    </PaperTooltip>
                  ))}
                </fieldset>
              </div>
            ))}
            {!online ? (
              <p className={styles.resultHint} role="status">
                Для сохранения результатов подключитесь к сети.
              </p>
            ) : null}
            {disabledByTime ? (
              <p className={styles.resultHint} role="status">
                Будущее занятие можно отменить. Завершить его или отметить пропуск можно после
                окончания.
              </p>
            ) : null}
            <div className={styles.resultActions}>
              <PaperButton
                size="small"
                variant="primary"
                loading={busy}
                disabled={!canSubmit && !canRetry}
                onClick={() => void submit()}
              >
                {frozenCommand ? "Повторить сохранение" : "Сохранить результат"}
              </PaperButton>
            </div>
            <div className={recordStyles.errorSlot}>
              {error ? (
                <p className={recordStyles.inlineError} role="alert">
                  {error}
                </p>
              ) : null}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
