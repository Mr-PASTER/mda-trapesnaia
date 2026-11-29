import { useState } from "react";
import { todayIso } from "../../lib/dates";
import { dailyExportUrl, runReportGeneration, useDailyReport } from "../../api/reports";
import { ReportTable, type ReportHallRow } from "./ReportTable";
import { downloadExport } from "./downloadExport";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Input } from "../../components/ui/Input";
import { readReservePref, writeReservePref } from "../../lib/reportPrefs";
import { ReportProgress } from "./ReportProgress";

export function DailyReportPage() {
  const [date, setDate] = useState(todayIso);
  const [appliedDate, setAppliedDate] = useState(date);
  const [reserve, setReserve] = useState(readReservePref);
  const [downloadError, setDownloadError] = useState(false);
  const { query, reportKey, generation } = useDailyReport(appliedDate);
  const { data, isFetching, isError } = query;
  const busy = generation !== null || isFetching;
  const hasChanges = date !== appliedDate;

  const rows: ReportHallRow[] = (data?.halls ?? []).map((h) => ({
    hallId: h.hall_id,
    hallName: h.hall_name,
    meals: h.meals,
    total: h.day_total,
    reserveTotal: h.day_reserve_total,
  }));

  function handleGenerate() {
    if (!date || busy) return;
    setDownloadError(false);
    if (hasChanges) setAppliedDate(date);
    else void query.refetch();
  }

  function handleExport() {
    if (busy || hasChanges) return;
    setDownloadError(false);
    void runReportGeneration(reportKey, "excel", () =>
      downloadExport(dailyExportUrl(appliedDate, undefined, reserve)),
    ).catch(() => setDownloadError(true));
  }

  function toggleReserve(next: boolean) {
    setReserve(next);
    writeReservePref(next);
  }

  return (
    <div className="mx-auto max-w-6xl p-4">
      <h1 className="mb-4 text-xl font-semibold">Отчёт за день</h1>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm">
          Дата
          <Input type="date" value={date} disabled={busy} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={reserve} disabled={busy} onChange={(e) => toggleReserve(e.target.checked)}
                 className="h-4 w-4 accent-accent" />
          С резервом
        </label>
        <Button type="button" onClick={handleGenerate} disabled={busy || !date}>
          Сформировать
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={busy || hasChanges}
          onClick={handleExport}
        >
          Скачать Excel
        </Button>
      </div>

      {downloadError && <p className="mb-4 text-sm font-medium text-accent">Не удалось скачать файл</p>}
      <ReportProgress generation={generation ?? (isFetching ? "table" : null)} />
      {!hasChanges && isError && <p className="text-sm font-medium text-accent">Не удалось загрузить отчёт</p>}
      {!hasChanges && data && rows.length === 0 && <EmptyState title="За выбранный день данных нет" />}
      {!hasChanges && rows.length > 0 && (
        <ReportTable rows={rows} grandTotal={data!.grand_total} grandReserveTotal={data!.grand_reserve_total} />
      )}
    </div>
  );
}
