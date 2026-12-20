import {
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import type {
  CalendarAppointment,
  CalendarDraft,
  CalendarFilter,
  CalendarPlacement,
  CreateSeriesCommand,
  SeriesConflict,
} from "@/entities/calendar";
import {
  createCalendarSeries,
  deleteCalendarAppointment,
  editCalendarAppointment,
  getCalendarAppointment,
} from "@/entities/calendar";
import { useStaffSession } from "@/entities/session";
import { CalendarSubmissionUnknownError, useCalendarOffline } from "@/features/calendar-offline";
import { ApiError } from "@/shared/api";
import { uuidv7 } from "@/shared/lib/uuidv7";
import { DateInput, parseTime, TimeInput } from "@/shared/ui/date-time";
import { Icon } from "@/shared/ui/Icon";
import { SnapshotLabel, useErrorNotification } from "@/shared/ui/notifications";
import {
  PaperBadge,
  PaperButton,
  PaperCheckbox,
  PaperConfirm,
  PaperDialog,
  PaperDrawer,
  PaperInput,
  PaperSelect,
  PaperTooltip,
} from "@/shared/ui/paper";
import layout from "@/shared/ui/record-layout/record-layout.module.css";
import { AppointmentPlacementDrawer } from "./AppointmentPlacementDrawer";
import { AppointmentResultPopover } from "./AppointmentResultPopover";
import { AppointmentSeriesDrawer } from "./AppointmentSeriesDrawer";
import styles from "./calendar.module.css";

const moscowDate = (date: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
const dateParts = (value: string): [number, number, number] => {
  const [year, month, day] = value.split("-").map(Number);
  return [year ?? 0, month ?? 0, day ?? 0];
};
function addDays(value: string, days: number) {
  const [year, month, day] = dateParts(value);
  return moscowDate(new Date(Date.UTC(year, month - 1, day + days, 9)));
}
function weekStart(value: string) {
  const [year, month, day] = dateParts(value);
  const date = new Date(Date.UTC(year, month - 1, day, 9));
  const offset = (date.getUTCDay() + 6) % 7;
  return addDays(value, -offset);
}
function moscowInput(now = new Date(), roundUpToNextHour = false) {
  if (roundUpToNextHour) now = new Date((Math.floor(now.getTime() / 3_600_000) + 1) * 3_600_000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}
function instantFromMoscow(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const instant = new Date(`${value}:00+03:00`);
  return Number.isFinite(instant.getTime()) ? instant.toISOString() : null;
}
const fullDate = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "full" });
const weekLabel = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  day: "numeric",
  month: "long",
  year: "numeric",
});
const weekdayLabel = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  weekday: "short",
});
const conflictDateLabel = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const timeLabel = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

type EventPosition = {
  appointment: CalendarAppointment;
  lane: number;
  lanes: number;
  top: number;
  height: number;
  groupId: string;
  groupSize: number;
};
type CreationFilters = Pick<CalendarFilter, "clientId" | "staffId" | "serviceId" | "roomId">;
const hourHeight = 88;
const dragStepMinutes = 10;

function clockTime(minute: number) {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}
const weekdayNames = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const statusLabels = {
  scheduled: "Запланировано",
  completed: "Завершено",
  burned: "Сгорело",
  cancelled: "Отменено",
};
const statusBadges = {
  scheduled: { icon: "clock", tone: "neutral" },
  completed: { icon: "check", tone: "neutral" },
  burned: { icon: "flame", tone: "error" },
  cancelled: { icon: "close", tone: "muted" },
} as const;
const statusColors = {
  scheduled: "#4e8fc8",
  completed: "#438648",
  burned: "var(--color-error)",
  cancelled: "var(--color-muted)",
};
function appointmentColors(appointment: CalendarAppointment) {
  const colors = appointment.participants.map((person) =>
    appointment.isConsultation && person.status === "scheduled"
      ? "#a77ac4"
      : statusColors[person.status],
  );
  const first = colors[0] ?? statusColors.scheduled;
  const second = colors[1] ?? first;
  const fill = (
    color: string,
    status: CalendarAppointment["participants"][number]["status"] | undefined,
  ) =>
    `color-mix(in srgb, ${color} ${status === "completed" ? "var(--completed-fill-strength)" : "20%"}, var(--color-surface))`;
  const firstFill = fill(first, appointment.participants[0]?.status);
  const secondFill = appointment.participants[1]
    ? fill(second, appointment.participants[1].status)
    : firstFill;
  return {
    "--appointment-accent": first,
    "--appointment-fill": `linear-gradient(90deg, ${firstFill} 0% 50%, ${secondFill} 50% 100%)`,
  };
}
const contentTransitions = new WeakMap<HTMLElement, () => void>();
function fitAppointmentDetails(card: HTMLElement) {
  if (!window.matchMedia("(min-width: 761px)").matches) return;
  const content = card.querySelector<HTMLElement>(":scope > button");
  const service = content?.querySelector<HTMLElement>(
    `:scope > span:not(.${styles.appointmentTime})`,
  );
  const teacher = content?.querySelector<HTMLElement>(":scope > small");
  if (!content || !service || !teacher) return;
  card.dataset.details = "full";
  const bottom = content.getBoundingClientRect().bottom;
  if (teacher.getBoundingClientRect().bottom > bottom + 0.5) card.dataset.details = "service";
  if (service.getBoundingClientRect().bottom > bottom + 0.5) card.dataset.details = "primary";
}
function animateAppointmentContent(card: HTMLElement, cardWidth: number) {
  if (!window.matchMedia("(min-width: 761px)").matches) return;
  const content = card.querySelector<HTMLButtonElement>(":scope > button");
  if (!content) return;
  const style = getComputedStyle(card);
  const width =
    cardWidth -
    Number.parseFloat(style.paddingLeft) -
    Number.parseFloat(style.paddingRight) -
    Number.parseFloat(style.borderLeftWidth) -
    Number.parseFloat(style.borderRightWidth);
  if (Math.abs(content.getBoundingClientRect().width - width) < 1) return;
  contentTransitions.get(card)?.();
  const snapshot = document.createElement("div");
  snapshot.className = content.className;
  snapshot.append(...Array.from(content.childNodes, (node) => node.cloneNode(true)));
  snapshot.inert = true;
  snapshot.setAttribute("aria-hidden", "true");
  snapshot.setAttribute("data-content-snapshot", "");
  Object.assign(snapshot.style, {
    position: "absolute",
    pointerEvents: "none",
    left: style.paddingLeft,
    top: style.paddingTop,
    width: `${content.getBoundingClientRect().width}px`,
    height: `${content.getBoundingClientRect().height}px`,
  });
  card.style.setProperty("--appointment-content-width", `${width}px`);
  fitAppointmentDetails(card);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  card.append(snapshot);
  const options = { duration: 200, easing: "ease" };
  const outgoing = snapshot.animate([{ opacity: 1 }, { opacity: 0 }], options);
  const incoming = content.animate([{ opacity: 0 }, { opacity: 1 }], options);
  const cleanup = () => {
    outgoing.cancel();
    incoming.cancel();
    snapshot.remove();
    contentTransitions.delete(card);
  };
  contentTransitions.set(card, cleanup);
  outgoing.onfinish = cleanup;
}
function measureAppointmentWidth(card: HTMLElement) {
  if (!window.matchMedia("(min-width: 761px)").matches) return;
  const style = getComputedStyle(card);
  const inset =
    Number.parseFloat(style.paddingLeft) +
    Number.parseFloat(style.paddingRight) +
    Number.parseFloat(style.borderLeftWidth) +
    Number.parseFloat(style.borderRightWidth);
  // A row hidden at the collapsed width can fit once the client name takes fewer lines.
  const lines = card.querySelectorAll<HTMLElement>(
    `:scope > button > :is(strong, span, small):not(.${styles.appointmentTime})`,
  );
  const textWidths = Array.from(lines, (line) => {
    const computed = getComputedStyle(line);
    const probe = line.cloneNode(true) as HTMLElement;
    Object.assign(probe.style, {
      position: "absolute",
      visibility: "hidden",
      pointerEvents: "none",
      width: "max-content",
      maxWidth: "none",
      whiteSpace: "nowrap",
      display: "block",
      paddingRight: computed.paddingRight,
      font: computed.font,
      letterSpacing: computed.letterSpacing,
    });
    probe.setAttribute("aria-hidden", "true");
    card.append(probe);
    const width = probe.getBoundingClientRect().width + inset;
    probe.remove();
    return width;
  });
  // Numeric endpoints animate in browsers that cannot interpolate max-content.
  const width = Math.ceil(Math.max(card.parentElement?.clientWidth ?? 0, ...textWidths));
  animateAppointmentContent(card, width);
  card.style.setProperty("--appointment-expanded-width", `${width}px`);
  const stack = card.parentElement;
  if (!stack?.hasAttribute("data-stacked")) return;
  const growth = Math.max(0, width - stack.clientWidth);
  const lane = Number(card.dataset.stackLane);
  stack.style.setProperty("--stack-growth", `${growth}px`);
  for (const sibling of stack.querySelectorAll<HTMLElement>(":scope > [data-appointment-id]")) {
    if (sibling !== card) animateAppointmentContent(sibling, stack.clientWidth);
    sibling.toggleAttribute("data-width-expanded", sibling === card);
    const shift = Number(sibling.dataset.stackLane) <= lane ? -growth / 2 : growth / 2;
    sibling.style.setProperty("--stack-expansion-shift", `${shift}px`);
  }
}
function restoreStackWidth(card: HTMLElement) {
  const stack = card.parentElement;
  if (!stack) return;
  if (!stack.hasAttribute("data-stacked")) {
    if (card.hasAttribute("data-result-open")) return;
    if (!card.matches(":hover, :focus-within")) animateAppointmentContent(card, stack.clientWidth);
    return;
  }
  const focused = stack.querySelector<HTMLDivElement>(
    ":scope > [data-appointment-id]:focus-within, :scope > [data-result-open]",
  );
  if (focused) {
    measureAppointmentWidth(focused);
    return;
  }
  stack.style.setProperty("--stack-growth", "0px");
  for (const sibling of stack.querySelectorAll<HTMLElement>(":scope > [data-appointment-id]")) {
    animateAppointmentContent(sibling, stack.clientWidth);
    sibling.removeAttribute("data-width-expanded");
    sibling.style.setProperty("--stack-expansion-shift", "0px");
  }
}
function intervalsForDay(intervals: { startsAt: string; endsAt: string }[], day: string) {
  const start = new Date(`${day}T00:00:00+03:00`).getTime();
  const end = start + 86_400_000;
  return intervals.flatMap((interval) => {
    const from = Math.max(start, new Date(interval.startsAt).getTime());
    const to = Math.min(end, new Date(interval.endsAt).getTime());
    return from < to
      ? [
          {
            top: (from - start) / 60_000,
            height: (to - from) / 60_000,
            label: `${timeLabel.format(new Date(from))}–${to === end ? "24:00" : timeLabel.format(new Date(to))}`,
          },
        ]
      : [];
  });
}
function positions(items: CalendarAppointment[], day: string): EventPosition[] {
  const dayStart = new Date(`${day}T00:00:00+03:00`).getTime();
  const dayEnd = dayStart + 86_400_000;
  const ordered = [...items].sort((left, right) => left.startsAt.localeCompare(right.startsAt));
  const result: EventPosition[] = [];
  let group: CalendarAppointment[] = [];
  let groupEnd = "";
  const flush = () => {
    if (!group.length) return;
    const groupId = group[0]?.id;
    if (!groupId) return;
    const laneEnds: number[] = [];
    const assigned = group.map((appointment) => {
      const start = new Date(appointment.startsAt).getTime();
      const end = new Date(appointment.endsAt).getTime();
      let lane = laneEnds.findIndex((endAt) => endAt <= start);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = end;
      const minutes = (Math.max(start, dayStart) - dayStart) / 60_000;
      const duration = (Math.min(end, dayEnd) - Math.max(start, dayStart)) / 60_000;
      return {
        appointment,
        lane,
        top: minutes,
        height: duration,
        groupId,
        groupSize: group.length,
      };
    });
    for (const item of assigned) result.push({ ...item, lanes: laneEnds.length });
    group = [];
    groupEnd = "";
  };
  for (const appointment of ordered) {
    if (
      new Date(appointment.startsAt).getTime() >= dayEnd ||
      new Date(appointment.endsAt).getTime() <= dayStart
    )
      continue;
    if (group.length && appointment.startsAt >= groupEnd) flush();
    group.push(appointment);
    if (appointment.endsAt > groupEnd) groupEnd = appointment.endsAt;
  }
  flush();
  return result;
}

export function CalendarPage() {
  const { staff, request, mutate } = useStaffSession();
  const calendar = useCalendarOffline();
  const [searchParams, setSearchParams] = useSearchParams();
  const appointmentId = searchParams.get("appointment");
  const canPlan =
    staff?.permissions.some((item) => item.permission === "schedulePlan" && item.allowed) === true;
  const canFilter = staff?.role === "superuser" || staff?.role === "administrator";
  const canRead =
    staff?.permissions.some((item) => item.permission === "scheduleRead" && item.allowed) === true;
  const resultGrant = staff?.permissions.find(
    (item) => item.permission === "appointmentResults" && item.allowed,
  );
  const [resultAppointment, setResultAppointment] = useState<CalendarAppointment | null>(null);
  const [detailAppointment, setDetailAppointment] = useState<CalendarAppointment | null>(null);
  const [deletingAppointment, setDeletingAppointment] = useState(false);
  const [deletedAppointments, setDeletedAppointments] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const deletionCommand = useRef<{
    appointmentId: string;
    commandId: string;
    expected: CalendarPlacement;
  } | null>(null);
  const [editStartsAt, setEditStartsAt] = useState<string | null>(null);
  const [droppedAppointment, setDroppedAppointment] = useState<{
    appointment: CalendarAppointment;
    startsAt: string;
    anchor: { getBoundingClientRect: () => DOMRect };
  } | null>(null);
  const [editResult, setEditResult] = useState(false);
  const [seriesAction, setSeriesAction] = useState<"end" | "delete" | "extend" | null>(null);
  const [deleteScope, setDeleteScope] = useState("single");
  const appointmentDrag = useRef<{
    appointment: CalendarAppointment;
    startMinute: number;
    grabY: number;
  } | null>(null);
  const [dragPreview, setDragPreview] = useState<CalendarAppointment | null>(null);
  const dragImage = useRef<HTMLCanvasElement>(null);
  const [resultSavingId, setResultSavingId] = useState<string | null>(null);
  const [week, setWeek] = useState(() => weekStart(moscowDate(new Date())));
  const [staffFilter, setStaffFilter] = useState(() =>
    searchParams.has("client") && canFilter ? "" : (staff?.staffId ?? ""),
  );
  const [clientFilter, setClientFilter] = useState(() => searchParams.get("client") ?? "");
  const [serviceFilter, setServiceFilter] = useState("");
  const [roomFilter, setRoomFilter] = useState("");
  const [initializedOwn, setInitializedOwn] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [createAt, setCreateAt] = useState<string | null>(null);
  const [creationFilters, setCreationFilters] = useState<CreationFilters>({});
  const [hoveredSlot, setHoveredSlot] = useState<{ day: string; minute: number } | null>(null);
  const [slotVisible, setSlotVisible] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const calendarRef = useRef<HTMLDivElement>(null);
  const pendingMove = useRef<{
    id: string;
    queryKey: string;
    startsAt: number;
    left: number;
    top: number;
  } | null>(null);
  const dayHeadingsRef = useRef<HTMLDivElement>(null);
  const [hiddenAppointments, setHiddenAppointments] = useState({
    above: false,
    below: false,
    top: 88,
  });
  const scrolledAppointment = useRef<string | null>(null);
  const [highlightedAppointment, setHighlightedAppointment] = useState<string | null>(null);
  const [loadedQueryKey, setLoadedQueryKey] = useState<string | null>(null);
  const [appointmentLink, setAppointmentLink] = useState<{
    id: string;
    status: "loading" | "ready" | "unavailable" | "error";
    appointment?: CalendarAppointment;
    message?: string;
  } | null>(null);
  const start = `${week}T00:00:00+03:00`;
  const end = `${addDays(week, 7)}T00:00:00+03:00`;
  const query = useMemo<CalendarFilter>(
    () => ({
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(end).toISOString(),
      ...(staffFilter ? { staffId: staffFilter } : {}),
      ...(clientFilter ? { clientId: clientFilter } : {}),
      ...(serviceFilter ? { serviceId: serviceFilter } : {}),
      ...(roomFilter ? { roomId: roomFilter } : {}),
    }),
    [start, end, staffFilter, clientFilter, serviceFilter, roomFilter],
  );
  const queryKey = JSON.stringify(query);
  const retryCalendar = useCallback(() => void calendar.refresh(query), [calendar.refresh, query]);
  useErrorNotification(calendar.calendar ? calendar.error : null, {
    title: "Не удалось обновить календарь",
    retry: retryCalendar,
  });
  useErrorNotification(calendar.ready ? calendar.cacheWarning : null, {
    title: "Не удалось сохранить данные календаря на устройстве",
  });
  useErrorNotification(formOpen ? null : calendar.optionsError, {
    title: "Не удалось загрузить справочники календаря",
    retry: () => void calendar.loadOptions(),
  });
  useErrorNotification(
    appointmentLink?.id === appointmentId &&
      (appointmentLink.status === "unavailable" || appointmentLink.status === "error")
      ? appointmentLink.message
      : null,
    { title: "Не удалось открыть занятие" },
  );
  useEffect(() => {
    if (!searchParams.has("retryCreation")) return;
    if (canPlan && calendar.unknownCommand) setFormOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("retryCreation");
    setSearchParams(next, { replace: true });
  }, [calendar.unknownCommand, canPlan, searchParams, setSearchParams]);
  useEffect(() => {
    if (!initializedOwn) return;
    let active = true;
    setLoadedQueryKey(null);
    void calendar.refresh(query).finally(() => {
      if (active) setLoadedQueryKey(queryKey);
    });
    return () => {
      active = false;
    };
  }, [calendar.refresh, initializedOwn, query, queryKey]);
  useEffect(() => {
    void calendar.loadOptions();
  }, [calendar.loadOptions]);
  useEffect(() => {
    if (!appointmentId) {
      setAppointmentLink(null);
      return;
    }
    if (!canRead) {
      setAppointmentLink({
        id: appointmentId,
        status: "unavailable",
        message: "Это занятие недоступно.",
      });
      return;
    }
    const controller = new AbortController();
    let active = true;
    setInitializedOwn(false);
    setLoadedQueryKey(null);
    setAppointmentLink({ id: appointmentId, status: "loading" });
    void request(
      (api, signal) => getCalendarAppointment(api, signal, appointmentId),
      controller.signal,
    )
      .then((appointment) => {
        if (!active) return;
        setWeek(weekStart(moscowDate(new Date(appointment.startsAt))));
        setStaffFilter(canFilter ? appointment.staffId : (staff?.staffId ?? appointment.staffId));
        setClientFilter("");
        setServiceFilter("");
        setRoomFilter("");
        setExpanded(null);
        setInitializedOwn(true);
        setAppointmentLink({ id: appointmentId, status: "ready", appointment });
      })
      .catch((cause: unknown) => {
        if (!active) return;
        const unavailable =
          cause instanceof ApiError && (cause.status === 403 || cause.status === 404);
        setAppointmentLink({
          id: appointmentId,
          status: unavailable ? "unavailable" : "error",
          message: unavailable
            ? "Это занятие недоступно."
            : cause instanceof Error
              ? cause.message
              : "Не удалось открыть занятие.",
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [appointmentId, request, canFilter, canRead, staff?.staffId]);
  useEffect(() => {
    const appointmentPending =
      appointmentId &&
      (!appointmentLink ||
        appointmentLink.id !== appointmentId ||
        appointmentLink.status === "loading");
    if (appointmentPending) return;
    if (!initializedOwn && calendar.options && staff) {
      setInitializedOwn(true);
      if (canFilter && !calendar.options.filterStaff.some((item) => item.id === staff.staffId))
        setStaffFilter("");
    }
  }, [initializedOwn, calendar.options, staff, canFilter, appointmentId, appointmentLink]);
  const options = calendar.options;
  const visibleCalendar = useMemo(() => {
    if (loadedQueryKey !== queryKey) return null;
    return deletedAppointments.size
      ? (calendar.calendar?.filter((item) => !deletedAppointments.has(item.id)) ?? null)
      : calendar.calendar;
  }, [calendar.calendar, deletedAppointments, loadedQueryKey, queryKey]);
  useLayoutEffect(() => {
    const move = pendingMove.current;
    if (!move) return;
    if (move.queryKey !== queryKey) {
      pendingMove.current = null;
      return;
    }

    const updated = visibleCalendar?.find((item) => item.id === move.id);
    if (!updated || Date.parse(updated.startsAt) !== move.startsAt) return;
    pendingMove.current = null;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const container = calendarRef.current;
    const card = container?.querySelector<HTMLElement>(
      `[data-appointment-id="${CSS.escape(move.id)}"]`,
    );
    if (!container || !card) return;
    const viewport = container.getBoundingClientRect();
    const target = card.getBoundingClientRect();
    const x = move.left - (target.left - viewport.left + container.scrollLeft);
    const y = move.top - (target.top - viewport.top + container.scrollTop);
    if (Math.abs(x) < 1 && Math.abs(y) < 1) return;

    card.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], {
      duration: 320,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    });
  }, [queryKey, visibleCalendar]);
  const appointmentDetails = detailAppointment
    ? (visibleCalendar?.find((item) => item.id === detailAppointment.id) ?? detailAppointment)
    : null;
  const detailsWeeklyPlan =
    appointmentDetails?.seriesWeeklyStartMinutes ??
    appointmentDetails?.seriesWeeklyHours?.map((hour) => (hour < 0 ? -1 : hour * 60));
  function canManagePlacement(appointment: CalendarAppointment) {
    const grant = staff?.permissions.find(
      (item) => item.permission === "schedulePlan" && item.allowed,
    );
    const date = moscowDate(new Date(Math.min(Date.now(), Date.parse(appointment.startsAt))));
    return Boolean(
      grant &&
        (grant.dataScope !== "own" || appointment.staffId === staff?.staffId) &&
        (grant.timeScope === "any" ||
          (grant.timeScope === "today" && date === today) ||
          (grant.timeScope === "currentMonth" && date.slice(0, 7) === today.slice(0, 7))) &&
        (staff?.role !== "administrator" || date.slice(0, 7) === today.slice(0, 7)),
    );
  }

  function canEditPlacement(appointment: CalendarAppointment) {
    return (
      appointment.participants.length === 1 &&
      appointment.participants[0]?.status !== "cancelled" &&
      canManagePlacement(appointment)
    );
  }

  function canEditSeries(appointment: CalendarAppointment) {
    return Boolean(
      (appointment.seriesWeeklyStartMinutes || appointment.seriesWeeklyHours) &&
        !appointment.seriesEnded &&
        (staff?.role === "administrator" || staff?.role === "superuser") &&
        canManagePlacement(appointment) &&
        appointment.participants.every(({ status }) => status === "scheduled"),
    );
  }

  function canEditResult(appointment: CalendarAppointment) {
    const date = moscowDate(new Date(Math.min(Date.parse(appointment.startsAt), Date.now())));
    return (
      resultGrant &&
      (resultGrant.dataScope !== "own" || appointment.staffId === staff?.staffId) &&
      (resultGrant.timeScope === "any" ||
        (resultGrant.timeScope === "currentMonth" && date.slice(0, 7) === today.slice(0, 7)) ||
        (resultGrant.timeScope === "today" && date === today))
    );
  }
  useEffect(() => {
    const linkedId = appointmentLink?.status === "ready" ? appointmentLink.appointment?.id : null;
    if (!linkedId) {
      scrolledAppointment.current = null;
      return;
    }
    if (!visibleCalendar || scrolledAppointment.current === linkedId) return;
    const linked = visibleCalendar.find((item) => item.id === linkedId);
    if (!linked) return;
    const card = Array.from(
      calendarRef.current?.querySelectorAll<HTMLElement>("[data-appointment-id]") ?? [],
    ).find((element) => element.dataset.appointmentId === linkedId);
    if (!card) return;
    setHighlightedAppointment(linkedId);
    scrolledAppointment.current = linkedId;
  }, [appointmentLink, visibleCalendar]);
  useEffect(() => {
    if (!highlightedAppointment) return;
    Array.from(calendarRef.current?.querySelectorAll<HTMLElement>("[data-appointment-id]") ?? [])
      .find((element) => element.dataset.appointmentId === highlightedAppointment)
      ?.scrollIntoView({ block: "center", inline: "nearest" });
    const timer = window.setTimeout(() => setHighlightedAppointment(null), 2400);
    return () => window.clearTimeout(timer);
  }, [highlightedAppointment]);
  const clientVacations =
    clientFilter && calendar.clientVacationsFor === clientFilter && loadedQueryKey === queryKey
      ? calendar.clientVacations
      : [];
  const vacationsForDay = useCallback(
    (day: string) => {
      const dayStart = new Date(`${day}T00:00:00+03:00`).toISOString();
      const dayEnd = new Date(`${addDays(day, 1)}T00:00:00+03:00`).toISOString();
      return clientVacations.filter(
        (vacation) => vacation.startsAt < dayEnd && vacation.endsAt > dayStart,
      );
    },
    [clientVacations],
  );
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(week, index)), [week]);
  const entriesByDay = useMemo(
    () => new Map(days.map((day) => [day, positions(visibleCalendar ?? [], day)])),
    [days, visibleCalendar],
  );
  const availability =
    staffFilter &&
    loadedQueryKey === queryKey &&
    calendar.staffAvailability?.staffId === staffFilter
      ? calendar.staffAvailability
      : null;
  const workingByDay = new Map(
    days.map((day) => [day, intervalsForDay(availability?.workingHours ?? [], day)]),
  );
  const { firstHour, lastHour } = calendar.calendarRange;
  const hours = Array.from({ length: lastHour - firstHour }, (_, index) => firstHour + index);
  const calendarStyle = {
    "--calendar-hours-height": `${hours.length * hourHeight}px`,
  } as CSSProperties;
  useEffect(() => {
    if (!canRead || !visibleCalendar) return;
    const container = calendarRef.current;
    const headings = dayHeadingsRef.current;
    if (!container || !headings) return;
    let frame: number | null = null;
    const update = () => {
      frame = null;
      const containerRect = container.getBoundingClientRect();
      const headingsRect = headings.getBoundingClientRect();
      const visibleBottom = containerRect.top + container.clientTop + container.clientHeight;
      for (const card of container.querySelectorAll<HTMLElement>("[data-appointment-id]"))
        fitAppointmentDetails(card);
      let above = false;
      let below = false;
      if (headings.offsetHeight > 0) {
        for (const entry of container.querySelectorAll<HTMLElement>("[data-appointment-id]")) {
          const rect = entry.getBoundingClientRect();
          above ||= rect.top < headingsRect.bottom - 4;
          below ||= rect.bottom > visibleBottom + 4;
          if (above && below) break;
        }
      }
      const top = Math.round(headingsRect.bottom - containerRect.top + 8);
      setHiddenAppointments((current) =>
        current.above === above && current.below === below && current.top === top
          ? current
          : { above, below, top },
      );
    };
    const scheduleUpdate = () => {
      if (frame === null) frame = requestAnimationFrame(update);
    };
    scheduleUpdate();
    container.addEventListener("scroll", scheduleUpdate, { passive: true });
    container.addEventListener("transitionend", scheduleUpdate);
    window.addEventListener("resize", scheduleUpdate);
    const observer = new ResizeObserver(scheduleUpdate);
    observer.observe(container);
    observer.observe(headings);
    const grid = container.querySelector(`.${styles.weekGrid}`);
    if (grid) observer.observe(grid);
    for (const stack of container.querySelectorAll(`.${styles.stack}`)) observer.observe(stack);
    for (const appointment of container.querySelectorAll("[data-appointment-id]")) {
      observer.observe(appointment);
      const content = appointment.querySelector(":scope > button");
      if (content) observer.observe(content);
    }
    return () => {
      container.removeEventListener("scroll", scheduleUpdate);
      container.removeEventListener("transitionend", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [canRead, visibleCalendar]);
  const eventTop = (minutes: number) => (minutes / 60 - firstHour) * hourHeight;
  function dragTargetAt(grid: HTMLElement, x: number, y: number) {
    const drag = appointmentDrag.current;
    if (!drag) return null;
    const column = Array.from(grid.querySelectorAll<HTMLElement>("[data-calendar-day]")).find(
      (element) => {
        const rect = element.getBoundingClientRect();
        return x >= rect.left && x < rect.right;
      },
    );
    const day = column?.dataset.calendarDay;
    const slot = column?.querySelector<HTMLElement>(`.${styles.hourSlot}`);
    if (!day || !slot || slot.getClientRects().length === 0) return null;
    const delta = ((y - slot.getBoundingClientRect().top - drag.grabY) / hourHeight) * 60;
    const steps = Math.sign(delta) * Math.round(Math.abs(delta) / dragStepMinutes);
    const minute = drag.startMinute + steps * dragStepMinutes;
    return minute >= firstHour * 60 && minute < lastHour * 60 ? { day, minute } : null;
  }

  function clearAppointmentDrag() {
    appointmentDrag.current = null;
    setDragPreview(null);
    setSlotVisible(false);
  }

  async function deleteAppointment(appointment: CalendarAppointment, close: () => void) {
    if (deletingAppointment || calendar.offline) return;
    const expected = {
      startsAt: appointment.startsAt,
      staffId: appointment.staffId,
      roomId: appointment.roomId,
    };
    const previous = deletionCommand.current;
    const command =
      previous?.appointmentId === appointment.id &&
      previous.expected.startsAt === expected.startsAt &&
      previous.expected.staffId === expected.staffId &&
      previous.expected.roomId === expected.roomId
        ? previous
        : { appointmentId: appointment.id, commandId: uuidv7(), expected };
    deletionCommand.current = command;
    setDeletingAppointment(true);
    try {
      const signal = new AbortController().signal;
      await mutate(
        (api, signal) =>
          deleteCalendarAppointment(
            api,
            signal,
            command.appointmentId,
            command.commandId,
            command.expected,
          ),
        signal,
      );
      deletionCommand.current = null;
      setDeletedAppointments((current) => new Set(current).add(command.appointmentId));
      close();
      setDetailAppointment(null);
      void calendar.refresh(query);
    } catch (cause) {
      toast.error(cause instanceof ApiError ? cause.message : "Не удалось подтвердить удаление.");
    } finally {
      setDeletingAppointment(false);
    }
  }

  async function savePlacement(
    expected: CalendarAppointment,
    commandId: string,
    placement: CalendarPlacement,
  ) {
    const signal = new AbortController().signal;
    await mutate(
      (api, signal) =>
        editCalendarAppointment(
          api,
          signal,
          expected.id,
          commandId,
          { startsAt: expected.startsAt, staffId: expected.staffId, roomId: expected.roomId },
          placement,
        ),
      signal,
    );
    if (detailAppointment?.id === expected.id) {
      const refreshed = await request(
        (api, signal) => getCalendarAppointment(api, signal, expected.id),
        signal,
      ).catch(() => null);
      setDetailAppointment((current) => (current?.id === expected.id ? refreshed : current));
    }
    const startsAt = Date.parse(placement.startsAt);
    const moved = startsAt !== Date.parse(expected.startsAt);
    const container = calendarRef.current;
    const card = container?.querySelector<HTMLElement>(
      `[data-appointment-id="${CSS.escape(expected.id)}"]`,
    );
    if (
      container &&
      card &&
      moved &&
      window.matchMedia("(min-width: 761px) and (prefers-reduced-motion: no-preference)").matches
    ) {
      const viewport = container.getBoundingClientRect();
      const source = card.getBoundingClientRect();
      pendingMove.current = {
        id: expected.id,
        queryKey,
        startsAt,
        left: source.left - viewport.left + container.scrollLeft,
        top: source.top - viewport.top + container.scrollTop,
      };
    }
    if (moved) {
      // Restore focus outside the source stack before closing the drop form.
      if (
        droppedAppointment?.appointment.id === expected.id &&
        card?.parentElement?.hasAttribute("data-stacked")
      ) {
        container?.focus({ preventScroll: true });
      }
      setExpanded(null);
      setHighlightedAppointment((current) => (current === expected.id ? null : current));
    }
    void calendar.refresh(query);
  }

  const previewStart =
    dragPreview && hoveredSlot
      ? instantFromMoscow(`${hoveredSlot.day}T${clockTime(hoveredSlot.minute)}`)
      : null;
  const dragMinute = dragPreview && slotVisible ? hoveredSlot?.minute : undefined;
  const previewDuration = dragPreview
    ? Date.parse(dragPreview.endsAt) - Date.parse(dragPreview.startsAt)
    : 0;
  const today = moscowDate(new Date());
  const formatDay = useCallback(
    (day: string) => fullDate.format(new Date(`${day}T09:00:00+03:00`)),
    [],
  );
  const openCreate = (value: string | null = null) => {
    setCreationFilters({
      ...(clientFilter
        ? { clientId: options?.clients.find((item) => item.id === clientFilter)?.id ?? "" }
        : {}),
      ...(staffFilter
        ? {
            staffId: options
              ? (options.staff.find((item) => item.id === staffFilter)?.id ?? "")
              : staffFilter,
          }
        : {}),
      ...(serviceFilter
        ? { serviceId: options?.services.find((item) => item.id === serviceFilter)?.id ?? "" }
        : {}),
      ...(roomFilter
        ? { roomId: options?.rooms.find((item) => item.id === roomFilter)?.id ?? "" }
        : {}),
    });
    setCreateAt(value);
    setFormOpen(true);
  };
  const filterFields =
    canFilter && options ? (
      <fieldset className={styles.filters}>
        <legend className={styles.visuallyHidden}>Фильтры расписания</legend>
        <div className={styles.staffFilter}>
          <div>
            <span>Преподаватель</span>
            <PaperSelect
              aria-label="Фильтр по преподавателю"
              value={staffFilter}
              placeholder="Все преподаватели"
              options={[
                { value: "", label: "Все преподаватели" },
                ...options.filterStaff.map((item) => ({ value: item.id, label: item.name })),
              ]}
              onValueChange={setStaffFilter}
            />
          </div>
          {options.filterStaff.some((item) => item.id === staff?.staffId) ? (
            <PaperButton
              aria-pressed={staffFilter === staff?.staffId}
              {...(staffFilter === staff?.staffId ? { variant: "primary" as const } : {})}
              onClick={() =>
                setStaffFilter(staffFilter === staff?.staffId ? "" : (staff?.staffId ?? ""))
              }
            >
              Моё
            </PaperButton>
          ) : null}
        </div>
        <div>
          <span>Клиент</span>
          <PaperSelect
            aria-label="Фильтр по клиенту"
            value={clientFilter}
            placeholder="Все клиенты"
            options={[
              { value: "", label: "Все клиенты" },
              ...options.filterClients.map((item) => ({ value: item.id, label: item.name })),
            ]}
            onValueChange={setClientFilter}
          />
        </div>
        <div>
          <span>Услуга</span>
          <PaperSelect
            aria-label="Фильтр по услуге"
            value={serviceFilter}
            placeholder="Все услуги"
            options={[
              { value: "", label: "Все услуги" },
              ...options.filterServices.map((item) => ({ value: item.id, label: item.name })),
            ]}
            onValueChange={setServiceFilter}
          />
        </div>
        <div>
          <span>Помещение</span>
          <PaperSelect
            aria-label="Фильтр по помещению"
            value={roomFilter}
            placeholder="Все помещения"
            options={[
              { value: "", label: "Все помещения" },
              ...options.filterRooms.map((item) => ({ value: item.id, label: item.name })),
            ]}
            onValueChange={setRoomFilter}
          />
        </div>
        <div className={styles.resetFilter}>
          <PaperButton
            disabled={!staffFilter && !clientFilter && !serviceFilter && !roomFilter}
            aria-label={`Сбросить фильтры: ${[staffFilter, clientFilter, serviceFilter, roomFilter].filter(Boolean).length}`}
            onClick={() => {
              setStaffFilter("");
              setClientFilter("");
              setServiceFilter("");
              setRoomFilter("");
            }}
          >
            Сбросить
            {[staffFilter, clientFilter, serviceFilter, roomFilter].some(Boolean) ? (
              <span className={styles.filterCount} aria-hidden="true">
                {[staffFilter, clientFilter, serviceFilter, roomFilter].filter(Boolean).length}
              </span>
            ) : null}
          </PaperButton>
        </div>
      </fieldset>
    ) : null;

  if (!canRead)
    return (
      <div className={layout.page}>
        <h1>Расписание</h1>
        <p className={styles.error} role="alert">
          У вас нет доступа к расписанию.
        </p>
      </div>
    );

  return (
    <div className={`${layout.page} ${styles.page}`} data-fit-workspace="">
      <header className={layout.heading}>
        <div>
          <h1>Расписание</h1>
          <p className={styles.subtitle}>
            {weekLabel.formatRange(
              new Date(`${week}T09:00:00+03:00`),
              new Date(`${addDays(week, 6)}T09:00:00+03:00`),
            )}
          </p>
          <SnapshotLabel receivedAt={calendar.snapshotAt ?? null} />
        </div>
        <div className={styles.actions}>
          <PaperTooltip title="Помощь">
            <PaperButton
              iconOnly
              data-guide-target="calendar-help"
              aria-label="Помощь"
              icon={<Icon name="help" />}
              onClick={() => setHelpOpen(true)}
            />
          </PaperTooltip>
          <PaperTooltip title="Предыдущая неделя">
            <PaperButton
              iconOnly
              aria-label="Предыдущая неделя"
              icon={<Icon name="previous" />}
              onClick={() => setWeek(addDays(week, -7))}
            />
          </PaperTooltip>
          <PaperButton onClick={() => setWeek(weekStart(moscowDate(new Date())))}>
            Сегодня
          </PaperButton>
          <PaperTooltip title="Следующая неделя">
            <PaperButton
              iconOnly
              aria-label="Следующая неделя"
              icon={<Icon name="next" />}
              onClick={() => setWeek(addDays(week, 7))}
            />
          </PaperTooltip>
          {canPlan ? (
            <PaperButton
              data-guide-target="calendar-create"
              variant="primary"
              icon={<Icon name="plus" />}
              onClick={() => openCreate()}
            >
              Добавить
            </PaperButton>
          ) : null}
        </div>
      </header>
      {filterFields}
      {availability && !availability.hasSchedule ? (
        <p className={styles.notice}>Рабочий график не задан</p>
      ) : null}
      <div className={styles.calendarFrame}>
        {!calendar.calendar && calendar.error && !calendar.loading ? (
          <div className={styles.readFailure}>
            <p className={layout.inlineError} role="alert">
              {calendar.error}
            </p>
            <PaperButton onClick={retryCalendar}>Повторить</PaperButton>
          </div>
        ) : null}
        {hiddenAppointments.above ? (
          <div className={styles.scrollIndicator} style={{ top: hiddenAppointments.top }}>
            Занятия выше
          </div>
        ) : null}
        {hiddenAppointments.below ? (
          <div className={`${styles.scrollIndicator} ${styles.scrollIndicatorBottom}`}>
            Занятия ниже
          </div>
        ) : null}
        <div
          className={styles.loadingStatus}
          role="status"
          data-loading={
            calendar.loading ||
            (!initializedOwn && !calendar.error) ||
            (appointmentLink?.id === appointmentId && appointmentLink.status === "loading") ||
            undefined
          }
        >
          <span className={styles.srOnly}>
            {appointmentLink?.id === appointmentId && appointmentLink.status === "loading"
              ? "Открываем занятие…"
              : calendar.loading || (!initializedOwn && !calendar.error)
                ? "Загружаем расписание…"
                : ""}
          </span>
        </div>
        <div
          ref={calendarRef}
          className={styles.calendar}
          style={calendarStyle}
          data-guide-target="calendar-week"
          tabIndex={-1}
          aria-busy={calendar.loading}
        >
          <div ref={dayHeadingsRef} className={styles.dayHeadings}>
            <span className={styles.corner}>МСК</span>
            {days.map((day) => (
              <time
                key={day}
                className={`${day === today ? styles.todayHeading : ""}${slotVisible && hoveredSlot?.day === day ? ` ${styles.activeHeading}` : ""}`}
                dateTime={day}
                aria-current={day === today ? "date" : undefined}
              >
                <span>{weekdayLabel.format(new Date(`${day}T09:00:00+03:00`))}</span>
                <strong>{Number(day.slice(-2))}</strong>
              </time>
            ))}
          </div>
          {clientFilter ? (
            <section className={styles.vacationGrid} aria-label="Отпуска выбранного клиента">
              <span aria-hidden="true" />
              {days.map((day) => (
                <div key={day}>
                  {vacationsForDay(day).map((vacation) => (
                    <span className={styles.vacationBand} key={vacation.id}>
                      Клиент в отпуске
                    </span>
                  ))}
                </div>
              ))}
            </section>
          ) : null}
          <section
            className={styles.weekGrid}
            aria-label="Расписание на неделю"
            onMouseLeave={() => {
              if (!appointmentDrag.current) setSlotVisible(false);
            }}
            onBlurCapture={(event) => {
              if (
                !appointmentDrag.current &&
                !event.currentTarget.contains(event.relatedTarget as Node)
              )
                setSlotVisible(false);
            }}
            onDragOver={(event) => {
              if (!appointmentDrag.current) return;
              const target = dragTargetAt(event.currentTarget, event.clientX, event.clientY);
              setSlotVisible(target !== null);
              if (!target) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setHoveredSlot((current) =>
                current?.day === target.day && current.minute === target.minute ? current : target,
              );
            }}
            onDragLeave={(event) => {
              if (
                appointmentDrag.current &&
                !event.currentTarget.contains(event.relatedTarget as Node)
              )
                setSlotVisible(false);
            }}
            onDrop={(event) => {
              const appointment = appointmentDrag.current?.appointment;
              if (!appointment) return;
              event.preventDefault();
              const target = dragTargetAt(event.currentTarget, event.clientX, event.clientY);
              clearAppointmentDrag();
              if (!target) return;
              const start = instantFromMoscow(`${target.day}T${clockTime(target.minute)}`);
              if (!start || Date.parse(start) === Date.parse(appointment.startsAt)) return;
              const point = new DOMRect(event.clientX, event.clientY, 0, 0);
              setDroppedAppointment({
                appointment,
                startsAt: start,
                anchor: { getBoundingClientRect: () => point },
              });
            }}
          >
            <canvas ref={dragImage} width={1} height={1} className={styles.dragImage} inert />
            <div
              aria-hidden="true"
              className={styles.slotHighlight}
              data-visible={slotVisible || undefined}
              data-drop-target={dragPreview !== null || undefined}
              style={{
                transform: `translate(${Math.max(0, days.indexOf(hoveredSlot?.day ?? "")) * 100}%, ${eventTop(hoveredSlot?.minute ?? firstHour * 60)}px)`,
                ...(dragPreview && {
                  ...appointmentColors(dragPreview),
                  height: (previewDuration / 3_600_000) * hourHeight,
                }),
              }}
            >
              {dragPreview && previewStart ? (
                <div className={styles.dragPreview}>
                  <strong>
                    {dragPreview.participants.map((person) => person.clientName).join(" + ")}
                  </strong>
                  <span>
                    {timeLabel.format(new Date(previewStart))}–
                    {timeLabel.format(new Date(Date.parse(previewStart) + previewDuration))}
                  </span>
                  <span>{dragPreview.serviceName}</span>
                </div>
              ) : null}
            </div>
            <div className={styles.timeAxis}>
              {hours.map((hour, index) => (
                <span
                  key={hour}
                  className={
                    slotVisible && !dragPreview && hoveredSlot?.minute === hour * 60
                      ? styles.activeTime
                      : undefined
                  }
                  style={{ top: `${index * hourHeight}px` }}
                >
                  {dragMinute === hour * 60 || dragMinute === hour * 60 + dragStepMinutes
                    ? null
                    : clockTime(hour * 60)}
                </span>
              ))}
              {dragMinute !== undefined ? (
                <div className={styles.dragTime} style={{ top: eventTop(dragMinute) }}>
                  {clockTime(dragMinute)}
                </div>
              ) : null}
            </div>
            {days.map((day) => {
              const dayVacations = vacationsForDay(day);
              const dayWorking = workingByDay.get(day) ?? [];
              const staffBreaks = intervalsForDay(availability?.breaks ?? [], day);
              const staffVacations = intervalsForDay(availability?.vacations ?? [], day);
              const unavailableBands = [
                { intervals: staffBreaks, label: "Перерыв", className: styles.breakBand },
                { intervals: staffVacations, label: "Отпуск", className: styles.staffVacationBand },
              ];
              const unavailableLabels = unavailableBands.flatMap(({ intervals, label }) =>
                intervals.length
                  ? [`${label}: ${intervals.map((item) => item.label).join(", ")}`]
                  : [],
              );
              const entries = entriesByDay.get(day) ?? [];
              const groups = [...new Set(entries.map((entry) => entry.groupId))].map((id) =>
                entries.filter((entry) => entry.groupId === id),
              );
              return (
                <section
                  className={`${styles.dayColumn}${day === today ? ` ${styles.todayColumn}` : ""}`}
                  key={day}
                  aria-label={formatDay(day)}
                  aria-current={day === today ? "date" : undefined}
                  data-calendar-day={day}
                  onKeyDown={(event) => {
                    if (event.key === "Escape")
                      setExpanded((current) => (current?.startsWith(`${day}:`) ? null : current));
                  }}
                >
                  <div className={styles.mobileDayHeading}>
                    <strong>{formatDay(day)}</strong>
                    {canPlan ? (
                      <PaperTooltip title={`Добавить занятие: ${formatDay(day)}`}>
                        <PaperButton
                          iconOnly
                          aria-label={`Добавить занятие: ${formatDay(day)}`}
                          icon={<Icon name="plus" />}
                          onClick={() => openCreate(`${day}T10:00`)}
                        />
                      </PaperTooltip>
                    ) : null}
                  </div>
                  {availability ? (
                    <>
                      <p className={styles.mobileWorkingHours}>
                        {!availability.hasSchedule
                          ? "График не задан"
                          : dayWorking.length
                            ? `Рабочие часы: ${dayWorking.map((item) => item.label).join(", ")}`
                            : "Нет рабочих часов"}
                        {staffVacations.length
                          ? ` · Отпуск: ${staffVacations.map((item) => item.label).join(", ")}`
                          : ""}
                      </p>
                      <div
                        className={`${styles.availabilityLayer}${availability.hasSchedule ? ` ${styles.scheduledLayer}` : ""}`}
                        role="img"
                        aria-label={`Рабочий график: ${dayWorking.map((item) => item.label).join(", ") || (availability.hasSchedule ? "нет рабочих часов" : "не задан")}${unavailableLabels.map((label) => `. ${label}`).join("")}`}
                      >
                        {dayWorking.map((item) => (
                          <div
                            key={item.top}
                            className={styles.workingBand}
                            style={{
                              top: `${eventTop(item.top)}px`,
                              height: `${(item.height / 60) * hourHeight}px`,
                            }}
                          />
                        ))}
                        {unavailableBands.flatMap(({ intervals, label, className }) =>
                          intervals.map((item) => {
                            const top = Math.max(item.top, firstHour * 60);
                            const end = Math.min(item.top + item.height, lastHour * 60);
                            return top < end ? (
                              <div
                                key={`${label}:${item.top}`}
                                className={className}
                                style={{
                                  top: `${eventTop(top)}px`,
                                  height: `${((end - top) / 60) * hourHeight}px`,
                                }}
                              >
                                <span>
                                  {label} · {item.label}
                                </span>
                              </div>
                            ) : null;
                          }),
                        )}
                      </div>
                    </>
                  ) : null}
                  {hours.map((hour, index) =>
                    canPlan ? (
                      <button
                        type="button"
                        className={styles.hourSlot}
                        key={hour}
                        style={{ top: `${index * hourHeight}px` }}
                        aria-label={`Создать занятие: ${formatDay(day)}, ${String(hour).padStart(2, "0")}:00 МСК`}
                        onMouseEnter={() => {
                          setHoveredSlot({ day, minute: hour * 60 });
                          setSlotVisible(true);
                        }}
                        onFocus={() => {
                          setHoveredSlot({ day, minute: hour * 60 });
                          setSlotVisible(true);
                        }}
                        onClick={() => openCreate(`${day}T${String(hour).padStart(2, "0")}:00`)}
                      />
                    ) : (
                      <span
                        className={styles.hourLine}
                        key={hour}
                        style={{ top: `${index * hourHeight}px` }}
                      />
                    ),
                  )}
                  {dayVacations.map((vacation) => (
                    <div className={styles.mobileVacation} key={vacation.id}>
                      Клиент в отпуске
                    </div>
                  ))}
                  {groups.map((group) => {
                    const first = group[0];
                    if (!first) return null;
                    const stackKey = `${day}:${first.groupId}`;
                    const highlighted = group.some(
                      (entry) => entry.appointment.id === highlightedAppointment,
                    );
                    const open = group.length > 1 && (expanded === stackKey || highlighted);
                    const top = eventTop(first.top);
                    const end = Math.max(
                      ...group.map((entry) => eventTop(entry.top + entry.height)),
                    );
                    const height = end - top;
                    const anchorLane = Math.min(first.lanes - 1, days.indexOf(day));
                    const stackStyle = {
                      "--event-top": `${top}px`,
                      "--event-height": `${height}px`,
                      "--stack-lanes": first.lanes,
                      "--stack-anchor": anchorLane,
                    } as CSSProperties;
                    return (
                      <fieldset
                        key={first.groupId}
                        className={styles.stack}
                        aria-label={`Стек занятий: ${group.length}`}
                        style={stackStyle}
                        data-open={open || undefined}
                        data-highlighted={highlighted || undefined}
                        data-stacked={group.length > 1 || undefined}
                        onMouseEnter={() => {
                          if (group.length > 1) setExpanded(stackKey);
                        }}
                        onMouseLeave={(event) => {
                          if (
                            !event.currentTarget.contains(document.activeElement) &&
                            !event.currentTarget.querySelector("[data-result-open]")
                          )
                            setExpanded((current) => (current === stackKey ? null : current));
                        }}
                        onFocus={() => {
                          if (group.length > 1) setExpanded(stackKey);
                        }}
                        onBlur={(event) => {
                          if (
                            !event.currentTarget.contains(event.relatedTarget as Node) &&
                            !event.currentTarget.matches(":hover") &&
                            !event.currentTarget.querySelector("[data-result-open]")
                          )
                            setExpanded((current) => (current === stackKey ? null : current));
                        }}
                      >
                        {group.length > 1 ? (
                          <span className={styles.stackCount} aria-hidden="true">
                            {group.length}
                          </span>
                        ) : null}
                        {group.map(
                          ({ appointment, top: minuteTop, height: duration, lane, lanes }) => {
                            const cardHeight = (duration / 60) * hourHeight;
                            const offset = lane * Math.min(3, 6 / Math.max(1, lanes - 1));
                            const cardStyle = {
                              ...appointmentColors(appointment),
                              "--stack-top": `${eventTop(minuteTop) - top}px`,
                              "--stack-card-height": `${cardHeight}px`,
                              "--stack-left": `${offset}px`,
                              "--stack-expanded-lane": lane - anchorLane,
                            } as CSSProperties;
                            const label = `${timeLabel.format(new Date(appointment.startsAt))}–${timeLabel.format(new Date(appointment.endsAt))}, ${appointment.serviceName}${appointment.isConsultation ? ", консультация" : ""}, ${appointment.participants.map((person) => `${person.clientName}: ${statusLabels[person.status]}`).join(" и ")}, ${appointment.staffName}${appointment.roomName ? ` · ${appointment.roomName}` : ""}`;
                            const canOpenResult = canEditResult(appointment);
                            return (
                              <fieldset
                                key={appointment.id}
                                data-appointment-id={appointment.id}
                                data-dragging={dragPreview?.id === appointment.id || undefined}
                                className={styles.appointment}
                                aria-label={label}
                                data-highlighted={
                                  highlightedAppointment === appointment.id || undefined
                                }
                                onTransitionEnd={(event) => {
                                  if (
                                    event.target === event.currentTarget &&
                                    event.propertyName === "transform" &&
                                    highlightedAppointment === appointment.id
                                  )
                                    event.currentTarget.scrollIntoView({
                                      block: "center",
                                      inline: "nearest",
                                    });
                                }}
                                data-result-open={
                                  resultAppointment?.id === appointment.id || undefined
                                }
                                style={cardStyle}
                                onMouseEnter={(event) =>
                                  measureAppointmentWidth(event.currentTarget)
                                }
                                onFocus={(event) => measureAppointmentWidth(event.currentTarget)}
                                onMouseLeave={(event) => restoreStackWidth(event.currentTarget)}
                                onBlur={(event) => {
                                  if (!event.currentTarget.contains(event.relatedTarget as Node))
                                    restoreStackWidth(event.currentTarget);
                                }}
                                data-stack-lane={lane}
                                data-expand-left={days.indexOf(day) >= days.length / 2 || undefined}
                                data-size={
                                  cardHeight < 32 ? "tiny" : cardHeight < 72 ? "compact" : "full"
                                }
                                data-details={
                                  cardHeight < 32 ? "primary" : cardHeight < 48 ? "service" : "full"
                                }
                              >
                                <button
                                  type="button"
                                  className={styles.appointmentContent}
                                  draggable={
                                    canEditPlacement(appointment) &&
                                    appointment.participants[0]?.status === "scheduled" &&
                                    !droppedAppointment &&
                                    !calendar.offline
                                  }
                                  onDragStart={(event) => {
                                    const slot = event.currentTarget
                                      .closest("[data-calendar-day]")
                                      ?.querySelector<HTMLElement>(`.${styles.hourSlot}`);
                                    if (
                                      !event.currentTarget.draggable ||
                                      !slot?.getClientRects().length
                                    ) {
                                      event.preventDefault();
                                      return;
                                    }
                                    appointmentDrag.current = {
                                      appointment,
                                      startMinute: Math.floor(minuteTop),
                                      grabY: event.clientY - slot.getBoundingClientRect().top,
                                    };
                                    setDragPreview(appointment);
                                    setSlotVisible(false);
                                    event.dataTransfer.effectAllowed = "move";
                                    event.dataTransfer.setData(
                                      "application/x-melodytrack-appointment",
                                      appointment.id,
                                    );
                                    if (dragImage.current)
                                      event.dataTransfer.setDragImage(dragImage.current, 0, 0);
                                  }}
                                  onDragEnd={clearAppointmentDrag}
                                  aria-label={
                                    group.length > 1
                                      ? `${label}. Пересекающихся занятий: ${group.length}`
                                      : label
                                  }
                                  aria-expanded={group.length > 1 ? open : undefined}
                                  onClick={() => {
                                    if (group.length > 1) setExpanded(stackKey);
                                    setDetailAppointment(appointment);
                                  }}
                                >
                                  <strong>
                                    {appointment.participants
                                      .map((person) => person.clientName)
                                      .join(" + ")}
                                  </strong>
                                  <span className={styles.appointmentTime}>
                                    {timeLabel.format(new Date(appointment.startsAt))}–
                                    {timeLabel.format(new Date(appointment.endsAt))}
                                  </span>
                                  <span>{appointment.serviceName}</span>
                                  <small>
                                    {appointment.staffName}
                                    {appointment.roomName ? ` · ${appointment.roomName}` : ""}
                                  </small>
                                </button>
                                {canOpenResult ? (
                                  <AppointmentResultPopover
                                    appointment={appointment}
                                    open={resultAppointment?.id === appointment.id}
                                    pendingCommand={calendar.pendingResults[appointment.id] ?? null}
                                    onOpenChange={(next) => {
                                      if (resultSavingId && resultSavingId !== appointment.id)
                                        return;
                                      setResultAppointment(next ? appointment : null);
                                    }}
                                    onBusyChange={(busy) =>
                                      setResultSavingId((current) =>
                                        busy
                                          ? appointment.id
                                          : current === appointment.id
                                            ? null
                                            : current,
                                      )
                                    }
                                    online={!calendar.offline}
                                    onSubmit={(command) =>
                                      calendar.saveResults(appointment.id, command)
                                    }
                                  />
                                ) : null}
                              </fieldset>
                            );
                          },
                        )}
                      </fieldset>
                    );
                  })}
                  {entries.length === 0 ? <p className={styles.emptyDay}>Нет занятий</p> : null}
                </section>
              );
            })}
          </section>
        </div>
      </div>
      <PaperDrawer
        open={appointmentDetails !== null}
        title={appointmentDetails?.serviceName ?? "Занятие"}
        onClose={() => {
          if (deletingAppointment) return;
          setDetailAppointment(null);
          setEditStartsAt(null);
          setEditResult(false);
          setSeriesAction(null);
        }}
        footer={
          appointmentDetails ? (
            <>
              {canManagePlacement(appointmentDetails) ? (
                <div className={styles.appointmentDelete}>
                  <PaperConfirm
                    key={appointmentDetails.id}
                    trigger={
                      <PaperButton variant="danger" onClick={() => setDeleteScope("single")}>
                        Удалить
                      </PaperButton>
                    }
                    title="Удалить ошибочную запись?"
                    confirmLabel="Удалить"
                    disabled={calendar.offline}
                    loading={deletingAppointment}
                    controls={
                      detailsWeeklyPlan &&
                      (staff?.role === "administrator" || staff?.role === "superuser") ? (
                        <PaperSelect
                          aria-label="Какие занятия удалить"
                          value={deleteScope}
                          disabled={deletingAppointment}
                          options={[
                            { value: "single", label: "Только это занятие" },
                            { value: "following", label: "Это и последующие" },
                          ]}
                          onValueChange={setDeleteScope}
                        />
                      ) : null
                    }
                    onConfirm={(close) => {
                      if (deleteScope === "following") {
                        close();
                        setSeriesAction("delete");
                      } else {
                        void deleteAppointment(appointmentDetails, close);
                      }
                    }}
                  >
                    {deleteScope === "following"
                      ? "Занятия исчезнут из расписания, история сохранится."
                      : "Занятие исчезнет из расписания, история сохранится."}
                  </PaperConfirm>
                </div>
              ) : null}
              {canEditResult(appointmentDetails) ? (
                <PaperButton disabled={deletingAppointment} onClick={() => setEditResult(true)}>
                  Изменить результат
                </PaperButton>
              ) : null}
              {canEditPlacement(appointmentDetails) || canEditSeries(appointmentDetails) ? (
                <PaperButton
                  variant="primary"
                  disabled={deletingAppointment}
                  onClick={() => {
                    setDetailAppointment(appointmentDetails);
                    setEditStartsAt(appointmentDetails.startsAt);
                  }}
                >
                  Редактировать
                </PaperButton>
              ) : null}
            </>
          ) : undefined
        }
      >
        {appointmentDetails ? (
          <div className={styles.appointmentDetails}>
            <div className={styles.appointmentSchedule}>
              <Icon name="calendar" size={22} />
              <div>
                <p className={styles.appointmentDate}>
                  {fullDate.format(new Date(appointmentDetails.startsAt))}
                </p>
                <p className={styles.appointmentHours}>
                  <time dateTime={appointmentDetails.startsAt}>
                    {timeLabel.format(new Date(appointmentDetails.startsAt))}
                  </time>
                  –
                  <time dateTime={appointmentDetails.endsAt}>
                    {timeLabel.format(new Date(appointmentDetails.endsAt))}
                  </time>
                </p>
                <p className={styles.appointmentMeta}>
                  {(Date.parse(appointmentDetails.endsAt) -
                    Date.parse(appointmentDetails.startsAt)) /
                    60_000}{" "}
                  мин
                </p>
              </div>
            </div>
            <dl className={styles.appointmentPlacement}>
              <div>
                <dt>
                  <Icon name="staff" size={16} /> Преподаватель
                </dt>
                <dd>{appointmentDetails.staffName}</dd>
              </div>
              <div>
                <dt>
                  <Icon name="rooms" size={16} /> Помещение
                </dt>
                <dd>{appointmentDetails.roomName ?? "Без помещения"}</dd>
              </div>
              {detailsWeeklyPlan ? (
                <div className={styles.appointmentSeries}>
                  <dt>
                    <Icon name="calendar" size={16} /> Серия занятий
                  </dt>
                  <dd>
                    {detailsWeeklyPlan
                      .flatMap((minute, day) => {
                        if (minute < 0) return [];
                        const hour = String(Math.floor(minute / 60)).padStart(2, "0");
                        const minuteLabel = String(minute % 60).padStart(2, "0");
                        return [`${weekdayNames[day]}\u00a0${hour}:${minuteLabel}`];
                      })
                      .join(" · ")}
                    {appointmentDetails.seriesEnded ? " · Завершена" : null}
                  </dd>
                </div>
              ) : null}
            </dl>
            {detailsWeeklyPlan &&
            !appointmentDetails.seriesEnded &&
            (staff?.role === "administrator" || staff?.role === "superuser") &&
            canManagePlacement(appointmentDetails) ? (
              <div className={styles.seriesActions}>
                {appointmentDetails.seriesEndsOn ? (
                  <PaperButton
                    disabled={calendar.offline}
                    onClick={() => setSeriesAction("extend")}
                  >
                    Продлить серию
                  </PaperButton>
                ) : null}
                <PaperButton disabled={calendar.offline} onClick={() => setSeriesAction("end")}>
                  Завершить серию
                </PaperButton>
              </div>
            ) : null}
            <section className={styles.appointmentParticipants}>
              <h3>Участники</h3>
              <ul>
                {appointmentDetails.participants.map((participant) => (
                  <li key={participant.clientId}>
                    <span>{participant.clientName}</span>
                    <PaperBadge {...statusBadges[participant.status]}>
                      {statusLabels[participant.status]}
                    </PaperBadge>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        ) : null}
        {appointmentDetails && editStartsAt ? (
          <AppointmentPlacementDrawer
            appointment={detailAppointment ?? appointmentDetails}
            initialStartsAt={editStartsAt}
            options={options}
            online={!calendar.offline}
            singleEditable={canEditPlacement(appointmentDetails)}
            onSeriesApplied={
              canEditSeries(appointmentDetails)
                ? () => {
                    setEditStartsAt(null);
                    setDetailAppointment(null);
                    void calendar.refresh(query);
                    toast.success("Серия обновлена");
                  }
                : undefined
            }
            onClose={() => setEditStartsAt(null)}
            onSave={(commandId, placement) =>
              savePlacement(detailAppointment ?? appointmentDetails, commandId, placement)
            }
          />
        ) : null}
        {appointmentDetails && editResult ? (
          <AppointmentResultPopover
            inDrawer
            appointment={appointmentDetails}
            open
            online={!calendar.offline}
            pendingCommand={calendar.pendingResults[appointmentDetails.id] ?? null}
            onOpenChange={setEditResult}
            onSubmit={(command) => calendar.saveResults(appointmentDetails.id, command)}
          />
        ) : null}
        {appointmentDetails && seriesAction ? (
          <AppointmentSeriesDrawer
            key={appointmentDetails.id + seriesAction}
            appointment={appointmentDetails}
            mode={seriesAction}
            options={options}
            online={!calendar.offline}
            onClose={() => setSeriesAction(null)}
            onApplied={() => {
              setSeriesAction(null);
              setDetailAppointment(null);
              void calendar.refresh(query);
              toast.success(
                seriesAction === "extend"
                  ? "Серия продлена"
                  : seriesAction === "delete"
                    ? "Занятия удалены"
                    : "Серия завершена",
              );
            }}
          />
        ) : null}
      </PaperDrawer>
      {droppedAppointment ? (
        <AppointmentPlacementDrawer
          appointment={droppedAppointment.appointment}
          initialStartsAt={droppedAppointment.startsAt}
          dropAnchor={droppedAppointment.anchor}
          options={options}
          online={!calendar.offline}
          onSeriesApplied={
            canEditSeries(droppedAppointment.appointment)
              ? () => {
                  setDroppedAppointment(null);
                  setExpanded(null);
                  void calendar.refresh(query);
                  toast.success("Серия обновлена");
                }
              : undefined
          }
          onClose={() => setDroppedAppointment(null)}
          onSave={(commandId, placement) =>
            savePlacement(droppedAppointment.appointment, commandId, placement)
          }
        />
      ) : null}
      {canPlan ? (
        <AppointmentDialog
          open={formOpen}
          initialStartsAt={createAt}
          initialFilters={creationFilters}
          onClose={() => setFormOpen(false)}
          onSaved={(notice) => {
            setFormOpen(false);
            if (notice) toast.info(notice);
            void calendar.refresh(query);
          }}
        />
      ) : null}
      <PaperDialog
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title="Календарь · краткая справка"
        footer={<PaperButton onClick={() => setHelpOpen(false)}>Закрыть</PaperButton>}
      >
        <div className={styles.help}>
          <p>
            Неделя отображается по московскому времени. Используйте стрелки для перехода между
            неделями. «Моё» переключает собственное расписание, «Сбросить» снимает фильтры. Отпуск
            клиента виден только при выборе этого клиента и не блокирует занятия преподавателя с
            другими клиентами.
          </p>
          <p>
            При выборе преподавателя фон показывает его рабочие часы с учётом разовых изменений,
            перерывов и отпусков. Приглушённые участки — нерабочее время, штриховка — отпуск. На
            телефоне рабочие часы указаны под датой дня.
          </p>
          <p>
            Нажмите «Добавить» или нужный час в сетке, чтобы создать разовое занятие для одного или
            двух клиентов. На телефоне используйте плюс в заголовке дня. Длительность берётся из
            услуги. Время начала можно изменить в форме. Сервер проверяет рабочий график и занятость
            при сохранении.
          </p>
          <p>
            При перетаскивании занятие перемещается с шагом 10 минут. Время начала показано на шкале
            слева. После отпускания карточки его можно уточнить в форме переноса.
          </p>
          <p>
            Выбранные фильтры подставляются в форму нового занятия. Клиент заполняется первым
            участником; поля можно изменить перед сохранением.
          </p>
          <p>
            Для бессрочной серии включите «Повторять каждую неделю», выберите дни и время занятий и
            оставьте последнюю дату пустой. Календарь будет продлевать серию каждый месяц.
          </p>
          <p>
            Команды из очереди ещё не считаются принятыми. Проверьте конфликт и повторите отправку
            после обновления расписания.
          </p>
        </div>
      </PaperDialog>
    </div>
  );
}

function AppointmentDialog({
  open,
  initialStartsAt,
  initialFilters,
  onClose,
  onSaved,
}: {
  open: boolean;
  initialStartsAt: string | null;
  initialFilters: CreationFilters;
  onClose: () => void;
  onSaved: (notice?: string) => void;
}) {
  const formId = useId();
  const calendar = useCalendarOffline();
  const { status, staff, mutate } = useStaffSession();
  const id = useRef(uuidv7());
  const initialized = useRef(false);
  const draftWrites = useRef<Promise<void>>(Promise.resolve());
  const draftCleared = useRef(false);
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  const [clientIds, setClientIds] = useState<string[]>(["", ""]);
  const [secondClientVisible, setSecondClientVisible] = useState(false);
  const [serviceId, setServiceId] = useState("");
  const [staffId, setStaffId] = useState("");
  const [roomId, setRoomId] = useState("");
  const [startsAt, setStartsAt] = useState(() => moscowInput(new Date(), true));
  const [repeat, setRepeat] = useState(false);
  const [endsOn, setEndsOn] = useState<string | null>(null);
  const [repeatDays, setRepeatDays] = useState<number[] | null>(null);
  const [repeatTimes, setRepeatTimes] = useState<Partial<Record<number, string>>>({});
  const [seriesPending, setSeriesPending] = useState<CreateSeriesCommand | null>(null);
  const [conflictsOpen, setConflictsOpen] = useState(false);
  const [seriesPreview, setSeriesPreview] = useState<{
    key: string;
    conflicts: SeriesConflict[];
    resolutions: NonNullable<CreateSeriesCommand["resolutions"]>;
    choices: Record<number, { action: string; staffId?: string; start?: string }>;
  } | null>(null);
  const [restored, setRestored] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clearingDraft, setClearingDraft] = useState(false);
  const [uncertainCommand, setUncertainCommand] = useState<ReturnType<typeof createCommand> | null>(
    null,
  );
  const options = calendar.options;
  const onlineFallback = status === "authenticated" && browserOnline && !calendar.ready;
  const canCreate = calendar.ready || onlineFallback;
  const selectedService = options?.services.find((item) => item.id === serviceId);
  const startInstant = instantFromMoscow(startsAt);
  const startsOn = startsAt.split("T")[0] ?? "";
  const firstWeekday = startInstant ? (new Date(`${startsOn}T12:00:00Z`).getUTCDay() + 6) % 7 : 0;
  const activeDays = repeatDays ?? [firstWeekday];
  const weeklyTimes = weekdayNames.map((_, day) => repeatTimes[day] ?? startsAt.slice(11));
  const weeklyStartMinutes = weeklyTimes.map((time, day) => {
    const value = parseTime(time);
    return activeDays.includes(day) && value ? Number(value.hour) * 60 + Number(value.minute) : -1;
  });
  const seriesKey = JSON.stringify([
    clientIds,
    serviceId,
    staffId,
    roomId,
    startsOn,
    endsOn,
    weeklyStartMinutes,
  ]);
  const preview = seriesPreview?.key === seriesKey ? seriesPreview : null;
  const allConflictsSkipped =
    preview?.conflicts.every((item) => preview.choices[item.number]?.action === "skip") ?? false;
  const allConflictsResolved =
    preview?.conflicts.every((item) => {
      const choice = preview.choices[item.number];
      if (choice?.action === "skip") return true;
      if (choice?.action === "staff") return item.canReplaceStaff && Boolean(choice.staffId);
      return (
        item.canMove &&
        choice?.action === "move" &&
        Boolean(choice.start && instantFromMoscow(choice.start)) &&
        choice.start !== moscowInput(item.startsAt)
      );
    }) ?? true;
  const updateConflictChoice = (
    number: number,
    choice: NonNullable<typeof preview>["choices"][number],
  ) => {
    setSeriesPreview((current) =>
      current ? { ...current, choices: { ...current.choices, [number]: choice } } : current,
    );
  };
  const showConflicts = open && repeat && conflictsOpen && preview !== null;
  const canRepeat = staff?.role === "administrator" || staff?.role === "superuser";
  const calculatedEnd =
    startInstant && selectedService
      ? new Date(new Date(startInstant).getTime() + selectedService.durationMinutes * 60_000)
      : null;
  useEffect(() => {
    const online = () => setBrowserOnline(true);
    const offline = () => setBrowserOnline(false);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  }, []);
  useEffect(() => {
    if (!open) {
      initialized.current = false;
      setRestored(false);
      setRepeat(false);
      setEndsOn(null);
      setRepeatDays(null);
      setRepeatTimes({});
      setSeriesPreview(null);
      setConflictsOpen(false);
      return;
    }
    let active = true;
    if (calendar.unknownCommand) {
      const command = calendar.unknownCommand;
      setClientIds([command.clientIds[0] ?? "", command.clientIds[1] ?? ""]);
      setSecondClientVisible(Boolean(command.clientIds[1]));
      setServiceId(command.serviceId);
      setStaffId(command.staffId);
      setRoomId(command.roomId ?? "");
      setStartsAt(moscowInput(new Date(command.startsAt)));
      setUncertainCommand(command);
      setRestored(true);
      initialized.current = true;
      return () => {
        active = false;
      };
    }
    if (initialized.current) return;
    const restore = (draft: CalendarDraft | null) => {
      draftCleared.current = draft === null;
      setHasDraft(draft !== null);
      id.current =
        initialStartsAt || Object.keys(initialFilters).length
          ? uuidv7()
          : (draft?.commandId ?? uuidv7());
      const clients = [draft?.clientIds[0] ?? "", draft?.clientIds[1] ?? ""];
      if (initialFilters.clientId !== undefined) {
        clients[0] = initialFilters.clientId;
        if (clients[1] === initialFilters.clientId) clients[1] = "";
      }
      setClientIds(clients);
      setSecondClientVisible(Boolean(clients[1]));
      setServiceId(initialFilters.serviceId ?? draft?.serviceId ?? "");
      setStaffId(initialFilters.staffId ?? draft?.staffId ?? "");
      setRoomId(initialFilters.roomId ?? draft?.roomId ?? "");
      setStartsAt(
        initialStartsAt ??
          (draft?.startsAt ? moscowInput(new Date(draft.startsAt)) : moscowInput(new Date(), true)),
      );
      initialized.current = true;
      setRestored(true);
    };
    if (!calendar.ready) {
      if (status === "authenticated" && browserOnline) {
        restore(null);
      }
      return;
    }
    void calendar
      .readDraft()
      .then((draft) => {
        if (!active) return;
        restore(draft);
      })
      .catch(() => {
        if (active) {
          restore(null);
          setHasDraft(true);
          setError("Не удалось восстановить черновик на устройстве.");
        }
      });
    return () => {
      active = false;
    };
  }, [
    open,
    initialStartsAt,
    initialFilters,
    calendar.ready,
    calendar.unknownCommand,
    calendar.readDraft,
    status,
    browserOnline,
  ]);
  useEffect(() => {
    if (open) void calendar.loadOptions(clientIds[0] || undefined);
  }, [open, clientIds[0], calendar.loadOptions]);
  const draft: CalendarDraft = {
    commandId: id.current,
    clientIds: clientIds.filter(Boolean),
    serviceId,
    staffId,
    roomId: roomId || null,
    startsAt: instantFromMoscow(startsAt) ?? "",
  };
  useEffect(() => {
    const draft: CalendarDraft = {
      commandId: id.current,
      clientIds: clientIds.filter(Boolean),
      serviceId,
      staffId,
      roomId: roomId || null,
      startsAt: instantFromMoscow(startsAt) ?? "",
    };
    if (
      open &&
      restored &&
      calendar.ready &&
      !uncertainCommand &&
      !draftCleared.current &&
      (draft.clientIds.length || serviceId || staffId || roomId || draft.startsAt)
    ) {
      draftWrites.current = draftWrites.current
        .then(() => calendar.saveDraft(draft))
        .catch(() => setError("Черновик не удалось сохранить на устройстве."));
    }
  }, [
    open,
    restored,
    calendar.ready,
    uncertainCommand,
    clientIds,
    serviceId,
    staffId,
    roomId,
    startsAt,
    calendar.saveDraft,
  ]);
  const uniqueClients = clientIds[0] && clientIds[1] ? clientIds[0] !== clientIds[1] : true;
  const canSubmit = Boolean(
    restored &&
      canCreate &&
      !busy &&
      !calendar.saving &&
      !clearingDraft &&
      (uncertainCommand
        ? status === "authenticated" && browserOnline
        : options &&
          clientIds[0] &&
          uniqueClients &&
          selectedService &&
          staffId &&
          draft.startsAt &&
          startInstant) &&
      (!repeat ||
        (canRepeat &&
          browserOnline &&
          status === "authenticated" &&
          (endsOn === null || endsOn >= startsOn) &&
          activeDays.length > 0 &&
          activeDays.every((day) => parseTime(weeklyTimes[day]) !== null) &&
          (Boolean(seriesPending) || allConflictsResolved))),
  );
  const changeField = (setter: (value: string) => void, value: string) => {
    draftCleared.current = false;
    setHasDraft(true);
    id.current = uuidv7();
    setter(value);
    setError(null);
  };
  const setClient = (index: number, value: string) => {
    draftCleared.current = false;
    setHasDraft(true);
    id.current = uuidv7();
    setClientIds((current) => current.map((item, position) => (position === index ? value : item)));
    setError(null);
  };
  async function clearDraft() {
    if (
      !hasDraft ||
      !restored ||
      busy ||
      clearingDraft ||
      uncertainCommand ||
      calendar.unknownCommand ||
      seriesPending
    )
      return;
    setClearingDraft(true);
    setError(null);
    draftCleared.current = true;
    try {
      await draftWrites.current;
      await calendar.removeDraft();
      id.current = uuidv7();
      setHasDraft(false);
      setClientIds([initialFilters.clientId ?? "", ""]);
      setSecondClientVisible(false);
      setServiceId(initialFilters.serviceId ?? "");
      setStaffId(initialFilters.staffId ?? "");
      setRoomId(initialFilters.roomId ?? "");
      setStartsAt(moscowInput(new Date(), true));
    } catch {
      draftCleared.current = false;
      setError("Не удалось удалить черновик занятия. Попробуйте ещё раз.");
    } finally {
      setClearingDraft(false);
    }
  }
  async function submit() {
    if (!canSubmit) return;
    const retryingUnknown = uncertainCommand !== null;
    const command =
      uncertainCommand ??
      createCommand({
        commandId: id.current,
        clientIds: clientIds.filter(Boolean),
        serviceId,
        staffId,
        roomId: roomId || null,
        startsAt: draft.startsAt,
      });
    if (repeat && !uncertainCommand) {
      const resolutions = new Map(preview?.resolutions.map((item) => [item.number, item]));
      const skipNumbers: number[] = [];
      for (const item of preview?.conflicts ?? []) {
        const choice = preview?.choices[item.number];
        const previous = resolutions.get(item.number);
        if (choice?.action === "skip") skipNumbers.push(item.number);
        if (choice?.action === "staff" && choice.staffId) {
          resolutions.set(item.number, {
            ...previous,
            number: item.number,
            staffId: choice.staffId,
          });
        }
        const instant = choice?.action === "move" && instantFromMoscow(choice.start ?? "");
        if (instant)
          resolutions.set(item.number, {
            ...previous,
            number: item.number,
            startsAt: new Date(instant),
          });
      }
      const series = seriesPending ?? {
        commandId: command.commandId,
        clientIds: command.clientIds,
        serviceId: command.serviceId,
        staffId: command.staffId,
        roomId: command.roomId,
        startsOn,
        endsOn,
        weeklyStartMinutes,
        skipNumbers,
        resolutions: [...resolutions.values()],
      };
      setBusy(true);
      setError(null);
      setSeriesPending(series);
      try {
        const result = await mutate(
          (api, signal) => createCalendarSeries(api, signal, series),
          new AbortController().signal,
        );
        setSeriesPending(null);
        if (result.seriesId === null) {
          setSeriesPreview({
            key: seriesKey,
            conflicts: result.conflicts,
            resolutions: series.resolutions ?? [],
            choices: Object.fromEntries(
              series.skipNumbers.map((number) => [number, { action: "skip" }]),
            ),
          });
          setConflictsOpen(true);
          return;
        }

        const skipped = new Set(series.skipNumbers);
        const applied = series.resolutions?.filter((item) => !skipped.has(item.number)) ?? [];
        const movedCount = applied.filter((item) => item.startsAt).length;
        const staffChangedCount = applied.filter(
          (item) => item.staffId && item.staffId !== series.staffId,
        ).length;
        const message =
          result.createdCount === 0
            ? "Все даты пропущены. Занятия не созданы."
            : "Серия занятий создана.";
        const notice = [
          message,
          movedCount > 0 ? `Перенесено: ${movedCount}.` : "",
          staffChangedCount > 0 ? `Заменён преподаватель: ${staffChangedCount}.` : "",
          skipped.size > 0 ? `Пропущено: ${skipped.size}.` : "",
        ]
          .filter(Boolean)
          .join(" ");
        draftCleared.current = true;
        setHasDraft(false);
        id.current = uuidv7();
        try {
          await draftWrites.current;
          await calendar.removeDraft();
        } catch {
          onSaved(`${notice} Сохранённый черновик очистить не удалось.`);
          return;
        }
        onSaved(notice);
      } catch (cause) {
        if (
          cause instanceof ApiError &&
          cause.status >= 400 &&
          cause.status < 500 &&
          cause.status !== 429
        ) {
          setSeriesPending(null);
          setSeriesPreview(null);
          id.current = uuidv7();
        }
        setError(cause instanceof Error ? cause.message : "Серию не удалось сохранить.");
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setUncertainCommand(command);
      const result = await calendar.create(command);
      draftCleared.current = true;
      setHasDraft(false);
      setUncertainCommand(null);
      id.current = uuidv7();
      setClientIds(["", ""]);
      setServiceId("");
      setStaffId("");
      setRoomId("");
      setStartsAt(moscowInput(new Date(), true));
      setSecondClientVisible(false);
      let cleanupWarning: string | undefined;
      try {
        await draftWrites.current;
        await calendar.removeDraft();
      } catch {
        cleanupWarning = result.queued
          ? "Занятие поставлено в очередь, но сохранённый черновик не удалось очистить. Проверьте поля перед следующей записью."
          : "Занятие создано, но сохранённый черновик не удалось очистить. Проверьте поля перед следующей записью.";
      }
      onSaved(
        cleanupWarning ??
          (result.queued
            ? "Нет подключения. Занятие сохранено только на устройстве и ожидает отправки."
            : undefined),
      );
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.status !== 429
      ) {
        setUncertainCommand(null);
        id.current = uuidv7();
        setError(`${cause.message} Исправьте данные или выберите другое время.`);
      } else if (cause instanceof CalendarSubmissionUnknownError || retryingUnknown) {
        setUncertainCommand(command);
        setError(
          cause instanceof Error
            ? `${cause.message} Ответ мог остаться неизвестным. Повторите ту же команду без изменений.`
            : "Ответ сервера неизвестен. Повторите исходную команду без изменений.",
        );
      } else {
        setUncertainCommand(null);
        id.current = uuidv7();
        setError(cause instanceof Error ? cause.message : "Команду не удалось сохранить.");
      }
    } finally {
      setBusy(false);
    }
  }
  function createCommand(command: CalendarDraft & { commandId: string }) {
    return command;
  }
  const close = () => {
    if (busy || clearingDraft) return;
    if (seriesPending) {
      setError("Результат отправки серии пока неизвестен. Повторите отправку без изменений.");
      return;
    }
    if (uncertainCommand && calendar.unknownCommand?.commandId !== uncertainCommand.commandId) {
      setError(
        "Сервер ещё не подтвердил результат, а команда пока не сохранена провайдером. Повторите исходную команду.",
      );
      return;
    }
    onClose();
  };
  return (
    <PaperDrawer
      open={open}
      onClose={close}
      title={repeat ? "Новая серия занятий" : "Новое разовое занятие"}
      footer={
        <div className={styles.formActions}>
          <PaperButton
            className={styles.clearDraft}
            variant="danger"
            onClick={() => void clearDraft()}
            disabled={
              !hasDraft ||
              !restored ||
              busy ||
              clearingDraft ||
              Boolean(uncertainCommand) ||
              Boolean(seriesPending) ||
              Boolean(calendar.unknownCommand)
            }
          >
            Удалить черновик
          </PaperButton>
          <PaperButton onClick={close} disabled={busy || clearingDraft}>
            Закрыть
          </PaperButton>
          <PaperButton
            form={formId}
            type="submit"
            variant="primary"
            loading={busy}
            disabled={!canSubmit}
          >
            {uncertainCommand || seriesPending
              ? "Повторить отправку"
              : repeat
                ? "Создать серию"
                : "Создать занятие"}
          </PaperButton>
        </div>
      }
    >
      <form
        id={formId}
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <fieldset
          className={styles.formFields}
          disabled={busy || clearingDraft || Boolean(uncertainCommand) || Boolean(seriesPending)}
        >
          <div>
            <div className={styles.clientField}>
              <label htmlFor={`${formId}-first-client`}>
                <span>
                  Клиент
                  <span className={layout.required} aria-hidden="true">
                    *
                  </span>
                </span>
              </label>
              <PaperSelect
                id={`${formId}-first-client`}
                aria-label="Первый клиент"
                aria-required="true"
                value={clientIds[0] ?? null}
                options={[
                  { value: "", label: "Выберите клиента" },
                  ...(options?.clients ?? []).map((item) => ({ value: item.id, label: item.name })),
                ]}
                onValueChange={(value) => {
                  setClient(0, value);
                  setError(null);
                }}
              />
              <div className={styles.clientAction}>
                {!secondClientVisible ? (
                  <PaperTooltip title="Добавить второго клиента">
                    <PaperButton
                      iconOnly
                      aria-label="Добавить второго клиента"
                      aria-expanded={false}
                      aria-controls={`${formId}-second-client-field`}
                      onClick={() => setSecondClientVisible(true)}
                    >
                      <Icon name="plus" />
                    </PaperButton>
                  </PaperTooltip>
                ) : null}
              </div>
            </div>
            <div
              id={`${formId}-second-client-field`}
              className={styles.secondClient}
              data-open={secondClientVisible}
              inert={!secondClientVisible}
              aria-hidden={!secondClientVisible}
            >
              <div className={styles.secondClientContent}>
                <div className={styles.clientField}>
                  <label htmlFor={`${formId}-second-client`}>Второй клиент</label>
                  <PaperSelect
                    id={`${formId}-second-client`}
                    aria-label="Второй клиент"
                    value={clientIds[1] ?? null}
                    options={[
                      { value: "", label: "Выберите клиента" },
                      ...(options?.clients ?? [])
                        .filter((item) => item.id !== clientIds[0])
                        .map((item) => ({ value: item.id, label: item.name })),
                    ]}
                    onValueChange={(value) => setClient(1, value)}
                  />
                  <div className={styles.clientAction}>
                    <PaperTooltip title="Убрать второго клиента">
                      <PaperButton
                        iconOnly
                        aria-label="Убрать второго клиента"
                        onClick={() => {
                          if (clientIds[1]) setClient(1, "");
                          setSecondClientVisible(false);
                          document.getElementById(`${formId}-first-client`)?.focus();
                        }}
                      >
                        <Icon name="close" />
                      </PaperButton>
                    </PaperTooltip>
                  </div>
                </div>
              </div>
            </div>
          </div>
          {!uniqueClients ? (
            <p className={styles.error} role="alert">
              Выберите двух разных клиентов.
            </p>
          ) : null}
          <label htmlFor={`${formId}-service`}>
            <span>
              Услуга
              <span className={layout.required} aria-hidden="true">
                *
              </span>
            </span>
            <PaperSelect
              id={`${formId}-service`}
              aria-label="Услуга занятия"
              aria-required="true"
              value={serviceId}
              options={[
                { value: "", label: "Выберите услугу" },
                ...(options?.services ?? []).map((item) => ({ value: item.id, label: item.name })),
              ]}
              onValueChange={(value) => changeField(setServiceId, value)}
            />
          </label>
          <label htmlFor={`${formId}-staff`}>
            <span>
              Преподаватель
              <span className={layout.required} aria-hidden="true">
                *
              </span>
            </span>
            <PaperSelect
              id={`${formId}-staff`}
              aria-label="Преподаватель занятия"
              aria-required="true"
              value={staffId}
              options={[
                { value: "", label: "Выберите преподавателя" },
                ...(options?.staff ?? []).map((item) => ({ value: item.id, label: item.name })),
              ]}
              onValueChange={(value) => changeField(setStaffId, value)}
            />
          </label>
          {clientIds[0] && options?.recentStaff.length ? (
            <div className={styles.recent}>
              <span>Недавно работали с клиентом</span>
              {options.recentStaff.slice(0, 5).map((item) => (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={staffId === item.id}
                  onClick={() => changeField(setStaffId, item.id)}
                >
                  {item.name}
                </button>
              ))}
            </div>
          ) : null}
          <label htmlFor={`${formId}-room`}>
            Помещение
            <PaperSelect
              id={`${formId}-room`}
              aria-label="Помещение занятия"
              value={roomId}
              options={[
                { value: "", label: "Без помещения" },
                ...(options?.rooms ?? []).map((item) => ({ value: item.id, label: item.name })),
              ]}
              onValueChange={(value) => changeField(setRoomId, value)}
            />
          </label>
          <label htmlFor={`${formId}-date`}>
            <span>
              {repeat ? "Начало серии" : "Дата занятия"}
              <span className={layout.required} aria-hidden="true">
                *
              </span>
            </span>
            <DateInput
              id={`${formId}-date`}
              aria-label="Дата начала занятия (обязательно)"
              value={startsAt.split("T")[0] || null}
              onChange={(value) =>
                changeField(setStartsAt, `${value ?? ""}T${startsAt.split("T")[1] ?? ""}`)
              }
            />
          </label>
          <div className={styles.appointmentTimes}>
            <label htmlFor={`${formId}-start`}>
              <span>
                Начало · МСК
                <span className={layout.required} aria-hidden="true">
                  *
                </span>
              </span>
              <TimeInput
                id={`${formId}-start`}
                aria-label="Время начала занятия (обязательно)"
                value={startsAt.split("T")[1] || null}
                onChange={(value) =>
                  changeField(setStartsAt, `${startsAt.split("T")[0] ?? ""}T${value ?? ""}`)
                }
              />
            </label>
            <label htmlFor={`${formId}-end`}>
              Окончание · МСК
              <PaperInput
                id={`${formId}-end`}
                aria-label="Время окончания занятия"
                disabled
                value={calculatedEnd ? timeLabel.format(calculatedEnd) : ""}
                placeholder="ЧЧ:ММ"
              />
            </label>
          </div>
          {canRepeat && !uncertainCommand ? (
            <div>
              <PaperCheckbox
                checked={repeat}
                disabled={Boolean(seriesPending)}
                onCheckedChange={(value) => {
                  setRepeat(value);
                  setSeriesPreview(null);
                  setError(null);
                  id.current = uuidv7();
                }}
              >
                Повторять каждую неделю
              </PaperCheckbox>
            </div>
          ) : null}
          {repeat ? (
            <>
              <label htmlFor={`${formId}-series-end`}>
                Последняя дата серии
                <DateInput
                  id={`${formId}-series-end`}
                  aria-label="Последняя дата серии"
                  value={endsOn}
                  min={startsOn}
                  placeholder="Бессрочно"
                  onChange={(value) => {
                    if (value === endsOn) return;
                    setEndsOn(value);
                    setSeriesPreview(null);
                    setConflictsOpen(false);
                    setError(null);
                    id.current = uuidv7();
                  }}
                />
              </label>
              <fieldset aria-label="Дни недели" className={styles.seriesDays}>
                {weekdayNames.map((label, day) => (
                  <div key={label} className={styles.seriesDay}>
                    <PaperCheckbox
                      checked={activeDays.includes(day)}
                      onCheckedChange={(checked) =>
                        setRepeatDays(
                          checked
                            ? [...activeDays, day].sort()
                            : activeDays.filter((item) => item !== day),
                        )
                      }
                    >
                      {label}
                    </PaperCheckbox>
                    <TimeInput
                      aria-label={`${label}, время начала по Москве`}
                      disabled={!activeDays.includes(day)}
                      value={weeklyTimes[day] || null}
                      onChange={(value) =>
                        setRepeatTimes((times) => ({ ...times, [day]: value ?? "" }))
                      }
                    />
                  </div>
                ))}
              </fieldset>
              {preview ? (
                <PaperButton onClick={() => setConflictsOpen(true)}>
                  Конфликтующие даты ({preview.conflicts.length})
                </PaperButton>
              ) : null}
            </>
          ) : null}
        </fieldset>
        {calendar.options === null && !calendar.optionsError ? (
          <p role="status">Загружаем варианты…</p>
        ) : null}
        {onlineFallback ? (
          <p className={styles.notice}>
            Локальное хранилище недоступно. Черновик не сохранится; занятие можно отправить только
            при подключении к серверу.
          </p>
        ) : null}
        {repeat && (!browserOnline || status !== "authenticated") ? (
          <p className={styles.notice}>Для создания серии подключитесь к сети.</p>
        ) : null}
        {calendar.offline && !repeat ? (
          <p className={styles.notice}>
            При отключённой сети команда сохранится в очереди на этом устройстве и будет отправлена
            позже.
          </p>
        ) : null}
        <div className={layout.errorSlot}>
          {error || calendar.optionsError ? (
            <p className={layout.inlineError} role="alert">
              {error ?? calendar.optionsError}
            </p>
          ) : uncertainCommand && !busy ? (
            <p className={styles.notice} role="status">
              {status === "authenticated" && browserOnline
                ? "Результат отправки пока не подтверждён. Повторите исходную команду без изменений."
                : "Подключитесь к сети, чтобы повторить исходную команду."}
            </p>
          ) : null}
        </div>
      </form>
      <PaperDrawer
        open={showConflicts}
        onClose={() => {
          if (!busy) setConflictsOpen(false);
        }}
        title="Конфликты серии"
        footer={
          <PaperButton
            variant="primary"
            loading={busy}
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {seriesPending ? "Повторить отправку" : "Создать серию"}
          </PaperButton>
        }
      >
        {preview ? (
          <div className={styles.seriesConflicts}>
            <PaperCheckbox
              checked={allConflictsSkipped}
              disabled={busy || Boolean(seriesPending)}
              onCheckedChange={(checked) =>
                setSeriesPreview({
                  ...preview,
                  choices: checked
                    ? Object.fromEntries(
                        preview.conflicts.map((item) => [item.number, { action: "skip" }]),
                      )
                    : {},
                })
              }
            >
              Пропустить все даты
            </PaperCheckbox>
            <fieldset aria-label="Даты с конфликтами" className={styles.seriesConflictDates}>
              {preview.conflicts.map((item) => {
                const choice = preview.choices[item.number];
                const disabled = busy || Boolean(seriesPending);
                const staffAtConflict =
                  preview.resolutions.find((resolution) => resolution.number === item.number)
                    ?.staffId ?? staffId;
                const replacementStaff = (options?.staff ?? []).filter(
                  (person) => person.id !== staffAtConflict,
                );
                const dateLabel = `${conflictDateLabel.format(item.startsAt)} · ${timeLabel.format(item.startsAt)}`;
                const [date, time] = (choice?.start ?? moscowInput(item.startsAt)).split("T");
                return (
                  <div key={item.number} className={styles.seriesConflictRow}>
                    <div>
                      <span className={styles.seriesConflictDate}>{dateLabel}</span>
                      <span className={styles.seriesConflictReason}>{item.message}</span>
                    </div>
                    <PaperSelect
                      aria-label={`Решение для ${dateLabel}`}
                      disabled={disabled}
                      value={choice?.action ?? ""}
                      options={[
                        { value: "", label: "Выберите действие" },
                        { value: "skip", label: "Пропустить дату" },
                        ...(item.canReplaceStaff && replacementStaff.length
                          ? [{ value: "staff", label: "Заменить преподавателя" }]
                          : []),
                        ...(item.canMove
                          ? [{ value: "move", label: "Перенести на другой слот" }]
                          : []),
                      ]}
                      onValueChange={(action) => updateConflictChoice(item.number, { action })}
                    />
                    {choice?.action === "staff" ? (
                      <PaperSelect
                        aria-label={`Новый преподаватель для ${dateLabel}`}
                        disabled={disabled}
                        value={choice.staffId ?? ""}
                        options={[
                          { value: "", label: "Выберите преподавателя" },
                          ...replacementStaff.map((person) => ({
                            value: person.id,
                            label: person.name,
                          })),
                        ]}
                        onValueChange={(staffId) =>
                          updateConflictChoice(item.number, { ...choice, staffId })
                        }
                      />
                    ) : null}
                    {choice?.action === "move" ? (
                      <div className={styles.appointmentTimes}>
                        <DateInput
                          aria-label={`Новая дата для ${dateLabel}`}
                          disabled={disabled}
                          value={date || null}
                          onChange={(value) =>
                            updateConflictChoice(item.number, {
                              ...choice,
                              start: `${value ?? ""}T${time ?? ""}`,
                            })
                          }
                        />
                        <TimeInput
                          aria-label={`Новое время для ${dateLabel}`}
                          disabled={disabled}
                          value={time || null}
                          onChange={(value) =>
                            updateConflictChoice(item.number, {
                              ...choice,
                              start: `${date ?? ""}T${value ?? ""}`,
                            })
                          }
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </fieldset>
            {error ? (
              <p className={layout.inlineError} role="alert">
                {error}
              </p>
            ) : null}
          </div>
        ) : null}
      </PaperDrawer>
    </PaperDrawer>
  );
}
