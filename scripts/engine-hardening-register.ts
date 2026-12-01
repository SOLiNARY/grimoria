#!/usr/bin/env node
// Reconciles the Phase 5H finding register with its summary and schedule. The
// Markdown tables are the source; the counts are never hand-maintained.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DISPOSITIONS = [
  "fix-5h",
  "verify-5h",
  "defer-phase5",
  "defer-phase6",
  "defer-phase7-8",
  "owner-decision",
  "no-action",
] as const;

export type Disposition = (typeof DISPOSITIONS)[number];

export interface FindingRow {
  id: string;
  severity: string;
  owner: string;
  priority: string;
  disposition: Disposition;
  test: string;
  acceptance: string;
}

export interface RegisterCheck {
  rows: FindingRow[];
  counts: Record<string, number>;
  total: number;
  failures: string[];
}

function cells(line: string): string[] {
  const parts = line.split("|").map((cell) => cell.trim());
  if (parts[0] === "") parts.shift();
  if (parts.at(-1) === "") parts.pop();
  return parts;
}

function isDisposition(value: string): value is Disposition {
  return (DISPOSITIONS as readonly string[]).includes(value);
}

export function checkRegisterText(register: string, plan: string, tasks: string): RegisterCheck {
  const failures: string[] = [];
  const rows: FindingRow[] = [];
  const seenRows = new Set<string>();
  const scheduled = new Map<string, { disposition: Disposition; taskRef: string }>();
  const planned = new Set<string>();
  const taskIds = new Set<string>();
  const summary = new Map<string, number>();
  let summaryTotal: number | null = null;
  const taskPattern = /^\s*-\s*\[[ xX]\]\s+(\d+\.\d+)\b/m;

  for (const line of tasks.split(/\r?\n/)) {
    const match = taskPattern.exec(line);
    if (match?.[1]) taskIds.add(match[1]);
  }

  for (const line of register.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const fields = cells(line);
    if (fields.length === 7 && /^[A-Z][A-Z0-9-]*$/.test(fields[0]!) && isDisposition(fields[4]!)) {
      const row: FindingRow = {
        id: fields[0]!,
        severity: fields[1]!,
        owner: fields[2]!,
        priority: fields[3]!,
        disposition: fields[4]!,
        test: fields[5]!,
        acceptance: fields[6]!,
      };
      if (seenRows.has(row.id)) failures.push(`${row.id}: duplicate finding id`);
      seenRows.add(row.id);
      for (const [name, value] of Object.entries(row)) {
        if (name !== "disposition" && value.length === 0) {
          failures.push(`${row.id}: empty ${name}`);
        }
      }
      rows.push(row);
      continue;
    }
    if (
      fields.length === 4 &&
      /^[A-Z][A-Z0-9-]*$/.test(fields[0]!) &&
      isDisposition(fields[1]!) &&
      /^\d+$/.test(fields[2]!)
    ) {
      if (scheduled.has(fields[0]!)) {
        failures.push(`${fields[0]}: duplicate 5H schedule row`);
      }
      scheduled.set(fields[0]!, {
        disposition: fields[1]!,
        taskRef: fields[3] ?? "",
      });
      continue;
    }
    if (fields.length === 3 && /^\d+$/.test(fields[1]!.replaceAll("*", "").trim())) {
      const key = fields[0]!.replaceAll("*", "").trim();
      const value = Number(fields[1]!.replaceAll("*", "").trim());
      if (key === "Total") summaryTotal = value;
      else if (isDisposition(key)) summary.set(key, value);
    }
  }

  for (const line of plan.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const fields = cells(line);
    if (
      fields.length === 3 &&
      /^[A-Z][A-Z0-9-]*$/.test(fields[0]!) &&
      isDisposition(fields[1]!) &&
      /^\d+$/.test(fields[2]!)
    ) {
      planned.add(fields[0]!);
    }
  }

  const counts: Record<string, number> = Object.fromEntries(
    DISPOSITIONS.map((disposition) => [disposition, 0]),
  );
  for (const row of rows) counts[row.disposition] += 1;

  for (const position of DISPOSITIONS) {
    const actual = counts[position] ?? 0;
    const declared = summary.get(position);
    if (declared === undefined) failures.push(`summary has no ${position} count`);
    else if (declared !== actual) {
      failures.push(`summary ${position}=${declared}, table=${actual}`);
    }
  }
  if (summaryTotal === null) failures.push("summary has no total");
  else if (summaryTotal !== rows.length) {
    failures.push(`summary total=${summaryTotal}, table=${rows.length}`);
  }

  for (const row of rows) {
    if (row.disposition === "fix-5h" || row.disposition === "verify-5h") {
      const entry = scheduled.get(row.id);
      if (!entry) failures.push(`${row.id}: no 5H schedule row`);
      else {
        if (entry.disposition !== row.disposition) {
          failures.push(`${row.id}: schedule=${entry.disposition}, table=${row.disposition}`);
        }
        if (!entry.taskRef.trim()) {
          failures.push(`${row.id}: schedule has no task reference`);
        } else {
          const references = [...entry.taskRef.matchAll(/\b(\d+\.\d+)\b/g)].map(
            (match) => match[1]!,
          );
          if (references.length === 0) {
            failures.push(`${row.id}: task reference has no task id`);
          } else if (!references.some((id) => taskIds.has(id))) {
            failures.push(`${row.id}: task reference names no existing task`);
          }
        }
      }
      if (!planned.has(row.id)) failures.push(`${row.id}: no plan row`);
    }
  }
  for (const [id] of scheduled) {
    if (!rows.some((row) => row.id === id)) failures.push(`${id}: scheduled but not a finding`);
  }

  return { rows, counts, total: rows.length, failures };
}

export function checkRepository(root: string): RegisterCheck {
  const register = readFileSync(join(root, "docs/audits/engine-hardening/register.md"), "utf8");
  const plan = readFileSync(join(root, "docs/audits/engine-hardening/plan.md"), "utf8");
  const tasks = readFileSync(join(root, "openspec/changes/rust-engine-hardening/tasks.md"), "utf8");
  return checkRegisterText(register, plan, tasks);
}

function main(): void {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const check = checkRepository(root);
  if (check.failures.length) {
    for (const failure of check.failures) console.error(failure);
    process.exitCode = 1;
    return;
  }
  console.log(
    `Engine hardening register: ${check.total} rows, dispositions ${DISPOSITIONS.map((key) => `${key}=${check.counts[key]}`).join(", ")}.`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
