import { useState } from "react";
import {
  useCreateUser,
  useDeleteUser,
  useHalls,
  useMealTypesAll,
  useOperatorUsers,
  useRestoreUser,
  useSetUserHalls,
  useSetUserPassword,
  useSyncLdapUsers,
  useUpdateUser,
  type Hall,
  type MealTypeRow,
  type OperatorUser,
} from "../../api/operator";
import { ApiError } from "../../api/client";
import { ResponsiveRow, ResponsiveTd, Table, TableActions, Th } from "../../components/ui/Table";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Badge } from "../../components/ui/Badge";
import { Select } from "../../components/ui/Select";
import { Spinner } from "../../components/ui/Spinner";
import { Modal } from "../../components/ui/Modal";
import { useToast } from "../../components/ui/Toast";
import { UserDirectory } from "../people/UserDirectory";

type Role = OperatorUser["role"];

const ROLE_LABELS: Record<Role, string> = {
  eater: "Питающийся",
  admin: "Администратор",
  accountant: "Бухгалтер",
  operator: "Оператор",
};

const ROLE_HINTS: Record<Role, string> = {
  eater: "можно оставить без зала или назначить один",
  admin: "зал необязателен, можно выбрать несколько",
  accountant: "залы не нужны",
  operator: "залы не нужны",
};

// Совпадает с ограничением бэкенда (PasswordSet / OperatorUserCreate).
const MIN_PASSWORD_LENGTH = 4;

const FIELD_LABELS: Record<string, string> = {
  login: "Логин",
  password: "Пароль",
  full_name: "ФИО",
  role: "Роль",
  hall_ids: "Залы",
  default_meal_type_id: "Тип питания",
};

/** Достаёт из ответа 422 понятное человеку сообщение по первому полю. */
function validationMessage(detail: unknown): string | null {
  if (!Array.isArray(detail) || detail.length === 0) return null;
  const first = detail[0] as {
    loc?: unknown[];
    type?: string;
    msg?: string;
    ctx?: { min_length?: number };
  };
  const field = Array.isArray(first.loc) ? String(first.loc[first.loc.length - 1]) : "";
  const label = FIELD_LABELS[field] ?? "Данные";
  if (first.type === "string_too_short") {
    const min = first.ctx?.min_length;
    return min ? `${label}: не короче ${min} символов` : `${label}: слишком короткое значение`;
  }
  if (first.type === "missing") return `${label}: обязательное поле`;
  return `${label}: ${first.msg ?? "некорректное значение"}`;
}

function hallsValid(role: Role, count: number): boolean {
  if (role === "eater") return count <= 1;
  if (role === "admin") return true;
  return count === 0;
}

function reportError(err: unknown, toast: (text: string) => void) {
  if (err instanceof ApiError) {
    let detail = "";
    try {
      detail = typeof err.detail === "string" ? err.detail : JSON.stringify(err.detail ?? "");
    } catch {
      detail = "";
    }
    if (err.status === 409 && detail.includes("login_exists")) {
      toast("Такой логин уже занят");
      return;
    }
    if (err.detail === "ldap_restore_identity_mismatch") {
      toast("Не удалось подтвердить прежнюю учётную запись в LDAP");
      return;
    }
    if (err.status === 503 && err.detail === "ldap_unavailable") {
      toast("Не удалось проверить логин в LDAP. Попробуйте позже");
      return;
    }
    if (err.status === 400 && detail.includes("invalid_halls")) {
      toast("Для этой роли нужно другое число залов");
      return;
    }
    if (err.status === 400 && detail.includes("invalid_meal_type")) {
      toast("Выберите активный тип питания");
      return;
    }
    if (err.status === 422) {
      const message = validationMessage(err.detail);
      if (message) {
        toast(message);
        return;
      }
    }
  }
  toast("Не удалось выполнить");
}

function HallCheckboxes({
  halls,
  selected,
  onToggle,
}: {
  halls: Hall[] | undefined;
  selected: string[];
  onToggle: (id: string) => void;
}) {
  if (!halls) return <Spinner />;
  return (
    <div className="rounded-xl border border-border-strong bg-sunken p-2">
      {halls.map((hall) => (
        <label key={hall.id} className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={selected.includes(hall.id)}
            onChange={() => onToggle(hall.id)}
            className="h-4 w-4 accent-accent"
          />
          <span>
            {hall.name}
            {!hall.is_active && <span className="text-muted"> (выключен)</span>}
          </span>
        </label>
      ))}
    </div>
  );
}

function MealTypeSelect({
  mealTypes,
  value,
  onChange,
}: {
  mealTypes: MealTypeRow[] | undefined;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">— не выбран —</option>
      {(mealTypes ?? []).map((meal) => (
        <option key={meal.id} value={meal.id}>
          {meal.name}
          {meal.is_active ? "" : " (выключен)"}
        </option>
      ))}
    </Select>
  );
}

function RoleSelect({ value, onChange }: { value: Role; onChange: (role: Role) => void }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value as Role)}>
      {(Object.keys(ROLE_LABELS) as Role[]).map((role) => (
        <option key={role} value={role}>
          {ROLE_LABELS[role]}
        </option>
      ))}
    </Select>
  );
}

export function UsersPage() {
  const toast = useToast();
  const { data: users, isLoading } = useOperatorUsers();
  const { data: halls } = useHalls();
  const { data: mealTypes } = useMealTypesAll();
  const remove = useDeleteUser();
  const restore = useRestoreUser();
  const syncLdap = useSyncLdapUsers();

  async function onSyncLdap() {
    try {
      const result = await syncLdap.mutateAsync();
      toast(
        `Каталог: создано ${result.created}, обновлено ${result.updated}, ` +
          `отключено ${result.deactivated}, пропущено ${result.skipped}`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.detail === "ldap_sync_empty") {
        toast("Фильтр LDAP вернул 0 пользователей. Список не изменён");
      } else if (err instanceof ApiError && err.status === 503) {
        toast("Каталог недоступен, попробуйте позже");
      } else if (err instanceof ApiError && err.detail === "ldap_sync_filter_missing") {
        toast("Не задан фильтр импорта (LDAP_SYNC_FILTER)");
      } else if (err instanceof ApiError && err.detail === "ldap_disabled") {
        toast("LDAP выключен в настройках");
      } else {
        toast("Не удалось обновить список из каталога");
      }
    }
  }

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<OperatorUser | null>(null);
  const [hallsFor, setHallsFor] = useState<OperatorUser | null>(null);
  const [passwordFor, setPasswordFor] = useState<OperatorUser | null>(null);

  const hallName = (id: string) => halls?.find((hall) => hall.id === id)?.name ?? "Зал";

  return (
    <div className="mx-auto max-w-5xl p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Пользователи</h1>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={onSyncLdap} disabled={syncLdap.isPending}>
            {syncLdap.isPending ? "Обновляем…" : "Обновить из LDAP"}
          </Button>
          <Button onClick={() => setCreating(true)}>Добавить пользователя</Button>
        </div>
      </div>

      {isLoading && <Spinner />}

      {users && (
        <UserDirectory users={users} halls={halls ?? []}
          availableHalls={halls?.filter((hall) => hall.is_active) ?? []}
          mealTypes={mealTypes ?? []}
          availableMealTypes={mealTypes?.filter((type) => type.is_active) ?? []}
          mode="operator" renderUsers={(visible) => (
        <Table responsive>
          <thead className="hidden lg:table-header-group">
            <tr>
              <Th>Логин</Th>
              <Th>ФИО</Th>
              <Th>Роль</Th>
              <Th>Залы</Th>
              <Th>Статус</Th>
              <Th className="text-right lg:w-[44%]">Действия</Th>
            </tr>
          </thead>
          <tbody className="block lg:table-row-group">
            {visible.map((user) => (
              <ResponsiveRow key={user.id} summary={<><span className="block font-medium">{user.full_name}</span><span className="block text-xs text-muted">{user.login} · {user.is_active ? "активен" : "выключен"}</span></>}>
                <ResponsiveTd label="Логин">
                  <span className="flex items-center gap-2">
                    {user.login}
                    <Badge tone={user.auth_source === "ldap" ? "accent" : "muted"}>
                      {user.auth_source === "ldap" ? "LDAP" : "локальный"}
                    </Badge>
                  </span>
                </ResponsiveTd>
                <ResponsiveTd label="ФИО">{user.full_name}</ResponsiveTd>
                <ResponsiveTd label="Роль">
                  <Badge tone={user.role === "eater" ? "muted" : "accent"}>
                    {ROLE_LABELS[user.role]}
                  </Badge>
                </ResponsiveTd>
                <ResponsiveTd label="Залы">
                  {user.hall_ids.length > 0 ? user.hall_ids.map((id, index) => (
                    <span key={id}>
                      {index > 0 && ", "}
                      <span className="lg:whitespace-nowrap">{hallName(id)}</span>
                    </span>
                  )) : "—"}
                </ResponsiveTd>
                <ResponsiveTd label="Статус">
                  <Badge tone={user.is_active ? "muted" : "accent"}>
                    {user.is_active ? "активен" : "выключен"}
                  </Badge>
                </ResponsiveTd>
                <ResponsiveTd className="text-right">
                  <TableActions wrapInPairs>
                    <Button variant="ghost" onClick={() => setEditing(user)}>
                      Изменить
                    </Button>
                    <Button variant="ghost" onClick={() => setHallsFor(user)}>
                      Залы
                    </Button>
                    {user.auth_source !== "ldap" && (
                      <Button variant="ghost" onClick={() => setPasswordFor(user)}>
                        Пароль
                      </Button>
                    )}
                    {user.is_active && (
                      <Button
                        variant="danger"
                        onClick={async () => {
                          try {
                            await remove.mutateAsync({ id: user.id, hard: false });
                            toast("Пользователь выключен");
                          } catch (err) {
                            reportError(err, toast);
                          }
                        }}
                      >
                        Удалить
                      </Button>
                    )}
                    {!user.is_active && user.auth_source === "ldap" && (
                      <Button
                        variant="ghost"
                        disabled={restore.isPending}
                        onClick={async () => {
                          try {
                            await restore.mutateAsync(user.id);
                            toast("Пользователь снова активен");
                          } catch (err) {
                            reportError(err, toast);
                          }
                        }}
                      >
                        Вернуть
                      </Button>
                    )}
                    <Button
                      variant="danger"
                      onClick={async () => {
                        if (!window.confirm(`Удалить «${user.login}» навсегда? Действие необратимо.`)) return;
                        try {
                          await remove.mutateAsync({ id: user.id, hard: true });
                          toast("Пользователь удалён навсегда");
                        } catch (err) {
                          reportError(err, toast);
                        }
                      }}
                    >
                      Удалить навсегда
                    </Button>
                  </TableActions>
                </ResponsiveTd>
              </ResponsiveRow>
            ))}
          </tbody>
        </Table>
          )} />
      )}

      {creating && <CreateUserModal mealTypes={mealTypes} onClose={() => setCreating(false)} />}
      {editing && <EditUserModal user={editing} mealTypes={mealTypes} onClose={() => setEditing(null)} />}
      {hallsFor && <HallsModal user={hallsFor} halls={halls} onClose={() => setHallsFor(null)} />}
      {passwordFor && <PasswordModal user={passwordFor} onClose={() => setPasswordFor(null)} />}
    </div>
  );
}

function CreateUserModal({
  mealTypes,
  onClose,
}: {
  mealTypes: MealTypeRow[] | undefined;
  onClose: () => void;
}) {
  const toast = useToast();
  const create = useCreateUser();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState<Role>("eater");
  const [mealTypeId, setMealTypeId] = useState("");

  const canSave = Boolean(
    login.trim() &&
      password.length >= MIN_PASSWORD_LENGTH &&
      fullName.trim(),
  );

  return (
    <Modal title="Новый пользователь" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Логин
          <Input value={login} onChange={(e) => setLogin(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Пароль <span className="text-muted">— не короче {MIN_PASSWORD_LENGTH} символов</span>
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          ФИО
          <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Роль
          <RoleSelect value={role} onChange={setRole} />
        </label>
        <p className="text-xs text-muted">Новый пользователь создаётся без зала. Посещаемость по умолчанию выключена.</p>
        <label className="flex flex-col gap-1 text-sm">
          Тип питания по умолчанию (необязательно)
          <MealTypeSelect mealTypes={mealTypes} value={mealTypeId} onChange={setMealTypeId} />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button
            disabled={!canSave || create.isPending}
            onClick={async () => {
              try {
                await create.mutateAsync({
                  login: login.trim(),
                  password,
                  full_name: fullName.trim(),
                  role,
                  default_meal_type_id: mealTypeId || null,
                });
                toast("Пользователь добавлен");
                onClose();
              } catch (err) {
                reportError(err, toast);
              }
            }}
          >
            Создать
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function EditUserModal({
  user,
  mealTypes,
  onClose,
}: {
  user: OperatorUser;
  mealTypes: MealTypeRow[] | undefined;
  onClose: () => void;
}) {
  const toast = useToast();
  const update = useUpdateUser();
  const [fullName, setFullName] = useState(user.full_name);
  const [role, setRole] = useState<Role>(user.role);
  const [mealTypeId, setMealTypeId] = useState(user.default_meal_type_id ?? "");

  return (
    <Modal title={`Изменить «${user.login}»`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          ФИО
          <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Роль
          <RoleSelect value={role} onChange={setRole} />
        </label>
        {(role === "operator" || role === "accountant") && user.hall_ids.length > 0 && (
          <p className="rounded-lg bg-sunken px-3 py-2 text-xs text-muted">
            Залы будут сняты: роли «{ROLE_LABELS[role]}» они не нужны.
          </p>
        )}
        <label className="flex flex-col gap-1 text-sm">
          Тип питания по умолчанию (необязательно)
          <MealTypeSelect mealTypes={mealTypes} value={mealTypeId} onChange={setMealTypeId} />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button
            disabled={!fullName.trim() || update.isPending}
            onClick={async () => {
              try {
                await update.mutateAsync({
                  id: user.id,
                  body: {
                    full_name: fullName.trim(),
                    role,
                    default_meal_type_id: mealTypeId || null,
                  },
                });
                toast("Сохранено");
                onClose();
              } catch (err) {
                reportError(err, toast);
              }
            }}
          >
            Сохранить
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function HallsModal({
  user,
  halls,
  onClose,
}: {
  user: OperatorUser;
  halls: Hall[] | undefined;
  onClose: () => void;
}) {
  const toast = useToast();
  const setHalls = useSetUserHalls();
  const [hallIds, setHallIds] = useState<string[]>(user.hall_ids);

  const toggleHall = (id: string) =>
    setHallIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const canSave = hallsValid(user.role, hallIds.length);

  return (
    <Modal title={`Залы «${user.login}»`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <span className="text-sm text-muted">
          Роль: {ROLE_LABELS[user.role]} — {ROLE_HINTS[user.role]}
        </span>
        <HallCheckboxes halls={halls} selected={hallIds} onToggle={toggleHall} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button
            disabled={!canSave || setHalls.isPending}
            onClick={async () => {
              try {
                await setHalls.mutateAsync({ id: user.id, hallIds });
                toast("Залы обновлены");
                onClose();
              } catch (err) {
                reportError(err, toast);
              }
            }}
          >
            Сохранить
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PasswordModal({ user, onClose }: { user: OperatorUser; onClose: () => void }) {
  const toast = useToast();
  const savePassword = useSetUserPassword();
  const [password, setPassword] = useState("");
  const canSave = password.length >= MIN_PASSWORD_LENGTH;

  return (
    <Modal title={`Новый пароль «${user.login}»`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Пароль <span className="text-muted">— не короче {MIN_PASSWORD_LENGTH} символов</span>
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button
            disabled={!canSave || savePassword.isPending}
            onClick={async () => {
              try {
                await savePassword.mutateAsync({ id: user.id, password });
                toast("Пароль изменён");
                onClose();
              } catch (err) {
                reportError(err, toast);
              }
            }}
          >
            Сохранить
          </Button>
        </div>
      </div>
    </Modal>
  );
}
