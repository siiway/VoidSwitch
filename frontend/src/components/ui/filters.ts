// Filtering and layout helpers for the list pages, on top of the SiiWay
// FilterBuilder: the operators a field type offers, reading a committed filter
// set back into typed values, and asking the server for a window.

import type { FilterCondition, FilterField, FilterOperator } from "@siiway/ui-react";
import { validFilter as validSharedFilter } from "@siiway/ui-react";

export function validFilter(fields: FilterField[], condition: FilterCondition): boolean {
  const field = fields.find((candidate) => candidate.id === condition.field);
  if (field && (field.type === "text" || field.type === "number") &&
      (condition.operator === "in" || condition.operator === "notIn")) {
    return validSharedFilter([{ ...field, type: "choice" }], condition) &&
      (field.type !== "number" || condition.values.every((value) => Number.isFinite(Number(value))));
  }
  return validSharedFilter(fields, condition);
}

/** The operators each field type offers, mirroring the server's whitelist. */
export const OPERATORS_BY_TYPE: Record<FilterField["type"], FilterOperator[]> = {
  text: ["eq", "ne", "contains", "notContains", "prefix", "wildcard", "in", "notIn", "empty", "notEmpty"],
  number: ["eq", "ne", "lt", "lte", "gt", "gte", "in", "notIn", "empty", "notEmpty"],
  time: ["before", "after", "between", "empty", "notEmpty"],
  boolean: ["eq", "ne", "empty", "notEmpty"],
  choice: ["eq", "ne", "in", "notIn", "empty", "notEmpty"],
  set: ["any", "all", "none", "empty", "notEmpty"],
};

/** The operator a field starts with when it is first added. */
export function defaultOperator(field: FilterField): FilterOperator {
  return field.defaultOperator ?? OPERATORS_BY_TYPE[field.type][0];
}

/** The first value of a condition, or `""`. */
export function firstValue(conditions: FilterCondition[], field: string): string {
  const condition = conditions.find((c) => c.field === field);
  return condition?.values[0] ?? "";
}

/** Every value of a condition, or `[]`. */
export function valuesOf(conditions: FilterCondition[], field: string): string[] {
  return conditions.find((c) => c.field === field)?.values ?? [];
}

/** Replaces (or adds) one condition, keeping the order the user built. */
export function withCondition(
  conditions: FilterCondition[],
  condition: FilterCondition,
): FilterCondition[] {
  const index = conditions.findIndex((c) => c.field === condition.field);
  if (index < 0) return [...conditions, condition];
  const next = conditions.slice();
  next.splice(index, 1, condition);
  return next;
}

/** Replaces a condition without introducing a duplicate field. */
export function settingValue(
  conditions: FilterCondition[],
  field: string,
  values: string[],
): FilterCondition[] {
  const existing = conditions.find((c) => c.field === field);
  return withCondition(conditions, {
    field,
    operator: existing?.operator ?? "eq",
    values,
  });
}

/** Encodes a committed filter set for the API's `filters` parameters. */
export function filterQuery(conditions: FilterCondition[]): URLSearchParams {
  const params = new URLSearchParams();
  for (const condition of conditions) {
    const values = condition.field === "time" ? condition.values.map(localInputToIso) : condition.values;
    params.append("filters", JSON.stringify({ ...condition, values }).replaceAll("&", "\\u0026"));
  }
  return params;
}

/** The `datetime-local` string the FilterBuilder produces, as an ISO instant.
 *  The picker shows local wall-clock time, so it is read as local time. */
export function localInputToIso(value: string): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** An ISO instant back into a `datetime-local` field's local wall-clock form. */
export function isoToLocalInput(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

/** A relative time window ending now, for a "last N" preset. */
export function windowSince(hours: number): { start: string; end: string } {
  const now = Date.now();
  return {
    start: new Date(now - hours * 3600 * 1000).toISOString(),
    end: new Date(now).toISOString(),
  };
}
