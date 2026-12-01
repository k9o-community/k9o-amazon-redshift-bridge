/**
 * k9o-redshift-bridge — Redshift schema mapper.
 *
 *   Redshift is forked from Postgres 8.x; the type set largely overlaps but
 *   with notable Redshift-only additions (SUPER for JSON; HLLSKETCH for
 *   approximate distinct count; GEOMETRY/GEOGRAPHY for spatial).
 *
 *   Redshift                  K9O Stack
 *   --------                  ---------
 *   smallint/integer/bigint   number
 *   decimal/numeric           string (precision preserved)
 *   real/double precision     number
 *   boolean                   boolean
 *   char/varchar/bpchar       string
 *   date / timestamp / timestamptz / time / timetz  string
 *   geometry / geography      string (WKT)
 *   super                     object (semi-structured JSON-like; Redshift's VARIANT analogue)
 *   hllsketch                 string (binary preserved as base64)
 *   varbyte                   string (base64)
 */

import {
  type ColumnMapping as SharedColumnMapping,
  type TableMapping as SharedTableMapping,
  type StackType,
  canonicaliseTypeName,
  validateTableMappingShape,
  mapRowToDocument,
  mapDocumentToRow,
} from "./shared/index.ts";

export type RedshiftType =
  | "smallint" | "integer" | "bigint"
  | "decimal" | "numeric"
  | "real" | "double_precision"
  | "boolean"
  | "char" | "bpchar" | "varchar"
  | "date" | "timestamp" | "timestamptz" | "time" | "timetz"
  | "geometry" | "geography"
  | "super"
  | "hllsketch"
  | "varbyte"
  | "unknown";

const REDSHIFT_ALIASES: Readonly<Record<string, string>> = {
  "int": "integer",
  "int2": "smallint",
  "int4": "integer",
  "int8": "bigint",
  "float4": "real",
  "float8": "double_precision",
  "double precision": "double_precision",
  "bool": "boolean",
  "timestamp with time zone": "timestamptz",
  "timestamp without time zone": "timestamp",
  "time with time zone": "timetz",
  "time without time zone": "time",
  "character": "char",
  "character varying": "varchar",
};

const REDSHIFT_KNOWN_SET: ReadonlySet<string> = new Set([
  "smallint", "integer", "bigint",
  "decimal", "numeric",
  "real", "double_precision",
  "boolean",
  "char", "bpchar", "varchar",
  "date", "timestamp", "timestamptz", "time", "timetz",
  "geometry", "geography",
  "super", "hllsketch", "varbyte",
]);

export type ColumnMapping = SharedColumnMapping<RedshiftType>;
export type TableMapping = SharedTableMapping<RedshiftType>;

export function canonicalRedshiftType(rawType: string): RedshiftType {
  return canonicaliseTypeName(rawType, REDSHIFT_ALIASES, REDSHIFT_KNOWN_SET) as RedshiftType;
}

export function defaultStackType(t: RedshiftType): StackType {
  switch (t) {
    case "smallint": case "integer": case "bigint":
    case "real": case "double_precision":
      return "number";
    case "decimal": case "numeric":
    case "char": case "bpchar": case "varchar":
    case "date": case "timestamp": case "timestamptz": case "time": case "timetz":
    case "geometry": case "geography":
    case "hllsketch": case "varbyte":
      return "string";
    case "boolean":
      return "boolean";
    case "super":
      return "object";
    case "unknown":
      return "unknown";
    default: {
      const _ex: never = t;
      void _ex;
      return "unknown";
    }
  }
}

/**
 * validateRedshiftTableMapping — Redshift fqn shape: "schema.table".
 *
 * Identifier limit: 127 chars. Lowercase enforced.
 */
export function validateRedshiftTableMapping(t: TableMapping): void {
  validateTableMappingShape(t, REDSHIFT_KNOWN_SET as ReadonlySet<RedshiftType>);
  if (!/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(t.vendorTableFqn)) {
    throw new Error(`Redshift vendorTableFqn must be "schema.table" lowercase: got "${t.vendorTableFqn}".`);
  }
  for (const part of t.vendorTableFqn.split(".")) {
    if (part.length > 127) throw new Error(`Redshift identifier "${part}" exceeds 127-char limit.`);
  }
}

export function redshiftRowToStackDocument(
  row: Record<string, string | null>,
  mapping: TableMapping,
): Record<string, unknown> {
  return mapRowToDocument(row, mapping, defaultStackType);
}

export function stackDocumentToRedshiftRow(
  doc: Record<string, unknown>,
  mapping: TableMapping,
): Record<string, string | null> {
  return mapDocumentToRow(doc, mapping, defaultStackType);
}
