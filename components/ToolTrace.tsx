import type { ToolTraceEntry } from "../lib/agent/types";

export function ToolTrace({ entries }: { entries: ToolTraceEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <details className="trace-details">
      <summary>Show steps ({entries.length})</summary>
      <div className="trace">
        {entries.map((entry, index) => (
          <span
            key={`${entry.name}-${index}`}
            className={`trace-chip ${entry.ok ? "trace-ok" : "trace-fail"}`}
            title={entry.args ? JSON.stringify(entry.args) : undefined}
          >
            {entry.name}: {entry.summary}
          </span>
        ))}
      </div>
    </details>
  );
}
