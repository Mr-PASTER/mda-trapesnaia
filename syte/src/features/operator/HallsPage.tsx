import { useState } from "react";
import { ResponsiveRow, ResponsiveTd, Table, TableActions, Th } from "../../components/ui/Table";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Badge } from "../../components/ui/Badge";
import { Spinner } from "../../components/ui/Spinner";
import { useToast } from "../../components/ui/Toast";
import { useCreateHall, useDeleteHall, useHalls, useUpdateHall } from "../../api/operator";
import { ApiError } from "../../api/client";

export function HallsPage() {
  const toast = useToast();
  const { data, isLoading } = useHalls();
  const create = useCreateHall();
  const update = useUpdateHall();
  const remove = useDeleteHall();
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  function report(err: unknown) {
    if (err instanceof ApiError && err.status === 409) toast("Зал с таким названием уже есть");
    else if (err instanceof ApiError && err.status === 400) toast("Нельзя: операция запрещена");
    else toast("Не удалось выполнить");
  }

  return (
    <div className="mx-auto max-w-3xl p-4">
      <h1 className="mb-4 text-xl font-semibold">Залы</h1>

      <div className="mb-4 flex gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Название зала" className="min-w-0" />
        <Button
          onClick={async () => {
            try {
              await create.mutateAsync(name.trim());
              setName("");
              toast("Зал добавлен");
            } catch (err) {
              report(err);
            }
          }}
          disabled={!name.trim() || create.isPending}
        >
          Добавить
        </Button>
      </div>

      {isLoading && <Spinner />}
      {data && (
        <Table responsive>
          <thead className="hidden lg:table-header-group">
            <tr>
              <Th>Название</Th>
              <Th>Статус</Th>
              <Th className="text-right">Действия</Th>
            </tr>
          </thead>
          <tbody className="block lg:table-row-group">
            {data.map((hall) => (
              <ResponsiveRow key={hall.id} summary={<><span className="block font-medium">{hall.name}</span><span className="block text-xs text-muted">{hall.is_active ? "активен" : "выключен"}</span></>}>
                <ResponsiveTd label="Название">
                  {editing?.id === hall.id ? (
                    <Input value={editing.name} onChange={(e) => setEditing({ id: hall.id, name: e.target.value })} />
                  ) : (
                    hall.name
                  )}
                </ResponsiveTd>
                <ResponsiveTd label="Статус">{hall.is_active ? <Badge>активен</Badge> : <Badge tone="accent">выключен</Badge>}</ResponsiveTd>
                <ResponsiveTd className="text-right">
                  <TableActions>
                    {editing?.id === hall.id ? (
                      <Button
                        variant="ghost"
                        onClick={async () => {
                          try {
                            await update.mutateAsync({ id: hall.id, name: editing.name.trim() });
                            setEditing(null);
                            toast("Сохранено");
                          } catch (err) {
                            report(err);
                          }
                        }}
                      >
                        Сохранить
                      </Button>
                    ) : (
                      <>
                        <Button variant="ghost" onClick={() => setEditing({ id: hall.id, name: hall.name })}>
                          Переименовать
                        </Button>
                        {hall.is_active && (
                          <Button
                            variant="danger"
                            onClick={async () => {
                              try {
                                await remove.mutateAsync(hall.id);
                                toast("Зал выключен");
                              } catch (err) {
                                report(err);
                              }
                            }}
                          >
                            Выключить
                          </Button>
                        )}
                      </>
                    )}
                  </TableActions>
                </ResponsiveTd>
              </ResponsiveRow>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
