import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { UserDirectory } from "../src/features/people/UserDirectory";

const { preview } = vi.hoisted(() => ({
  preview: vi.fn().mockResolvedValue({ applied: false, changed_ids: ["next", "petrova"], issues: [] }),
}));
vi.mock("../src/api/bulkUsers", () => ({
  useBulkUserSettings: () => ({ isPending: false, mutateAsync: preview }),
}));

it("adds people from Excel, skips ambiguous names and inverts each filtered user once", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  const user = (id: string, full_name: string, auth_source: "ldap" | "local", hall_ids: string[]) => ({
    id, full_name, auth_source, hall_ids, login: id,
    role: "eater" as const, is_active: true, default_meal_type_id: null,
  });
  const button = (label: string) => {
    const element = [...container.querySelectorAll("button")].find((item) => item.textContent === label);
    if (!element) throw new Error(`Button not found: ${label}`);
    return element;
  };
  const click = (label: string) => act(() => { button(label).click(); });
  const paste = (text: string) => act(() => {
    const textarea = container.querySelector("textarea")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setValue.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const choose = (label: string, value: string) => act(() => {
    const select = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

  try {
    act(() => root.render(createElement(UserDirectory, {
      users: [
        user("ivanov", "Иванов Иван Иванович", "ldap", ["1", "2"]),
        user("petrova", "Петрова Анна", "local", ["1"]),
        user("next", "Сидоров Семён", "ldap", ["1"]),
        user("namesake1", "Смирнов Олег", "local", ["1"]),
        user("namesake2", "Смирнов Олег Петрович", "local", ["2"]),
      ],
      halls: [{ id: "1", name: "Зал 1" }, { id: "2", name: "Зал 2" }],
      mealTypes: [{ id: "meal", name: "Общий" }],
      mode: "admin",
      renderUsers: () => null,
    })));
    click("Применение настроек");
    paste(" иванов\u00a0ИВАН \r\nИванов Иван Иванович\r\n\r\nСмирнов Олег\r\nНет Такого");
    click("Заменить выделение");
    expect(container.textContent).toContain("Выбрано 1");
    expect(container.textContent).toContain("Несколько совпадений: 1");
    expect(container.textContent).toContain("Не найдено строк: 1");

    paste("Петрова Анна");
    click("Добавить к выделенным");
    expect(container.textContent).toContain("Выбрано 2");

    choose("Фильтр: Авторизация", "ldap");
    click("Инвертировать выбор");
    choose("Тип питания", "meal");
    expect(button("Применить").disabled).toBe(true);
    await act(async () => { button("Проверить").click(); });
    expect(preview).toHaveBeenCalledExactlyOnceWith({
      userIds: ["petrova", "next"], settings: { default_meal_type_id: "meal" }, apply: false,
    });
    expect(button("Применить").disabled).toBe(false);
    click("Инвертировать выбор");
    expect(button("Применить").disabled).toBe(true);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
