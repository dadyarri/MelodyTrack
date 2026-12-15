import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { toast } from "sonner";
import { getContactKinds } from "@/entities/catalogues/api/cataloguesApi";
import type { ContactKind } from "@/entities/catalogues/model/catalogues";
import { useOfflineStorage } from "@/entities/offline-storage";
import { useStaffSession } from "@/entities/session";
import {
  projectStaffEntries,
  readStaffDirectory,
  roleLabel,
  type StaffDirectoryEntry,
  type StaffRole,
  staffDisplayName,
  staffRoles,
} from "@/entities/users";
import {
  getStaffDirectory,
  inviteStaff,
  resetStaffAccess,
  setStaffAccess,
  updateStaffProfile,
} from "@/entities/users/api/usersApi";
import { useEmployeeTraining } from "@/features/employee-training";
import { ApiError, isAbortError, subscribeDataChanges } from "@/shared/api";
import { readContactIcon } from "@/shared/lib/contact-icons";
import { contactHref } from "@/shared/lib/contact-links";
import { type CacheRead, readWithServerCache } from "@/shared/offline/serverCache";
import {
  type DataViewColumn,
  type DataViewSort,
  DataView as StaffDataView,
} from "@/shared/ui/data-view";
import { Icon } from "@/shared/ui/Icon";
import { useErrorNotification, useOfflineNotifications } from "@/shared/ui/notifications";
import {
  PaperBadge,
  PaperButton,
  PaperConfirm,
  PaperDrawer,
  PaperSelect,
  PaperTooltip,
} from "@/shared/ui/paper";
import recordStyles from "@/shared/ui/record-layout/record-layout.module.css";
import { WorkingSchedulePanel } from "@/widgets/working-schedules";
import { StaffCardDrawer } from "./StaffCardDrawer";
import { type StaffProfileDraft, StaffProfileDrawer } from "./StaffProfileDrawer";
import styles from "./users.module.css";

function ContactActions({ entry }: { entry: StaffDirectoryEntry }) {
  const contacts = entry.contacts
    .filter((contact) => contact.isPrimary)
    .flatMap((contact) => {
      const href = contactHref(contact);
      return href ? [{ contact, href }] : [];
    });
  return (
    <>
      {contacts.map(({ contact, href }) => (
        <PaperTooltip
          key={contact.id}
          title={`${contact.kindName}${contact.comment ? ` · ${contact.comment}` : ""}`}
        >
          <a
            data-paper-icon-button=""
            href={href}
            aria-label={`${contact.kindName}: ${contact.value}`}
            {...(/^https?:/.test(href) ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            <Icon name={readContactIcon(contact.icon, contact.format)} />
          </a>
        </PaperTooltip>
      ))}
    </>
  );
}

export function UsersPage() {
  const { staff, status, request, synchronizeIdentity } = useStaffSession();
  const training = useEmployeeTraining();
  const storage = useOfflineStorage();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const scheduleStaffId = searchParams.get("schedule");
  function openSchedule(staffId: string | null) {
    const next = new URLSearchParams(searchParams);
    if (staffId) next.set("schedule", staffId);
    else next.delete("schedule");
    setSearchParams(next, { replace: true });
  }
  const [entries, setEntries] = useState<StaffDirectoryEntry[]>([]);
  const [cacheState, setCacheState] = useState<Omit<CacheRead<unknown>, "value"> | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [invitationError, setInvitationError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState("all");
  const [sort, setSort] = useState<DataViewSort[]>([{ key: "login", direction: "asc" }]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [linkDrawer, setLinkDrawer] = useState<"invite" | StaffDirectoryEntry | null>(null);
  const recoveryTarget = linkDrawer && linkDrawer !== "invite" ? linkDrawer : null;
  const [inviteRole, setInviteRole] = useState<StaffRole>("teacher");
  const [inviteChallenge, setInviteChallenge] = useState<string | null>(null);
  const [profileEditing, setProfileEditing] = useState<StaffDirectoryEntry | null>(null);
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [contactKinds, setContactKinds] = useState<ContactKind[]>([]);
  const sequence = useRef(0);
  const mutation = useRef<AbortController | null>(null);
  const ownership = `${staff?.staffId ?? ""}:${staff?.role ?? ""}:${status}:${location.pathname}`;
  const ownershipRef = useRef(ownership);
  useLayoutEffect(() => {
    ownershipRef.current = ownership;
  }, [ownership]);
  const storageGet = storage?.get;
  const storagePut = storage?.put;
  const storageReady = storage?.status === "unlocked" && storage.staffId === staff?.staffId;
  const storagePreparing = storage?.status === "idle" || storage?.status === "checking";

  const load = useCallback(
    async (signal: AbortSignal, quiet = false) => {
      const current = ++sequence.current;
      if (!quiet) setLoading(true);
      if (storagePreparing) {
        setCacheState(null);
        return;
      }
      try {
        const read = await readWithServerCache(
          storageReady && storageGet && storagePut ? { get: storageGet, put: storagePut } : null,
          "server-cache:catalogues:users",
          () =>
            request(
              (api, requestSignal) => getStaffDirectory(api, requestSignal),
              AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
            ),
          readStaffDirectory,
          signal,
        );
        if (!signal.aborted && current === sequence.current) {
          setEntries(read.value);
          setCacheState({
            source: read.source,
            receivedAt: read.receivedAt,
            cacheError: read.cacheError,
          });
          setReadError(null);
        }
      } catch (failure) {
        if (!signal.aborted && current === sequence.current && !isAbortError(failure))
          setReadError(
            failure instanceof Error ? failure.message : "Не удалось загрузить сотрудников.",
          );
      } finally {
        if (!signal.aborted && current === sequence.current) setLoading(false);
      }
    },
    [request, storageReady, storagePreparing, storageGet, storagePut],
  );

  // Reload after access changes and session transitions; never queue security actions offline.
  useEffect(() => {
    const effectOwnership = ownership;
    const controller = new AbortController();
    void load(controller.signal);
    const unsubscribe = subscribeDataChanges(() => {
      if (ownershipRef.current === effectOwnership) void load(controller.signal, true);
    });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [load, ownership]);

  useEffect(() => {
    const effectOwnership = ownership;
    return () => {
      mutation.current?.abort();
      mutation.current = null;
      if (ownershipRef.current !== effectOwnership) {
        setSaving(false);
        setLinkDrawer(null);
        setInviteChallenge(null);
        setProfileEditing(null);
        setSelectedStaffId(null);
        setContactKinds([]);
      }
    };
  }, [ownership]);

  const filtered = useMemo(
    () =>
      projectStaffEntries(entries, search, sort).filter((entry) => {
        if (stateFilter === "all") return true;
        return stateFilter === "blocked" ? entry.isBlocked : !entry.isBlocked;
      }),
    [entries, search, sort, stateFilter],
  );
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const scheduleEmployee = entries.find((entry) => entry.id === scheduleStaffId);
  const canManage =
    staff?.role === "superuser" && status === "authenticated" && !loading && !saving;
  const retry = () => void load(new AbortController().signal);
  useErrorNotification(cacheState ? readError : null, {
    title: "Ошибка загрузки пользователей",
    retry,
  });
  useErrorNotification(error, { title: "Ошибка справочника пользователей" });
  useOfflineNotifications({
    snapshots: [
      {
        label: "Пользователи",
        state: staff?.role === "superuser" ? cacheState : null,
        shownInline: true,
      },
    ],
  });

  async function perform(
    action: (signal: AbortSignal) => Promise<void>,
    report = setError,
  ): Promise<boolean> {
    if (saving || status !== "authenticated") return false;
    const owner = ownershipRef.current;
    mutation.current?.abort();
    const controller = new AbortController();
    mutation.current = controller;
    setSaving(true);
    report(null);
    try {
      await action(AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (ownershipRef.current !== owner) return false;
      return true;
    } catch (failure) {
      if (ownershipRef.current === owner && !controller.signal.aborted && !isAbortError(failure))
        report(failure instanceof Error ? failure.message : "Не удалось изменить доступ.");
      return false;
    } finally {
      if (mutation.current === controller) {
        mutation.current = null;
        setSaving(false);
      }
    }
  }

  async function issueSetupLink() {
    if (!linkDrawer || !canManage || mutation.current || inviteChallenge) return;
    const owner = ownershipRef.current;
    await perform(async (signal) => {
      const challenge = await request(
        (api, requestSignal) =>
          recoveryTarget
            ? resetStaffAccess(api, recoveryTarget.id, requestSignal)
            : inviteStaff(api, inviteRole, requestSignal),
        signal,
      );
      if (!signal.aborted && ownershipRef.current === owner) setInviteChallenge(challenge);
    }, setInvitationError);
  }

  function openLinkDrawer(mode: "invite" | StaffDirectoryEntry) {
    setInviteChallenge(null);
    setInvitationError(null);
    setLinkDrawer(mode);
  }

  function closeLinkDrawer() {
    if (recoveryTarget && mutation.current) return;
    mutation.current?.abort();
    mutation.current = null;
    setSaving(false);
    setLinkDrawer(null);
    setInviteChallenge(null);
    setInvitationError(null);
  }

  function beginProfileEditing(entry: StaffDirectoryEntry) {
    const owner = ownershipRef.current;
    if (selectedStaffId !== entry.id) setSelectedStaffId(null);
    setProfileEditing(entry);
    void request((api, signal) => getContactKinds(api, signal), AbortSignal.timeout(15_000))
      .then((kinds) => {
        if (ownershipRef.current === owner) setContactKinds(kinds);
      })
      .catch((failure) => {
        if (ownershipRef.current === owner && !isAbortError(failure))
          setError(
            failure instanceof Error ? failure.message : "Не удалось загрузить виды контактов.",
          );
      });
  }

  const columns: DataViewColumn<StaffDirectoryEntry>[] = [
    {
      key: "login",
      title: "Пользователь",
      sortable: true,
      render: (entry) => (
        <button type="button" className={styles.name} onClick={() => setSelectedStaffId(entry.id)}>
          {staffDisplayName(entry)}
        </button>
      ),
    },
    {
      key: "role",
      title: "Роль",
      sortable: true,
      render: (entry) => roleLabel(entry.role),
    },
    {
      key: "state",
      title: "Состояние",
      sortable: true,
      render: (entry) =>
        entry.isBlocked ? (
          <PaperBadge icon="lock" tone="error">
            Заблокирован
          </PaperBadge>
        ) : (
          <PaperBadge icon="check">Активен</PaperBadge>
        ),
    },
    {
      key: "actions",
      title: "Действия",
      render: (entry) => {
        const isSelf = entry.id === staff?.staffId;
        const displayName = staffDisplayName(entry);
        return (
          <div className={recordStyles.rowActions}>
            <PaperTooltip title="Открыть карточку">
              <button
                data-paper-icon-button=""
                type="button"
                aria-label={`Открыть карточку: ${displayName}`}
                onClick={() => setSelectedStaffId(entry.id)}
              >
                <Icon name="profile" />
              </button>
            </PaperTooltip>
            <ContactActions entry={entry} />
            <PaperTooltip title="Рабочий график">
              <button
                data-paper-icon-button=""
                type="button"
                aria-label={`Рабочий график: ${displayName}`}
                data-guide-action="working-schedule"
                onClick={() => openSchedule(entry.id)}
              >
                <Icon name="calendar" />
              </button>
            </PaperTooltip>
            <PaperTooltip title="Редактировать профиль">
              <span>
                <button
                  data-paper-icon-button=""
                  type="button"
                  aria-label={`Редактировать профиль ${displayName}`}
                  data-guide-action="edit-profile"
                  disabled={!canManage}
                  onClick={() => beginProfileEditing(entry)}
                >
                  <Icon name="edit" />
                </button>
              </span>
            </PaperTooltip>
            <PaperTooltip
              title={
                isSelf
                  ? "Нельзя заблокировать себя"
                  : entry.isBlocked
                    ? "Разблокировать"
                    : "Заблокировать"
              }
            >
              <span>
                <PaperConfirm
                  title={`${entry.isBlocked ? "Разблокировать" : "Заблокировать"} «${displayName}»?`}
                  confirmLabel={entry.isBlocked ? "Разблокировать" : "Заблокировать"}
                  loading={saving}
                  disabled={!canManage || isSelf}
                  onConfirm={(close) => {
                    void perform(async (signal) => {
                      await request(
                        (api, requestSignal) =>
                          setStaffAccess(
                            api,
                            entry.id,
                            { blocked: !entry.isBlocked },
                            requestSignal,
                          ),
                        signal,
                      );
                      if (signal.aborted) return;
                      close();
                      if (!entry.isBlocked)
                        toast.success(
                          "Доступ заблокирован. Проверьте будущие занятия и назначения курсов: они сохранены.",
                        );
                      if (isSelf) {
                        setLinkDrawer(null);
                        setInviteChallenge(null);
                        try {
                          await synchronizeIdentity(signal);
                        } catch (failure) {
                          if (
                            !signal.aborted &&
                            !(failure instanceof ApiError && failure.status === 401)
                          )
                            toast.error("Доступ заблокирован, но сеанс не удалось обновить.");
                        }
                        return;
                      }
                      await load(signal, true);
                    });
                  }}
                  trigger={
                    <button
                      data-paper-icon-button={entry.isBlocked ? "" : "danger"}
                      type="button"
                      aria-label={`${entry.isBlocked ? "Разблокировать" : "Заблокировать"} ${displayName}`}
                      data-guide-action={entry.isBlocked ? "unblock" : "block"}
                    >
                      <Icon name={entry.isBlocked ? "restore" : "lock"} />
                    </button>
                  }
                />
              </span>
            </PaperTooltip>
          </div>
        );
      },
    },
  ];

  if (staff?.role !== "superuser") return null;

  const invitationUrl = inviteChallenge
    ? recoveryTarget
      ? `${window.location.origin}/auth/recovery#recovery=${inviteChallenge}`
      : `${window.location.origin}/auth/register#invitation=${inviteChallenge}`
    : null;
  const selectedStaff = entries.find((entry) => entry.id === selectedStaffId) ?? null;

  return (
    <div className={recordStyles.page} data-guide-target="users-page">
      <header className={recordStyles.heading}>
        <h1>Пользователи</h1>
        <PaperButton
          variant="primary"
          icon={<Icon name="plus" />}
          data-guide-target="users-invite"
          disabled={status !== "authenticated" || saving}
          onClick={() => openLinkDrawer("invite")}
        >
          Пригласить сотрудника
        </PaperButton>
      </header>
      <div data-guide-target="users-table">
        <StaffDataView
          ariaLabel="Пользователи"
          columns={columns}
          items={filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)}
          rowKey={(entry) => entry.id}
          onRowClick={(entry) => setSelectedStaffId(entry.id)}
          total={filtered.length}
          page={currentPage}
          pageSize={pageSize}
          onPageChange={(next, size) => {
            setPage(size === pageSize ? next : 1);
            setPageSize(size);
          }}
          search={search}
          searchPlaceholder="Поиск по имени или логину"
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          filters={
            <label className={recordStyles.field} htmlFor="users-state-filter">
              <span>Состояние</span>
              <PaperSelect
                id="users-state-filter"
                aria-label="Состояние пользователей"
                value={stateFilter}
                options={[
                  { value: "all", label: "Все" },
                  { value: "active", label: "Активные" },
                  { value: "blocked", label: "Заблокированные" },
                ]}
                onValueChange={(value) => {
                  setStateFilter(value);
                  setPage(1);
                }}
              />
            </label>
          }
          activeFilterCount={stateFilter === "all" ? 0 : 1}
          onResetFilters={() => {
            setStateFilter("all");
            setPage(1);
          }}
          sort={sort}
          onSortChange={(value) => {
            setSort(value);
            setPage(1);
          }}
          loading={loading}
          error={cacheState ? null : readError}
          onRetry={retry}
          snapshotAt={cacheState?.source === "cache" ? cacheState.receivedAt : null}
          emptyDescription={
            search.trim() || stateFilter !== "all" ? "Ничего не найдено" : "Сотрудников пока нет"
          }
          actions={
            <>
              <PaperTooltip title="Помощь">
                <PaperButton
                  iconOnly
                  aria-label="Помощь"
                  icon={<Icon name="help" />}
                  data-guide-target="users-help"
                  onClick={() => training.openCatalogueGuide("users")}
                />
              </PaperTooltip>
              <PaperTooltip title="Обновить">
                <PaperButton
                  iconOnly
                  aria-label="Обновить"
                  icon={<Icon name="refresh" />}
                  disabled={loading}
                  onClick={() => void load(new AbortController().signal)}
                />
              </PaperTooltip>
            </>
          }
        />
      </div>

      <StaffCardDrawer
        staff={selectedStaff}
        canEdit={canManage}
        onClose={() => setSelectedStaffId(null)}
        onEdit={beginProfileEditing}
        onResetAccess={
          selectedStaff && !selectedStaff.isBlocked && selectedStaff.id !== staff.staffId
            ? () => openLinkDrawer(selectedStaff)
            : undefined
        }
      />
      <PaperDrawer
        title={scheduleEmployee ? `График: ${staffDisplayName(scheduleEmployee)}` : "График работы"}
        open={scheduleStaffId !== null}
        onClose={() => openSchedule(null)}
      >
        {scheduleStaffId && <WorkingSchedulePanel staffId={scheduleStaffId} />}
      </PaperDrawer>
      <StaffProfileDrawer
        staff={profileEditing}
        contactKinds={contactKinds}
        open={profileEditing !== null}
        saving={saving}
        roleDisabled={profileEditing?.id === staff?.staffId}
        onClose={() => {
          if (!saving) setProfileEditing(null);
        }}
        onSave={(draft: StaffProfileDraft) => {
          if (!profileEditing) return;
          const target = profileEditing;
          void perform(async (signal) => {
            const { role, ...profile } = draft;
            await request(
              (api, requestSignal) =>
                updateStaffProfile(
                  api,
                  target.id,
                  {
                    ...profile,
                    ...(target.id !== staff?.staffId && role !== target.role ? { role } : {}),
                  },
                  requestSignal,
                ),
              signal,
            );
            if (!signal.aborted) {
              setProfileEditing(null);
              if (target.id === staff?.staffId) await synchronizeIdentity(signal);
              await load(signal, true);
            }
          });
        }}
      />

      <PaperDrawer
        title={recoveryTarget ? "Сброс доступа" : "Пригласить сотрудника"}
        open={linkDrawer !== null}
        onClose={closeLinkDrawer}
        footer={
          <div className={recordStyles.footer}>
            <PaperButton disabled={Boolean(recoveryTarget && saving)} onClick={closeLinkDrawer}>
              Закрыть
            </PaperButton>
            {!inviteChallenge ? (
              <PaperButton
                variant={recoveryTarget ? "danger" : "primary"}
                loading={saving}
                disabled={!canManage}
                onClick={() => void issueSetupLink()}
              >
                {recoveryTarget ? "Сбросить доступ и выдать ссылку" : "Создать приглашение"}
              </PaperButton>
            ) : null}
          </div>
        }
      >
        {inviteChallenge ? (
          <div className={styles.invitation}>
            <p>
              {recoveryTarget
                ? `Передайте ссылку сотруднику «${staffDisplayName(recoveryTarget)}» через доверенный канал. Она действует 24 часа.`
                : "Передайте ссылку сотруднику через доверенный канал. Она действует 24 часа."}
            </p>
            <PaperButton
              variant="primary"
              onClick={() => {
                if (!invitationUrl) return;
                const copy = navigator.clipboard?.writeText(invitationUrl);
                if (!copy) {
                  setInvitationError(
                    "Не удалось скопировать ссылку. Выделите её и скопируйте вручную.",
                  );
                  return;
                }
                void copy.then(
                  () => toast.success("Ссылка скопирована."),
                  () =>
                    setInvitationError(
                      "Не удалось скопировать ссылку. Выделите её и скопируйте вручную.",
                    ),
                );
              }}
            >
              Скопировать ссылку
            </PaperButton>
            <code>{invitationUrl}</code>
          </div>
        ) : recoveryTarget ? (
          <p>
            Сеансы и средства входа сотрудника «{staffDisplayName(recoveryTarget)}» будут отозваны.
            По одноразовой ссылке сотрудник сможет заново настроить вход в течение 24 часов.
          </p>
        ) : (
          <label className={recordStyles.field} htmlFor="invite-staff-role">
            <span>Роль</span>
            <PaperSelect
              id="invite-staff-role"
              aria-label="Роль приглашённого сотрудника"
              value={inviteRole}
              options={staffRoles}
              disabled={saving}
              onValueChange={(value) => setInviteRole(value as StaffRole)}
            />
          </label>
        )}
        {invitationError ? (
          <p className={recordStyles.inlineError} role="alert">
            {invitationError}
          </p>
        ) : null}
      </PaperDrawer>
    </div>
  );
}
