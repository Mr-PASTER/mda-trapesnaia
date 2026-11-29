import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiFetch } from "../../api/client";
import { useHalls } from "../../api/operator";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { useToast } from "../../components/ui/Toast";

type Condition = { attribute: string; value: string };
type Rule = { hall_id: string; conditions: Condition[] };
type AssignmentRow = { user_id: string; full_name: string; hall_ids: string[] };
type Result = {
  assignments: AssignmentRow[];
  conflicts: AssignmentRow[];
  matched_by_rule: number[];
};

const newRule = (): Rule => ({ hall_id: "", conditions: [{ attribute: "", value: "" }] });
const errors: Record<string, string> = {
  ldap_disabled: "LDAP выключен.",
  ldap_sync_filter_missing: "Задайте фильтр импорта LDAP.",
  ldap_unavailable: "Не удалось получить полные данные LDAP. Залы не изменены.",
  invalid_halls: "Один из выбранных залов недоступен.",
  assignment_changed: "Распределение изменилось после проверки. Проверьте его снова.",
  assignment_too_large: "В одном запуске можно распределить до 2 000 пользователей. Уточните условия.",
};

export function HallAssignmentPage() {
  const { data: halls = [] } = useHalls(true);
  const toast = useToast();
  const client = useQueryClient();
  const [rules, setRules] = useState<Rule[]>([newRule()]);
  const [includeAssigned, setIncludeAssigned] = useState(false);
  const [preview, setPreview] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const mutation = useMutation({
    mutationFn: (expected?: Record<string, string>) =>
      apiFetch<Result>("/operator/hall-assignment", {
        method: expected ? "PUT" : "POST",
        body: JSON.stringify({ rules, include_assigned: includeAssigned, ...(expected && { expected }) }),
      }),
  });
  const valid = rules.every((rule) => rule.hall_id && rule.conditions.every(
    (condition) => /^[a-z][a-z0-9-]{0,63}$/i.test(condition.attribute.trim()) && condition.value.trim(),
  ));
  const hallName = (id: string) => halls.find((hall) => hall.id === id)?.name ?? "Зал недоступен";

  function changeRules(next: Rule[]) {
    setRules(next);
    setPreview(null);
    setError("");
  }

  function changeRule(index: number, next: Rule) {
    changeRules(rules.map((rule, position) => position === index ? next : rule));
  }

  async function submit(apply: boolean) {
    const expected = apply && preview
      ? Object.fromEntries(preview.assignments.map((row) => [row.user_id, row.hall_ids[0]]))
      : undefined;
    setError("");
    try {
      const result = await mutation.mutateAsync(expected);
      if (apply) {
        setPreview(null);
        toast(`Назначены залы: ${result.assignments.length}`);
        await Promise.all([["op", "users"], ["people"], ["calendar"], ["report"], ["me"]]
          .map((queryKey) => client.invalidateQueries({ queryKey })));
      } else {
        setPreview(result);
      }
    } catch (err) {
      setPreview(null);
      const detail = err instanceof ApiError && typeof err.detail === "string" ? err.detail : "";
      setError(errors[detail] ?? "Не удалось выполнить распределение.");
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Распределение по залам</h1>
      <p className="text-sm text-muted">
        Выберите зал и условия LDAP, например атрибуты курса и статуса. В одном правиле должны выполняться все условия.
      </p>
      <fieldset disabled={mutation.isPending} className="min-w-0 space-y-3">
        {rules.map((rule, index) => (
          <section key={index} className="space-y-3 rounded-xl border border-border bg-surface p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-medium">Правило {index + 1}</h2>
              {rules.length > 1 && <Button type="button" variant="ghost"
                onClick={() => changeRules(rules.filter((_, position) => position !== index))}>Убрать правило</Button>}
            </div>
            <Select aria-label={`Зал правила ${index + 1}`} value={rule.hall_id}
              onChange={(event) => changeRule(index, { ...rule, hall_id: event.target.value })}>
              <option value="">Выберите зал</option>
              {halls.map((hall) => <option key={hall.id} value={hall.id}>{hall.name}</option>)}
            </Select>
            {rule.conditions.map((condition, position) => (
              <div key={position} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <Input aria-label="Атрибут LDAP" placeholder="Атрибут LDAP" maxLength={64} value={condition.attribute}
                  onChange={(event) => changeRule(index, { ...rule, conditions: rule.conditions.map((item, i) =>
                    i === position ? { ...item, attribute: event.target.value } : item) })} />
                <Input aria-label="Значение LDAP" placeholder="Значение" maxLength={255} value={condition.value}
                  onChange={(event) => changeRule(index, { ...rule, conditions: rule.conditions.map((item, i) =>
                    i === position ? { ...item, value: event.target.value } : item) })} />
                {rule.conditions.length > 1 && <Button type="button" variant="ghost"
                  onClick={() => changeRule(index, { ...rule, conditions: rule.conditions.filter((_, i) => i !== position) })}>
                  Убрать условие
                </Button>}
              </div>
            ))}
            {rule.conditions.length < 4 && <Button type="button" variant="ghost"
              onClick={() => changeRule(index, { ...rule, conditions: [...rule.conditions, { attribute: "", value: "" }] })}>
              Добавить условие
            </Button>}
            {preview && <p className="text-sm text-muted">Совпадений в LDAP: {preview.matched_by_rule[index]}</p>}
          </section>
        ))}
        {rules.length < 20 && <Button type="button" variant="ghost" onClick={() => changeRules([...rules, newRule()])}>
          Добавить правило
        </Button>}
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={includeAssigned} onChange={(event) => {
            setIncludeAssigned(event.target.checked);
            setPreview(null);
            setError("");
          }} />
          Перераспределять пользователей с назначенным залом
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="ghost" disabled={!valid} onClick={() => void submit(false)}>Проверить</Button>
          <Button type="button" disabled={!preview?.assignments.length || Boolean(preview.conflicts.length)}
            onClick={() => void submit(true)}>Распределить</Button>
        </div>
      </fieldset>
      {mutation.isPending && <p role="status" className="text-sm text-muted">Проверяем LDAP…</p>}
      {error && <p role="alert" className="rounded-lg bg-red-500/10 p-3 text-sm text-red-900 dark:text-red-200">{error}</p>}
      {preview && (
        <section className="space-y-3 rounded-xl border border-border bg-surface p-3">
          <h2 className="font-medium">Будут назначены: {preview.assignments.length}</h2>
          {!preview.assignments.length && !preview.conflicts.length && <p className="text-sm text-muted">Нет подходящих карточек для назначения.</p>}
          {preview.conflicts.length > 0 && <p className="text-sm">Уточните правила: некоторые пользователи подходят сразу к нескольким залам.</p>}
          <ul className="max-h-60 space-y-1 overflow-y-auto text-sm">
            {preview.conflicts.concat(preview.assignments).map((row) => (
              <li key={row.user_id} className={`rounded-lg px-2 py-1 ${row.hall_ids.length > 1
                ? "bg-red-500/10 text-red-900 dark:text-red-200" : "bg-sunken"}`}>
                {row.full_name} · {row.hall_ids.map(hallName).join(", ")}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
