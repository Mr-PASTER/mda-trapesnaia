import { createContext, useContext, useState } from "react";

export function Table({
  children,
  responsive = false,
  className = "",
}: {
  children: React.ReactNode;
  responsive?: boolean;
  className?: string;
}) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-border bg-surface shadow-card lg:rounded-lg lg:[&_[data-table-badge]]:rounded-md lg:[&_[data-table-badge]]:whitespace-nowrap">
      <table className={`w-full border-collapse text-sm ${responsive ? "block lg:table" : ""} ${className}`}>
        {children}
      </table>
    </div>
  );
}

export function Th({ children, className = "" }: { children?: React.ReactNode; className?: string }) {
  return (
    <th className={`border-b border-border-strong bg-sunken px-3 py-2 text-left text-xs font-medium text-muted lg:py-1.5 ${className}`}>
      {children}
    </th>
  );
}

export function Td({ children, className = "" }: { children?: React.ReactNode; className?: string }) {
  return <td className={`border-b border-border px-3 py-2 align-middle lg:py-1.5 ${className}`}>{children}</td>;
}

export function TableActions({
  children,
  wrapInPairs = false,
}: {
  children: React.ReactNode;
  wrapInPairs?: boolean;
}) {
  const desktopLayout = wrapInPairs
    ? "lg:grid-cols-[repeat(2,max-content)] @min-[25rem]/actions:grid-flow-col @min-[25rem]/actions:auto-cols-max @min-[25rem]/actions:grid-cols-none!"
    : "lg:grid-flow-col lg:auto-cols-max";
  const actions = (
    <div className={`flex flex-wrap gap-2 lg:grid lg:justify-end lg:gap-1.5 lg:[&_button]:min-h-8 lg:[&_button]:rounded-md lg:[&_button]:px-2.5 lg:[&_button]:text-xs lg:[&_button]:whitespace-nowrap ${desktopLayout}`}>
      {children}
    </div>
  );
  return wrapInPairs ? <div className="lg:@container/actions">{actions}</div> : actions;
}
const ExpandedRow = createContext(false);

export function ResponsiveRow({
  summary,
  children,
}: {
  summary: React.ReactNode;
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <ExpandedRow.Provider value={expanded}>
      <tr className="block border-b border-border last:border-0 lg:table-row">
        <td className="block lg:hidden">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="flex min-h-12 w-full items-center justify-between gap-2 px-3 py-2 text-left"
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{summary}</span>
            <span className="shrink-0 text-muted" aria-hidden="true">{expanded ? "−" : "+"}</span>
          </button>
        </td>
        {children}
      </tr>
    </ExpandedRow.Provider>
  );
}

export function ResponsiveTd({
  label,
  children,
  className = "",
}: {
  label?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const expanded = useContext(ExpandedRow);
  return (
    <Td className={`${expanded ? "block" : "hidden"} border-b-0 [overflow-wrap:anywhere] lg:table-cell lg:border-b ${className}`}>
      {label && <span className="mb-1 block text-xs text-muted lg:hidden">{label}</span>}
      {children}
    </Td>
  );
}
