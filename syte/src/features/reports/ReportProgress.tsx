import type { ReportGeneration } from "../../api/reports";

export function ReportProgress({ generation }: { generation: ReportGeneration | null }) {
  if (!generation) return null;

  const label = generation === "excel" ? "Готовим файл Excel…" : "Формируем отчёт…";
  return (
    <div className="mb-4 rounded-xl border border-border bg-surface px-4 py-3">
      <p role="status" className="mb-2 text-sm font-medium">{label}</p>
      <progress aria-label={label} className="block h-2 w-full accent-accent" />
    </div>
  );
}
