/**
 * k9o-redshift-bridge — xid-polling CDC envelope normalisation.
 *
 *   Redshift xid (transaction id) is a 64-bit sequence assigned by the cluster
 *   leader. Polling queries against STL_QUERY_METRICS + SVV_TRANSACTIONS yield
 *   the txn touching tracked tables; bridge then SELECTs from the tables
 *   filtered by xmin (system column) > last_seen_xid.
 *
 *   Caveats:
 *   - xid is NOT strictly monotone across all nodes (leader-assigned but can
 *     wrap on long-running clusters; bridge tracks per-xid commit_ts to handle)
 *   - DELETE detection requires snapshot comparison OR explicit DELETE
 *     triggers (Redshift triggers are limited; v1.0.0 supports INSERT/UPDATE
 *     via xmin, falls back to snapshot diff for DELETEs)
 */

import {
  type Position,
  parseNumericPosition,
  type CdcOp,
  deepEqual,
} from "./shared/index.ts";
import { redshiftRowToStackDocument, type TableMapping } from "./schema-mapper.ts";

export type RedshiftCdcSource = {
  /** Redshift xid (transaction id; numeric string) */
  xid: string;
  /** Commit timestamp (unix ms; from STL_QUERY.starttime) */
  tsMs: number;
  /** Database name */
  db: string;
  /** Fully-qualified "schema.table" */
  table: string;
};

export type RedshiftCdcEnvelope = {
  op: CdcOp;
  source: RedshiftCdcSource;
  before: Record<string, string | null> | null;
  after: Record<string, string | null> | null;
  receivedAtMs: number;
};

export type NormalisedRedshiftCdcEvent = {
  op: CdcOp;
  tableFqn: string;
  xid: string;
  commitTsMs: number;
  document: Record<string, unknown> | null;
  primaryKeyValues: Record<string, unknown>;
  receivedAtMs: number;
};

export function classifyDmlOperation(stmt: string): CdcOp {
  const s = stmt.toUpperCase().trim();
  if (s.startsWith("INSERT")) return "c";
  if (s.startsWith("UPDATE")) return "u";
  if (s.startsWith("DELETE")) return "d";
  if (s.startsWith("MERGE")) return "u";  // MERGE typically UPSERTs
  if (s.startsWith("COPY")) return "c";   // COPY = bulk insert
  if (s.startsWith("TRUNCATE")) return "unknown";
  return "unknown";
}

export function extractRedshiftPosition(env: RedshiftCdcEnvelope): Position {
  return parseNumericPosition(env.source.xid, "redshift-xid");
}

/** extractRedshiftTxId — the envelope's transaction id (xid), so a tick counts distinct transactions. */
export function extractRedshiftTxId(env: RedshiftCdcEnvelope): string | null {
  return env.source.xid === "" ? null : env.source.xid;
}

export function normaliseRedshiftEnvelope(
  env: RedshiftCdcEnvelope,
  mappings: ReadonlyMap<string, TableMapping>,
): NormalisedRedshiftCdcEvent | null {
  const mapping = mappings.get(env.source.table);
  if (!mapping) return null;

  const rowSource = env.op === "d" ? env.before : env.after;
  const document = rowSource ? redshiftRowToStackDocument(rowSource, mapping) : null;

  const primaryKeyValues: Record<string, unknown> = {};
  if (rowSource) {
    for (const pkCol of mapping.primaryKey) {
      const colMap = mapping.columns.find(c => c.vendorColumn === pkCol);
      if (colMap && pkCol in rowSource) {
        primaryKeyValues[colMap.k9oField] = document?.[colMap.k9oField] ?? null;
      }
    }
  }

  return {
    op: env.op,
    tableFqn: env.source.table,
    xid: env.source.xid,
    commitTsMs: env.source.tsMs,
    document,
    primaryKeyValues,
    receivedAtMs: env.receivedAtMs,
  };
}

export function extractBeforeAfterDelta(
  env: RedshiftCdcEnvelope,
  mapping: TableMapping,
): Record<string, { before: unknown; after: unknown }> {
  if (env.op !== "u" || !env.before || !env.after) return {};
  const delta: Record<string, { before: unknown; after: unknown }> = {};
  const beforeDoc = redshiftRowToStackDocument(env.before, mapping);
  const afterDoc = redshiftRowToStackDocument(env.after, mapping);
  const allFields = new Set<string>([...Object.keys(beforeDoc), ...Object.keys(afterDoc)]);
  for (const field of allFields) {
    if (!deepEqual(beforeDoc[field], afterDoc[field])) {
      delta[field] = { before: beforeDoc[field], after: afterDoc[field] };
    }
  }
  return delta;
}
