"use client";

import { useRef, useState } from "react";
import { CheckCircle2, CircleAlert, Download, FileSpreadsheet, Upload, X } from "lucide-react";
import { csvToRecipients, tagKey, type CsvList } from "@/lib/merge";
import { buttonStyles, cn } from "./ui";

export type CsvState = { name: string; text: string; list: CsvList };

export type BulkRun = {
  total: number;
  done: number;
  sent: number;
  failed: { email: string; error: string }[];
  running: boolean;
  stopped?: boolean;
  error?: string;
};

const SAMPLE = "email,first_name,company\nada@example.com,Ada,Analytical Engines\ngrace@example.com,Grace,Compilers Inc\n";

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The "To" area in bulk mode: pick a CSV, check what was found, insert its columns as tags. */
export function BulkCsvPanel({
  csv,
  onChange,
  onInsertTag,
  baseTags,
  disabled,
}: {
  csv: CsvState | null;
  onChange: (csv: CsvState | null) => void;
  onInsertTag: (tag: string) => void;
  baseTags: string[];
  disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [showInvalid, setShowInvalid] = useState(false);

  async function load(file: File | undefined) {
    setError("");
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return setError("That CSV is over 5 MB.");
    const text = await file.text();
    const list = csvToRecipients(text);
    if (!list.columns.length) return setError("That file has no header row.");
    onChange({ name: file.name, text, list });
  }

  return (
    <div className="space-y-3 px-4 py-3">
      <div className="flex items-start gap-3">
        <span className="w-14 shrink-0 pt-1.5 text-xs text-muted">To</span>
        {csv ? (
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <FileSpreadsheet className="size-4 shrink-0 text-emerald-600" />
              <span className="max-w-56 truncate font-medium">{csv.name}</span>
              <span className="text-muted">
                · {csv.list.recipients.length} recipient{csv.list.recipients.length === 1 ? "" : "s"}
              </span>
              <button type="button" disabled={disabled} onClick={() => onChange(null)} className={cn(buttonStyles.ghost, "h-7 px-1.5")} aria-label="Remove CSV">
                <X className="size-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
              <label className="inline-flex items-center gap-1.5">
                Email column
                <select
                  value={csv.list.emailColumn}
                  disabled={disabled}
                  onChange={(e) => onChange({ ...csv, list: csvToRecipients(csv.text, e.target.value) })}
                  className="rounded border border-border bg-surface px-1 py-0.5 text-fg"
                >
                  {csv.list.columns.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              {csv.list.duplicates > 0 && <span>{csv.list.duplicates} duplicate{csv.list.duplicates === 1 ? "" : "s"} skipped</span>}
              {csv.list.invalid.length > 0 && (
                <button type="button" onClick={() => setShowInvalid((v) => !v)} className="text-amber-700 underline-offset-2 hover:underline dark:text-amber-300">
                  {csv.list.invalid.length} invalid row{csv.list.invalid.length === 1 ? "" : "s"} skipped
                </button>
              )}
            </div>
            {showInvalid && csv.list.invalid.length > 0 && (
              <ul className="max-h-28 overflow-auto rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
                {csv.list.invalid.slice(0, 200).map((r) => (
                  <li key={r.row}>
                    Row {r.row}: {r.value || "(empty)"}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              void load(e.dataTransfer.files[0]);
            }}
            className={cn("flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-sm", drag && "border-accent bg-accent/5")}
          >
            <button type="button" disabled={disabled} onClick={() => input.current?.click()} className={buttonStyles.secondary}>
              <Upload className="size-4" /> Choose CSV
            </button>
            <span className="text-xs text-muted">or drop it here. One email per row; every column becomes a {"{{tag}}"}.</span>
            <button type="button" onClick={() => download("easymail-sample.csv", SAMPLE)} className="text-xs text-accent hover:underline">
              Sample CSV
            </button>
          </div>
        )}
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv,text/plain"
          className="hidden"
          onChange={(e) => {
            void load(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      {error && <p className="pl-[4.25rem] text-xs text-danger">{error}</p>}
      {csv && (
        <div className="flex flex-wrap items-center gap-1.5 sm:pl-[4.25rem]">
          <span className="mr-1 text-xs text-muted">Insert:</span>
          {[...csv.list.columns.map(tagKey), ...baseTags.filter((t) => !csv.list.columns.map(tagKey).includes(t))].map((t) => (
            <button
              key={t}
              type="button"
              disabled={disabled}
              // Keep focus (and the cursor) in the subject or editor.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onInsertTag(t)}
              className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] hover:border-accent hover:text-accent"
            >
              {`{{${t}}}`}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function BulkProgress({ run, onStop, onDone, onReset }: { run: BulkRun; onStop: () => void; onDone: () => void; onReset: () => void }) {
  const pct = run.total ? Math.round((run.done / run.total) * 100) : 0;
  return (
    <div className="space-y-3 rounded-xl border border-border bg-surface p-4" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="inline-flex items-center gap-2 font-medium">
          {run.running ? (
            <>Sending… {run.done} of {run.total}</>
          ) : run.failed.length || run.error ? (
            <>
              <CircleAlert className="size-4 text-amber-600" /> {run.stopped ? "Stopped" : "Finished"}: {run.sent} sent, {run.failed.length} failed
            </>
          ) : (
            <>
              <CheckCircle2 className="size-4 text-emerald-600" /> {run.stopped ? `Stopped after ${run.sent} sent` : `All ${run.sent} emails sent`}
            </>
          )}
        </span>
        {run.running ? (
          <button type="button" onClick={onStop} className={buttonStyles.secondary}>
            Stop
          </button>
        ) : (
          <div className="flex gap-2">
            {run.failed.length > 0 && (
              <button
                type="button"
                onClick={() => download("failed-recipients.csv", ["email,error", ...run.failed.map((f) => `${csvCell(f.email)},${csvCell(f.error)}`)].join("\n"))}
                className={buttonStyles.secondary}
              >
                <Download className="size-4" /> Failed list
              </button>
            )}
            <button type="button" onClick={onReset} className={buttonStyles.secondary}>
              Close
            </button>
            <button type="button" onClick={onDone} className={buttonStyles.primary}>
              View in Sent
            </button>
          </div>
        )}
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-surface-2">
        <div className={cn("h-full rounded-full transition-all", run.failed.length ? "bg-amber-500" : "bg-accent")} style={{ width: `${pct}%` }} />
      </div>
      {run.error && <p className="text-sm text-danger">{run.error}</p>}
    </div>
  );
}
