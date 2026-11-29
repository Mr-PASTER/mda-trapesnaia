import { useState } from "react";
import { todayIso } from "../../lib/dates";
import { periodExportUrl, runReportGeneration, usePeriodReport } from "../../api/reports";
import { ReportTable, type ReportHallRow } from "./ReportTable";
import { downloadExport } from "./downloadExport";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Input } from "../../components/ui/Input";
import { readReservePref, writeReservePref } from "../../lib/reportPrefs";
import { ReportProgress } from "./ReportProgress";

function firstDayOfMonth(): string {
  return `${todayIso().slice(0, 8)}01`;
}

export function PeriodReportPage() {
  const [from, setFrom] = useState(firstDayOfMonth());
  const [to, setTo] = useState(todayIso());
  const [applied, setApplied] = useState({ from, to });
  const [reserve, setReserve] = useState(readReservePref);
  const [downloadError, setDownloadError] = useState(false);
  const { query, reportKey, generation } = usePeriodReport(applied.from, applied.to);
  const { data, isFetching, isError } = query;
  const busy = generation !== null || isFetching;
  const hasChanges = from !== applied.from || to !== applied.to;
  const valid = Boolean(from && to && from <= to);

  const rows: ReportHallRow[] = (data?.halls ?? []).map((h) => ({
    hallId: h.hall_id,
    hallName: h.hall_name,
    meals: h.meals,
    total: h.period_total,
    reserveTotal: h.period_reserve_total,
  }));

  function handleGenerate() {
    if (!valid || busy) return;
    setDownloadError(false);
    if (hasChanges) setApplied({ from, to });
    else void query.refetch();
  }

  function handleExport() {
    if (busy || hasChanges) return;
    setDownloadError(false);
    void runReportGeneration(reportKey, "excel", () =>
      downloadExport(periodExportUrl(applied.from, applied.to, undefined, reserve)),
    ).catch(() => setDownloadError(true));
  }

  function toggleReserve(next: boolean) {
    setReserve(next);
    writeReservePref(next);
  }

  return (
    <div className="mx-auto max-w-6xl p-4">
      <h1 className="mb-4 text-xl font-semibold">Отчёт за период</h1>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm">
          С
          <Input type="date" value={from} disabled={busy} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="text-sm">
          По
          <Input type="date" value={to} disabled={busy} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={reserve} disabled={busy} onChange={(e) => toggleReserve(e.target.checked)}
                 className="h-4 w-4 accent-accent" />
          С резервом
        </label>
        <Button type="button" onClick={handleGenerate} disabled={busy || !valid}>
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
      {!hasChanges && data && rows.length === 0 && <EmptyState title="За выбранный период данных нет" />}
      {!hasChanges && rows.length > 0 && (
        <ReportTable rows={rows} grandTotal={data!.grand_total} grandReserveTotal={data!.grand_reserve_total} />
      )}
    </div>
  );
}
