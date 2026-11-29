import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";
import type { components } from "./schema";

export type DailyReport = components["schemas"]["DailyReportOut"];
export type PeriodReport = components["schemas"]["PeriodReportOut"];
export type MealReport = components["schemas"]["MealReportOut"];

export type ReportGeneration = "table" | "excel";
let activeReport: { key: string; kind: ReportGeneration } | null = null;
const listeners = new Set<() => void>();

function subscribeToReportGeneration(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function notifyReportGeneration() {
  listeners.forEach((listener) => listener());
}

export async function runReportGeneration<T>(
  key: string, kind: ReportGeneration, operation: () => Promise<T>,
): Promise<T> {
  if (activeReport) throw new Error("report_already_in_progress");
  activeReport = { key, kind };
  notifyReportGeneration();
  try {
    return await operation();
  } finally {
    activeReport = null;
    notifyReportGeneration();
  }
}

function hallQuery(hallId?: string): string {
  return hallId ? `&hall_id=${hallId}` : "";
}

export function fetchDailyReport(date: string, hallId?: string): Promise<DailyReport> {
  return apiFetch<DailyReport>(`/accountant/report?date=${date}${hallQuery(hallId)}`);
}

export function fetchPeriodReport(from: string, to: string, hallId?: string): Promise<PeriodReport> {
  return apiFetch<PeriodReport>(`/accountant/report/period?from=${from}&to=${to}${hallQuery(hallId)}`);
}

function useReportQuery<T>(queryKey: string[], fetchReport: () => Promise<T>) {
  const generation = useSyncExternalStore(subscribeToReportGeneration, () => activeReport);
  const reportKey = JSON.stringify(queryKey);
  const query = useQuery({
    queryKey,
    enabled: !generation || generation.key === reportKey,
    refetchOnReconnect: false,
    queryFn: () => runReportGeneration(reportKey, "table", fetchReport),
  });
  return { query, reportKey, generation: generation?.kind ?? null };
}

export function useDailyReport(date: string, hallId?: string) {
  return useReportQuery(
    ["report", "daily", date, hallId ?? "all"],
    () => fetchDailyReport(date, hallId),
  );
}

export function usePeriodReport(from: string, to: string, hallId?: string) {
  return useReportQuery(
    ["report", "period", from, to, hallId ?? "all"],
    () => fetchPeriodReport(from, to, hallId),
  );
}

export function dailyExportUrl(date: string, hallId?: string, reserve = false): string {
  return `/api/v1/accountant/report/export?date=${date}${hallQuery(hallId)}&reserve=${reserve}`;
}

export function periodExportUrl(from: string, to: string, hallId?: string, reserve = false): string {
  return `/api/v1/accountant/report/period/export?from=${from}&to=${to}${hallQuery(hallId)}&reserve=${reserve}`;
}
