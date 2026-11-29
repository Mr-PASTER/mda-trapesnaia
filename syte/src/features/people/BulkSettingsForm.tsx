import type { BulkSettings } from "../../api/bulkUsers";
import { Select } from "../../components/ui/Select";
import { MEAL_LABEL, MEAL_ORDER } from "../../lib/mealKind";

const roles = {
  eater: "Питающийся",
  admin: "Администратор",
  accountant: "Бухгалтер",
  operator: "Оператор",
} as const;

type Choice = { id: string; name: string };

export function BulkSettingsForm({
  mode, settings, onChange, halls, mealTypes, hallMode, onHallMode, fieldIssues,
}: {
  mode: "operator" | "admin";
  settings: BulkSettings;
  onChange: (settings: BulkSettings) => void;
  halls: Choice[];
  mealTypes: Choice[];
  hallMode: string;
  onHallMode: (mode: string) => void;
  fieldIssues: string[];
}) {
  function change<K extends keyof BulkSettings>(key: K, value: BulkSettings[K]) {
    const next = { ...settings };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onChange(next);
  }

  const errorClass = "border-red-500/40 bg-red-500/10";

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span>Тип питания</span>
          <Select aria-label="Тип питания" value={settings.default_meal_type_id ?? ""}
            aria-invalid={fieldIssues.includes("invalid_meal_type")}
            className={fieldIssues.includes("invalid_meal_type") ? errorClass : ""}
            onChange={(event) => change("default_meal_type_id", event.target.value || undefined)}>
            <option value="">Не менять</option>
            {mealTypes.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
          </Select>
        </label>
        {mode === "operator" && (
          <>
            <label className="space-y-1 text-sm">
              <span>Роль</span>
              <Select aria-label="Роль" value={settings.role ?? ""} onChange={(event) =>
                change("role", (event.target.value || undefined) as BulkSettings["role"])}>
                <option value="">Не менять</option>
                {Object.entries(roles).map(([role, label]) => <option key={role} value={role}>{label}</option>)}
              </Select>
            </label>
            <label className="space-y-1 text-sm">
              <span>Статус</span>
              <Select aria-label="Статус" value={String(settings.is_active ?? "")} onChange={(event) =>
                change("is_active", event.target.value ? event.target.value === "true" : undefined)}>
                <option value="">Не менять</option>
                <option value="true">Активен</option>
                <option value="false">Неактивен</option>
              </Select>
            </label>
            <label className="space-y-1 text-sm">
              <span>Залы</span>
              <Select aria-label="Залы" value={hallMode} aria-invalid={fieldIssues.includes("invalid_halls")}
                className={fieldIssues.includes("invalid_halls") ? errorClass : ""}
                onChange={(event) => {
                  onHallMode(event.target.value);
                  change("hall_ids", event.target.value === "keep" ? undefined : []);
                }}>
                <option value="keep">Не менять</option>
                <option value="choose">Назначить выбранные залы</option>
                <option value="clear">Без зала</option>
              </Select>
            </label>
          </>
        )}
      </div>
      {mode === "operator" && hallMode === "choose" && (
        <div className="max-h-48 overflow-y-auto rounded-lg border border-border p-2">
          {!halls.length && <p className="text-sm text-muted">Активных залов нет</p>}
          {halls.map((hall) => {
            const ids = settings.hall_ids ?? [];
            return (
              <label key={hall.id} className="flex min-h-9 items-center gap-2 text-sm">
                <input type="checkbox" checked={ids.includes(hall.id)} onChange={(event) =>
                  change("hall_ids", event.target.checked ? [...ids, hall.id] : ids.filter((id) => id !== hall.id))} />
                {hall.name}
              </label>
            );
          })}
        </div>
      )}
      <p className="text-sm font-medium">Посещаемость по умолчанию</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {MEAL_ORDER.map((meal) => (
          <label key={meal} className="space-y-1 text-sm">
            <span>{MEAL_LABEL[meal]}</span>
            <Select aria-label={MEAL_LABEL[meal]} value={String(settings.meals?.[meal] ?? "")} onChange={(event) => {
              const meals = { ...settings.meals };
              if (event.target.value) meals[meal] = event.target.value === "true";
              else delete meals[meal];
              change("meals", Object.keys(meals).length ? meals : undefined);
            }}>
              <option value="">Не менять</option>
              <option value="true">Ходит</option>
              <option value="false">Не ходит</option>
            </Select>
          </label>
        ))}
      </div>
    </>
  );
}
