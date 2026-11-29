import { useMemo, useState, type ReactNode } from "react";
import { useBulkUserSettings, type BulkResult, type BulkSettings } from "../../api/bulkUsers";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { useToast } from "../../components/ui/Toast";
import { BulkSettingsForm } from "./BulkSettingsForm";
import { matchUserNames } from "./matchUserNames";

type DirectoryUser = {
  id: string;
  full_name: string;
  login: string;
  auth_source: "ldap" | "local";
  hall_ids: string[];
  role: NonNullable<BulkSettings["role"]>;
  is_active: boolean;
  default_meal_type_id: string | null;
};

type Choice = { id: string; name: string };
type HallGroup<T> = { name: string; ldap: T[]; local: T[] };

const sources = ["ldap", "local"] as const;
const sourceLabels = { ldap: "LDAP", local: "Локальная БД" };
const roleLabels = { eater: "Питающийся", admin: "Администратор", accountant: "Бухгалтер", operator: "Оператор" };
const emptyFilters = { hall: "", auth: "", role: "", meal: "", status: "" };
const maxSelected = 2000;
const errorStyle = "rounded-lg border border-red-500/30 bg-red-500/10 text-red-900 dark:text-red-200";
const issueLabels: Record<string, string> = {
  invalid_meal_type: "Выбранный тип питания недоступен.",
  invalid_halls: "Один из выбранных залов недоступен.",
  outside_scope: "Пользователь вне доступных вам залов или больше не является активным питающимся.",
  user_not_found: "Пользователь больше не существует.",
  role_halls_mismatch: "Число залов не подходит для выбранной роли.",
  own_operator: "В пакете нельзя сменить собственную роль оператора или отключить свою учётную запись.",
  ldap_identity_mismatch: "Не удалось подтвердить прежний идентификатор в LDAP.",
  ldap_unavailable: "Не удалось проверить учётную запись в LDAP.",
};

function issueText(code: string) {
  return issueLabels[code] ?? "Эти настройки нельзя применить.";
}

function CollapsibleHall({ name, count, children }: {
  name: string;
  count: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="rounded-xl border border-border bg-surface">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex min-h-12 w-full items-center justify-between gap-2 px-4 text-left font-medium">
        <span>{name} <span className="text-sm text-muted">· {count}</span></span>
        <span aria-hidden="true" className="text-muted">{open ? "−" : "+"}</span>
      </button>
      {open && <div className="space-y-3 px-3 pb-3">{children}</div>}
    </section>
  );
}

export function UserDirectory<T extends DirectoryUser>({
  users, halls, availableHalls, mealTypes, availableMealTypes, mode, renderUsers,
}: {
  users: T[];
  halls: Choice[];
  availableHalls?: Choice[];
  mealTypes: Choice[];
  availableMealTypes?: Choice[];
  mode: "operator" | "admin" | null;
  renderUsers: (users: T[]) => ReactNode;
}) {
  const toast = useToast();
  const mutation = useBulkUserSettings();
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState(emptyFilters);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [nameList, setNameList] = useState("");
  const [nameMatches, setNameMatches] = useState<ReturnType<typeof matchUserNames> | null>(null);
  const [settings, setSettings] = useState<BulkSettings>({});
  const [hallMode, setHallMode] = useState("keep");
  const [result, setResult] = useState<BulkResult | null>(null);
  const usersById = useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);
  const groups = useMemo(() => {
    const names = new Map(halls.map((hall) => [hall.id, hall.name]));
    const groupsByHall = new Map<string, HallGroup<T>>();
    const query = search.trim().toLowerCase();
    for (const user of users) {
      if (query && ![user.login, user.full_name].some((value) => value.toLowerCase().includes(query))) continue;
      if (filters.auth && user.auth_source !== filters.auth) continue;
      if (filters.role && user.role !== filters.role) continue;
      if (filters.meal && (user.default_meal_type_id ?? "none") !== filters.meal) continue;
      if (filters.status && String(user.is_active) !== filters.status) continue;
      for (const hallId of user.hall_ids.length ? user.hall_ids : [""]) {
        if (filters.hall && (hallId || "none") !== filters.hall) continue;
        let group = groupsByHall.get(hallId);
        if (!group) {
          group = { name: hallId ? names.get(hallId) ?? "Зал" : "Без зала", ldap: [], local: [] };
          groupsByHall.set(hallId, group);
        }
        group[user.auth_source].push(user);
      }
    }
    return [...groupsByHall].sort(([a, left], [b, right]) =>
      a && b ? left.name.localeCompare(right.name, "ru") : Number(!a) - Number(!b),
    );
  }, [filters, halls, search, users]);
  const filterCount = Object.values(filters).filter(Boolean).length;
  const rowIssues = new Map(result?.issues.filter((issue) => issue.user_id)
    .map((issue) => [issue.user_id, issueText(issue.code)]));
  const fieldIssues = result?.issues.filter((issue) => !issue.user_id).map((issue) => issue.code) ?? [];
  const hasSettings = Object.keys(settings).length > 0;
  const canPreview = selected.size > 0 && hasSettings &&
    (hallMode !== "choose" || Boolean(settings.hall_ids?.length));

  function changeSettings(next: BulkSettings) {
    setSettings(next);
    setResult(null);
  }

  function changeSelection(next: Set<string>) {
    if (next.size > maxSelected) {
      toast("В один пакет можно включить до 2000 пользователей");
      return;
    }
    setSelected(next);
    setResult(null);
  }

  function selectUsers(ids: string[], checked: boolean) {
    const next = new Set(selected);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    changeSelection(next);
  }

  function selectByNameList(append: boolean) {
    const matches = matchUserNames(users, nameList);
    setNameMatches(matches);
    if (matches.ids.size > 0) {
      changeSelection(append ? new Set([...selected, ...matches.ids]) : matches.ids);
    }
  }

  function invertSelection() {
    const next = new Set(selected);
    for (const [, group] of groups) {
      for (const source of sources) {
        for (const { id } of group[source]) {
          if (selected.has(id)) next.delete(id);
          else next.add(id);
        }
      }
    }
    changeSelection(next);
  }

  async function submit(apply: boolean) {
    try {
      const next = await mutation.mutateAsync({ userIds: [...selected], settings, apply });
      if (next.applied) {
        toast(`Настройки применены к ${next.changed_ids.length} пользователям`);
        setSelected(new Set());
        setResult(null);
      } else {
        setResult(next);
      }
    } catch {
      setResult(null);
      toast("Не удалось выполнить пакетное действие. Проверьте доступ и повторите попытку");
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Input value={search} onChange={(event) => setSearch(event.target.value)}
          className="min-w-40 flex-1" placeholder="Поиск по имени или логину" aria-label="Поиск пользователей" />
        {mode && (
          <Button type="button" variant="ghost" disabled={mutation.isPending} onClick={() => {
            setSelecting(!selecting);
            setSelected(new Set());
            setNameList("");
            setNameMatches(null);
            setResult(null);
          }}>
            {selecting ? "Выйти из режима" : "Применение настроек"}
          </Button>
        )}
      </div>

      <details className="rounded-xl border border-border bg-surface p-3">
        <summary className="cursor-pointer text-sm font-medium">
          Фильтры{filterCount > 0 && ` · ${filterCount}`}
        </summary>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {([
            ["hall", "Зал", [["none", "Без зала"], ...halls.map(({ id, name }) => [id, name])]],
            ["auth", "Авторизация", Object.entries(sourceLabels)],
            ["role", "Роль", Object.entries(roleLabels)],
            ["meal", "Тип питания", [["none", "Без типа"], ...mealTypes.map(({ id, name }) => [id, name])]],
            ["status", "Статус", [["true", "Активен"], ["false", "Неактивен"]]],
          ] as const).map(([field, label, options]) => (
            <label className="min-w-0 text-sm" key={field}>
              {label}
              <Select aria-label={`Фильтр: ${label}`} value={filters[field]}
                onChange={(event) => setFilters({ ...filters, [field]: event.target.value })}>
                <option value="">Все</option>
                {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
              </Select>
            </label>
          ))}
        </div>
        {filterCount > 0 && <Button type="button" variant="ghost" className="mt-2"
          onClick={() => setFilters(emptyFilters)}>Сбросить фильтры</Button>}
      </details>

      {selecting && mode && (
        <fieldset disabled={mutation.isPending} className="min-w-0 space-y-3 rounded-xl border border-border bg-surface p-4">
          <legend className="px-2 font-medium">Применение настроек</legend>
          <BulkSettingsForm mode={mode} settings={settings} onChange={changeSettings}
            halls={availableHalls ?? halls} mealTypes={availableMealTypes ?? mealTypes} hallMode={hallMode}
            onHallMode={setHallMode} fieldIssues={fieldIssues} />
          <div className="flex flex-wrap items-center gap-2">
            <span role="status" className="text-sm">Выбрано {selected.size}</span>
            <Button type="button" variant="ghost" disabled={!selected.size}
              onClick={() => changeSelection(new Set())}>Сбросить выбор</Button>
            <Button type="button" variant="ghost" disabled={!groups.length}
              title="Переключить выделение у пользователей по текущему поиску и фильтрам"
              onClick={invertSelection}>Инвертировать выбор</Button>
            <Button type="button" variant="ghost" disabled={!canPreview}
              onClick={() => void submit(false)}>Проверить</Button>
            <Button type="button" disabled={!result?.changed_ids.length || Boolean(result.issues.length)}
              onClick={() => void submit(true)}>Применить</Button>
          </div>
          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer text-sm font-medium">Выделение по списку</summary>
            <div className="mt-3 space-y-2">
              <label className="block space-y-1 text-sm">
                <span className="block">Фамилия и имя</span>
                <textarea rows={4} value={nameList} onChange={(event) => {
                  setNameList(event.target.value);
                  setNameMatches(null);
                }} className="block min-h-24 w-full rounded-xl border border-border bg-surface p-3 text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" />
              </label>
              <p className="text-xs text-muted">Вставьте столбец из Excel или введите по одному имени на строку. Поиск идёт по всему доступному списку.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="ghost" disabled={!nameList.trim()}
                  onClick={() => selectByNameList(false)}>Заменить выделение</Button>
                <Button type="button" variant="ghost" disabled={!nameList.trim()}
                  onClick={() => selectByNameList(true)}>Добавить к выделенным</Button>
              </div>
              {nameMatches && (
                <div className="space-y-2 text-sm">
                  <p role="status">Найдено пользователей: {nameMatches.ids.size}</p>
                  {nameMatches.ambiguous.length > 0 && (
                    <details className={`${errorStyle} p-2`}>
                      <summary className="cursor-pointer">Несколько совпадений: {nameMatches.ambiguous.length}</summary>
                      <p className="mt-1">Уточните отчество или выберите пользователя вручную.</p>
                      <ul className="mt-1 max-h-32 overflow-y-auto [overflow-wrap:anywhere]">
                        {nameMatches.ambiguous.map((name) => <li key={name}>{name}</li>)}
                      </ul>
                    </details>
                  )}
                  {nameMatches.missing.length > 0 && (
                    <details className={`${errorStyle} p-2`}>
                      <summary className="cursor-pointer">Не найдено строк: {nameMatches.missing.length}</summary>
                      <ul className="mt-1 max-h-32 overflow-y-auto [overflow-wrap:anywhere]">
                        {nameMatches.missing.map((name) => <li key={name}>{name}</li>)}
                      </ul>
                    </details>
                  )}
                </div>
              )}
            </div>
          </details>
          {mutation.isPending && <p role="status" className="text-sm text-muted">Обрабатываем пакет…</p>}
          {result && (
            <div className="space-y-2 text-sm" aria-live="polite">
              <p>{result.issues.length
                ? "Пакет заблокирован. Исправьте настройки или снимите выбор с отмеченных пользователей."
                : `Будут изменены настройки ${result.changed_ids.length} пользователей.`}</p>
              {fieldIssues.map((code) => <p key={code} className={`${errorStyle} p-2`}>{issueText(code)}</p>)}
              {rowIssues.size > 0 && (
                <ul className={`${errorStyle} max-h-48 space-y-2 overflow-y-auto p-2`}>
                  {[...rowIssues].map(([id, reason]) => (
                    <li key={id}>
                      <strong>{usersById.get(id ?? "")?.full_name ?? "Пользователь"}</strong> · {reason}
                    </li>
                  ))}
                </ul>
              )}
              {!result.issues.length && result.changed_ids.length > 0 && (
                <details>
                  <summary className="cursor-pointer">Кого затронут изменения</summary>
                  <ul className="mt-2 max-h-40 overflow-y-auto">
                    {result.changed_ids.map((id) => <li key={id}>{usersById.get(id)?.full_name}</li>)}
                  </ul>
                </details>
              )}
            </div>
          )}
        </fieldset>
      )}

      {groups.length === 0 && <EmptyState title={search || filterCount ? "Никого не найдено" : "Пользователей пока нет"} />}
      {groups.map(([id, group]) => (
        <CollapsibleHall key={id} name={group.name} count={group.ldap.length + group.local.length}>
          {sources.map((source) => {
            const visible = group[source];
            const ids = visible.map((user) => user.id);
            const allSelected = ids.every((userId) => selected.has(userId));
            const issues = visible.filter((user) => rowIssues.has(user.id)).length;
            return (
              <section key={source} className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-medium">{sourceLabels[source]} · {visible.length}</h2>
                  {issues > 0 && <span className={`${errorStyle} px-2 py-1 text-xs`}>Неподходящих: {issues}</span>}
                  {selecting && visible.length > 0 && (
                    <Button type="button" variant="ghost" disabled={mutation.isPending}
                      onClick={() => selectUsers(ids, !allSelected)}>
                      {allSelected ? "Снять выбор с видимых" : "Выбрать видимых"}
                    </Button>
                  )}
                </div>
                {visible.length === 0 ? null : selecting ? (
                  <ul className="space-y-1">
                    {visible.map((user) => (
                      <li key={user.id} className={rowIssues.has(user.id) ? errorStyle : "rounded-lg bg-sunken"}>
                        <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2">
                          <input type="checkbox" checked={selected.has(user.id)} disabled={mutation.isPending}
                            onChange={(event) => selectUsers([user.id], event.target.checked)} />
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            <span className="block text-sm font-medium">{user.full_name}</span>
                            <span className="block text-xs text-muted">{user.login}</span>
                            {rowIssues.has(user.id) && <span className="block text-xs">{rowIssues.get(user.id)}</span>}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                ) : renderUsers(visible)}
              </section>
            );
          })}
        </CollapsibleHall>
      ))}
    </div>
  );
}
