/**
 * k9o-redshift-bridge — write-back path.
 *
 * Redshift inherits Postgres libpq protocol; parameter placeholders are
 * `$1`, `$2` positional. Identifier quoting: double-quote "name".
 */

import {
  resolveConflict as sharedResolveConflict,
  buildAuditLedgerRow as sharedBuildAuditLedgerRow,
  type AuditLedgerRow,
  type WriteBackRequest,
  type ConflictResolution,
  type WriteOutcome,
} from "./shared/index.ts";
import { stackDocumentToRedshiftRow, validateRedshiftTableMapping, type TableMapping } from "./schema-mapper.ts";

export type { ConflictResolution, WriteOutcome };
export type RedshiftWriteOutcome = WriteOutcome;
export type RedshiftWriteBackRequest = Omit<WriteBackRequest, "vendorTargetFqn"> & {
  vendorTargetFqn: string;
  mapping: TableMapping;
};

export function resolveConflict(req: RedshiftWriteBackRequest): ConflictResolution {
  return sharedResolveConflict(req);
}

export function buildInsertStatement(mapping: TableMapping, document: Record<string, unknown>): { statement: string; values: (string | null)[] } {
  validateRedshiftTableMapping(mapping);
  const row = stackDocumentToRedshiftRow(document, mapping);
  const cols = mapping.columns.filter(c => c.vendorColumn in row);
  if (cols.length === 0) throw new Error("buildInsertStatement: no mappable columns in document");
  const colNames = cols.map(c => `"${c.vendorColumn}"`).join(", ");
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
  const values = cols.map(c => row[c.vendorColumn] ?? null);
  const statement = `INSERT INTO ${quoteFqn(mapping.vendorTableFqn)} (${colNames}) VALUES (${placeholders})`;
  return { statement, values };
}

export function buildUpdateStatement(mapping: TableMapping, document: Record<string, unknown>, primaryKeyValues: Record<string, unknown>): { statement: string; values: (string | null)[] } {
  validateRedshiftTableMapping(mapping);
  const row = stackDocumentToRedshiftRow(document, mapping);
  const pkSet = new Set(mapping.primaryKey);
  const setCols = mapping.columns.filter(c => c.vendorColumn in row && !pkSet.has(c.vendorColumn));
  if (setCols.length === 0) throw new Error("buildUpdateStatement: no non-PK columns to update");
  const setExpr = setCols.map((c, i) => `"${c.vendorColumn}" = $${i + 1}`).join(", ");
  const setValues = setCols.map(c => row[c.vendorColumn] ?? null);
  const pkCols = mapping.primaryKey;
  const pkColMaps = pkCols.map(pkc => mapping.columns.find(cm => cm.vendorColumn === pkc)!);
  const whereExpr = pkCols.map((c, i) => `"${c}" = $${setValues.length + i + 1}`).join(" AND ");
  const pkValues: (string | null)[] = pkColMaps.map((colMap) => {
    const k9oField = colMap.k9oField;
    const value = primaryKeyValues[k9oField];
    if (value === null || value === undefined) throw new Error(`buildUpdateStatement: primary key value missing for ${k9oField}`);
    return String(value);
  });
  const statement = `UPDATE ${quoteFqn(mapping.vendorTableFqn)} SET ${setExpr} WHERE ${whereExpr}`;
  return { statement, values: [...setValues, ...pkValues] };
}

export function buildDeleteStatement(mapping: TableMapping, primaryKeyValues: Record<string, unknown>): { statement: string; values: (string | null)[] } {
  validateRedshiftTableMapping(mapping);
  const pkCols = mapping.primaryKey;
  const pkColMaps = pkCols.map(pkc => mapping.columns.find(cm => cm.vendorColumn === pkc)!);
  const whereExpr = pkCols.map((c, i) => `"${c}" = $${i + 1}`).join(" AND ");
  const pkValues: (string | null)[] = pkColMaps.map((colMap) => {
    const k9oField = colMap.k9oField;
    const value = primaryKeyValues[k9oField];
    if (value === null || value === undefined) throw new Error(`buildDeleteStatement: primary key value missing for ${k9oField}`);
    return String(value);
  });
  const statement = `DELETE FROM ${quoteFqn(mapping.vendorTableFqn)} WHERE ${whereExpr}`;
  return { statement, values: pkValues };
}

function quoteFqn(fqn: string): string {
  return fqn.split(".").map(part => `"${part}"`).join(".");
}

export function buildAuditLedgerRow(
  bridgeId: string, targetTableFqn: string, op: string,
  outcome: RedshiftWriteOutcome, resolution: string,
  actor: { role: string; endUserId: string },
  options?: { vendorPosition?: string; notes?: string; nowMs?: number },
): AuditLedgerRow {
  return sharedBuildAuditLedgerRow(bridgeId, targetTableFqn, op, outcome, resolution, actor, options);
}
