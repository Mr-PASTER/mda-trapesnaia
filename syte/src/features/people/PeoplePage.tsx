import { useState } from "react";
import { Link } from "react-router";
import { usePeople } from "../../api/admin";
import { useCurrentUser } from "../../api/auth";
import { useMealTypes } from "../../api/catalog";
import { useHalls } from "../../api/operator";
import { Spinner } from "../../components/ui/Spinner";
import { Modal } from "../../components/ui/Modal";
import { UserDirectory } from "./UserDirectory";

export function PeoplePage() {
  const { data: me } = useCurrentUser();
  const { data: people, isLoading, isError } = usePeople();
  const { data: mealTypes } = useMealTypes();
  const { data: operatorHalls } = useHalls(false, me?.role === "operator");
  const [selected, setSelected] = useState<{ id: string; full_name: string } | null>(null);

  return (
    <div className="mx-auto max-w-2xl p-4">
      <h1 className="mb-4 text-xl font-semibold">Питающиеся</h1>

      {isLoading && (
        <div className="mt-4">
          <Spinner />
        </div>
      )}
      {isError && <p className="mt-4 text-sm font-medium text-accent">Не удалось загрузить список</p>}

      {people && (
        <UserDirectory users={people} halls={operatorHalls ?? me?.halls ?? []}
          mealTypes={mealTypes ?? []} mode={me?.role === "admin" ? "admin" : null}
          renderUsers={(visible) => (
      <ul className="flex flex-col gap-2">
        {visible.map((person) => {
          const summary = (
            <>
              <span className="text-sm font-medium">{person.full_name}</span>
              <span className="text-xs text-muted">
                {person.login}
              </span>
            </>
          );
          const row = "min-h-12 w-full flex-col items-start rounded-2xl border border-border bg-surface px-4 py-3 text-left shadow-card [overflow-wrap:anywhere] hover:border-accent/60";
          return (
            <li key={person.id}>
              <button type="button" onClick={() => setSelected(person)} className={`${row} flex lg:hidden`}>
                {summary}
              </button>
              <Link to={`/people/${person.id}`} className={`${row} hidden lg:flex`}>
                {summary}
              </Link>
            </li>
          );
        })}
      </ul>
          )} />
      )}
      {selected && (
        <Modal title={selected.full_name} onClose={() => setSelected(null)}>
          <Link to={`/people/${selected.id}`} className="block rounded-xl border border-border px-4 py-3">
            Меню
          </Link>
          <Link to={`/people/${selected.id}/settings`} className="block rounded-xl border border-border px-4 py-3">
            Настройки
          </Link>
        </Modal>
      )}
    </div>
  );
}
