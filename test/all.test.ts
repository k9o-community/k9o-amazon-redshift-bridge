import { describe, expect, test, beforeEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateClusterId, validateAwsRegion, validateBridgeConfig } from "../src/auth.ts";
import { canonicalRedshiftType, defaultStackType, validateRedshiftTableMapping, redshiftRowToStackDocument, stackDocumentToRedshiftRow, type TableMapping } from "../src/schema-mapper.ts";
import { classifyDmlOperation, extractRedshiftPosition, normaliseRedshiftEnvelope, extractBeforeAfterDelta, type RedshiftCdcEnvelope } from "../src/cdc.ts";
import { buildInsertStatement, buildUpdateStatement, buildDeleteStatement, resolveConflict, buildAuditLedgerRow } from "../src/writer.ts";
import { install, addConflictPolicy, handleCdcTick, runWriteBack, setAnalyticsDataset, runAnalyticsForwardTick, uninstall, resetAll } from "../src/main.ts";
import { eventToAnalyticsRow } from "../src/analytics-forward.ts";

const mapping: TableMapping = {
  bridgeId: "b1", collectionSlug: "users", vendorTableFqn: "public.users",
  columns: [
    { vendorColumn: "id", vendorType: "integer", k9oField: "id", nullable: false },
    { vendorColumn: "name", vendorType: "varchar", k9oField: "name", nullable: false },
    { vendorColumn: "balance", vendorType: "numeric", k9oField: "balance", nullable: true },
    { vendorColumn: "active", vendorType: "boolean", k9oField: "active", nullable: false },
    { vendorColumn: "metadata", vendorType: "super", k9oField: "metadata", nullable: true },
  ],
  primaryKey: ["id"],
};

const config = {
  bridgeId: "b1",
  authMode: "iam" as const,
  cdcVehicle: "xid_polling" as const,
  clusterId: "my-cluster",
  awsRegion: "us-east-1",
};

describe("auth", () => {
  test("validateClusterId", () => {
    expect(() => validateClusterId("my-cluster")).not.toThrow();
    expect(() => validateClusterId("c1")).not.toThrow();
    expect(() => validateClusterId("")).toThrow();
    expect(() => validateClusterId("Bad-Case")).toThrow();
    expect(() => validateClusterId("ends-")).toThrow();
    expect(() => validateClusterId("has--double")).toThrow(/consecutive/);
    expect(() => validateClusterId("a".repeat(64))).toThrow(/63/);
  });

  test("validateAwsRegion", () => {
    expect(() => validateAwsRegion("us-east-1")).not.toThrow();
    expect(() => validateAwsRegion("eu-west-2")).not.toThrow();
    expect(() => validateAwsRegion("ap-southeast-1")).not.toThrow();
    expect(() => validateAwsRegion("")).toThrow();
    expect(() => validateAwsRegion("us")).toThrow();
    expect(() => validateAwsRegion("us-east")).toThrow();
  });

  test("validateBridgeConfig happy", () => {
    expect(() => validateBridgeConfig(config)).not.toThrow();
  });
});

describe("schema-mapper", () => {
  test("canonicalRedshiftType + aliases", () => {
    expect(canonicalRedshiftType("integer")).toBe("integer");
    expect(canonicalRedshiftType("int4")).toBe("integer");
    expect(canonicalRedshiftType("int8")).toBe("bigint");
    expect(canonicalRedshiftType("bool")).toBe("boolean");
    expect(canonicalRedshiftType("character varying")).toBe("varchar");
    expect(canonicalRedshiftType("varchar(255)")).toBe("varchar");
    expect(canonicalRedshiftType("double precision")).toBe("double_precision");
    expect(canonicalRedshiftType("timestamp with time zone")).toBe("timestamptz");
    expect(canonicalRedshiftType("xml")).toBe("unknown");
  });

  test("defaultStackType — SUPER → object", () => {
    expect(defaultStackType("integer")).toBe("number");
    expect(defaultStackType("numeric")).toBe("string");
    expect(defaultStackType("boolean")).toBe("boolean");
    expect(defaultStackType("super")).toBe("object");
    expect(defaultStackType("geometry")).toBe("string");
    expect(defaultStackType("hllsketch")).toBe("string");
    expect(defaultStackType("varbyte")).toBe("string");
  });

  test("validateRedshiftTableMapping schema.table + 127-char limit", () => {
    expect(() => validateRedshiftTableMapping(mapping)).not.toThrow();
    expect(() => validateRedshiftTableMapping({ ...mapping, vendorTableFqn: "users" })).toThrow();
    expect(() => validateRedshiftTableMapping({ ...mapping, vendorTableFqn: `public.${"a".repeat(128)}` })).toThrow(/127/);
  });

  test("row→document + SUPER as object", () => {
    const doc = redshiftRowToStackDocument({ id: "5", name: "Alice", balance: "1234.56", active: "true", metadata: '{"k":"v"}' }, mapping);
    expect(doc.id).toBe(5);
    expect(doc.balance).toBe("1234.56");
    expect(doc.active).toBe(true);
    expect(doc.metadata).toEqual({ k: "v" });
  });

  test("document→row reverses", () => {
    const row = stackDocumentToRedshiftRow({ id: 42, name: "Bob", balance: "100", active: false, metadata: { x: 1 } }, mapping);
    expect(row.id).toBe("42");
    expect(row.active).toBe("f");
    expect(row.metadata).toBe('{"x":1}');
  });
});

describe("cdc", () => {
  test("classifyDmlOperation", () => {
    expect(classifyDmlOperation("INSERT INTO public.users")).toBe("c");
    expect(classifyDmlOperation("update public.users set ...")).toBe("u");
    expect(classifyDmlOperation("DELETE FROM x")).toBe("d");
    expect(classifyDmlOperation("MERGE INTO x")).toBe("u");
    expect(classifyDmlOperation("COPY x FROM 's3://bucket/'")).toBe("c");
    expect(classifyDmlOperation("TRUNCATE x")).toBe("unknown");
    expect(classifyDmlOperation("SELECT 1")).toBe("unknown");
  });

  const env = (op: "c" | "u" | "d", xid: string, row: Record<string, string | null> | null): RedshiftCdcEnvelope => ({
    op,
    source: { xid, tsMs: 1700000000000, db: "myapp", table: "public.users" },
    before: op === "d" ? row : null,
    after: op === "d" ? null : row,
    receivedAtMs: 1700000001000,
  });

  test("extractRedshiftPosition returns redshift-xid kind", () => {
    const e = env("c", "1500000", { id: "1" });
    const pos = extractRedshiftPosition(e);
    expect(pos.kind).toBe("redshift-xid");
    expect(pos.numeric).toBe(1500000n);
  });

  test("normaliseRedshiftEnvelope happy + delete + unmapped", () => {
    const map = new Map([[mapping.vendorTableFqn, mapping]]);
    const c = normaliseRedshiftEnvelope(env("c", "100", { id: "5", name: "Alice", balance: "10.5", active: "true", metadata: null }), map);
    expect(c?.op).toBe("c");
    expect(c?.document?.id).toBe(5);
    expect(c?.xid).toBe("100");
    const d = normaliseRedshiftEnvelope(env("d", "101", { id: "9", name: "Gone", balance: null, active: "false", metadata: null }), map);
    expect(d?.op).toBe("d");
    expect(d?.primaryKeyValues).toEqual({ id: 9 });
    const e = env("c", "102", { id: "1" });
    e.source.table = "other.coll";
    expect(normaliseRedshiftEnvelope(e, map)).toBeNull();
  });

  test("extractBeforeAfterDelta — SUPER detected as differ", () => {
    const e: RedshiftCdcEnvelope = {
      op: "u",
      source: { xid: "200", tsMs: 1700000000000, db: "myapp", table: "public.users" },
      before: { id: "5", name: "Old", balance: "1", active: "true", metadata: '{"v":1}' },
      after: { id: "5", name: "Old", balance: "1", active: "true", metadata: '{"v":2}' },
      receivedAtMs: 1700000001000,
    };
    const delta = extractBeforeAfterDelta(e, mapping);
    expect("metadata" in delta).toBe(true);
    expect("name" in delta).toBe(false);
  });
});

describe("writer — Redshift $N + double-quoted (Postgres-fork)", () => {
  test("INSERT", () => {
    const { statement, values } = buildInsertStatement(mapping, { id: 5, name: "Alice", balance: "10", active: true, metadata: null });
    expect(statement).toContain(`INSERT INTO "public"."users"`);
    expect(statement).toContain("VALUES ($1, $2, $3, $4, $5)");
    expect(values.length).toBe(5);
  });

  test("UPDATE", () => {
    const { statement, values } = buildUpdateStatement(mapping, { id: 5, name: "x", balance: "9", active: false, metadata: null }, { id: 5 });
    expect(statement).toContain(`"name" = $1`);
    expect(statement).toContain(`WHERE "id" = $5`);  // 4 set + 1 pk
    expect(values.length).toBe(5);
  });

  test("DELETE", () => {
    const { statement, values } = buildDeleteStatement(mapping, { id: 99 });
    expect(statement).toBe(`DELETE FROM "public"."users" WHERE "id" = $1`);
    expect(values).toEqual(["99"]);
  });

  test("rejects no non-PK + missing PK", () => {
    expect(() => buildUpdateStatement(mapping, { id: 1 }, { id: 1 })).toThrow();
    expect(() => buildDeleteStatement(mapping, {})).toThrow();
  });

  test("resolveConflict + buildAuditLedgerRow", () => {
    const r = resolveConflict({
      op: "update", vendorTargetFqn: "public.users", mapping,
      document: { id: 1, name: "x", balance: "5", active: true, metadata: null }, primaryKeyValues: { id: 1 },
      vendorPreImage: { id: "1", name: "y", balance: "5", active: "false", metadata: null },
      actorRole: "PROJECT_END_USER", endUserId: "u1",
    });
    expect(r.decision).toBe("proceed");
    const row = buildAuditLedgerRow("b1", "public.users", "update",
      { kind: "applied", statement: "UPDATE", rowsAffected: 1 }, "stack_won",
      { role: "PROJECT_END_USER", endUserId: "u1" }, { vendorPosition: "1500000" });
    expect(row.vendor_position).toBe("1500000");
  });
});

describe("main", () => {
  beforeEach(() => resetAll());
  test("install registers the bridge and holds no connection string", async () => {
    const b = await install(config, [mapping]);
    expect("connectionString" in b.config).toBe(false);
    expect(b.config.bridgeId).toBe("b1");
  });
  test("install rejects an invalid config", async () => {
    await expect(install({ ...config, bridgeId: "Bad Id" }, [])).rejects.toThrow();
  });
  test("install + tick + writeback + uninstall", async () => {
    await install(config, [mapping]);
    const r = handleCdcTick("b1", [
      { op: "c", source: { xid: "100", tsMs: 1700000000000, db: "myapp", table: "public.users" }, before: null, after: { id: "1", name: "x", balance: "1", active: "true", metadata: null }, receivedAtMs: 1700000001000 },
      { op: "u", source: { xid: "200", tsMs: 1700000000000, db: "myapp", table: "public.users" }, before: null, after: { id: "1", name: "y", balance: "1", active: "true", metadata: null }, receivedAtMs: 1700000001000 },
    ]);
    expect(r.events.length).toBe(2);
    expect(r.advancedToPosition.raw).toBe("200");
    const w = runWriteBack("b1", { op: "create", vendorTargetFqn: "public.users", mapping, document: { id: 5, name: "A", balance: "0", active: true, metadata: null }, primaryKeyValues: { id: 5 }, vendorPreImage: null, actorRole: "x", endUserId: "y" });
    expect(w.statement).toContain("INSERT INTO");
    expect(uninstall("b1")).toBe(true);
  });
});

describe("write-back fixes", () => {
  beforeEach(() => resetAll());
  const upd = (document: Record<string, unknown>, preImage: Record<string, string | null> | null) => ({
    op: "update" as const, vendorTargetFqn: "public.users", mapping,
    document, primaryKeyValues: { id: 1 }, vendorPreImage: preImage,
    actorRole: "PROJECT_END_USER", endUserId: "u1",
  });

  test("a policy registered with addConflictPolicy applies in runWriteBack", async () => {
    await install(config, [mapping]);
    addConflictPolicy("b1", "public.users", { strategy: "vector_clock", stackTsField: "ts", vendorTsField: "ts" });
    const w = runWriteBack("b1", upd(
      { id: 1, name: "x", balance: "1", active: true, metadata: null, ts: 100 },
      { id: "1", name: "y", balance: "1", active: "true", metadata: null, ts: 200 } as unknown as Record<string, string | null>,
    ));
    expect(w.outcome.kind).toBe("skipped");
    expect(w.auditRow.resolution).toBe("vendor_won");
  });

  test("a registered explicit_merge is refused, not run as last_write_wins", async () => {
    await install(config, [mapping]);
    addConflictPolicy("b1", "public.users", { strategy: "explicit_merge" });
    expect(() => runWriteBack("b1", upd({ id: 1, name: "x", balance: "1", active: true, metadata: null }, null))).toThrow(/explicit_merge/);
  });

  test("write-back builds the statement: outcome is built with no rowsAffected", async () => {
    await install(config, [mapping]);
    const w = runWriteBack("b1", { ...upd({ id: 5, name: "A", balance: "0", active: true, metadata: null }, null), op: "create", primaryKeyValues: { id: 5 } });
    expect(w.outcome.kind).toBe("built");
    expect(w.outcome.statement).toContain("INSERT INTO");
    expect("rowsAffected" in w.outcome).toBe(false);
    expect(w.auditRow.outcome_kind).toBe("built");
    expect(w.auditRow.rows_affected).toBe(0);
  });
});

describe("handleCdcTick txCount", () => {
  beforeEach(() => resetAll());
  const env = (xid: string): RedshiftCdcEnvelope => ({
    op: "c", source: { xid, tsMs: 1700000000000, db: "myapp", table: "public.users" },
    before: null, after: { id: "1", name: "x", balance: "1", active: "true", metadata: null }, receivedAtMs: 1700000001000,
  });
  test("counts distinct transactions by xid", async () => {
    await install(config, [mapping]);
    const r = handleCdcTick("b1", [env("100"), env("100"), env("200")]);
    expect(r.events.length).toBe(3);
    expect(r.txCount).toBe(2);
  });
});

describe("analytics-forward", () => {
  beforeEach(() => resetAll());
  test("no dataset configured -> null, no call made", async () => {
    await install(config, [mapping]);
    const r = await runAnalyticsForwardTick("b1", [
      { op: "c", source: { xid: "100", tsMs: 1700000000000, db: "myapp", table: "public.users" }, before: null, after: { id: "1", name: "x", balance: "1", active: "true", metadata: null }, receivedAtMs: 1700000001000 },
    ]);
    expect(r).toBeNull();
  });
  test("eventToAnalyticsRow: insert carries document + metadata", async () => {
    await install(config, [mapping]);
    const events = handleCdcTick("b1", [
      { op: "c", source: { xid: "100", tsMs: 1700000000000, db: "myapp", table: "public.users" }, before: null, after: { id: "1", name: "x", balance: "1", active: "true", metadata: null }, receivedAtMs: 1700000001000 },
    ]).events;
    const row = eventToAnalyticsRow(events[0]!);
    expect(row["_op"]).toBe("c");
    expect(row["_xid"]).toBe("100");
    expect(row["name"]).toBe("x");
  });
});

describe("slug follows the repo name without the k9o- prefix", () => {
  // Read as text: manifest.ts is not type-checked against the installed SDK in this repo (stale
  // @k9o/extension-manifest types), so importing it would add tsc errors unrelated to this pin.
  test("manifest slug is amazon-redshift-bridge and a platform driver runs it (no extension code)", () => {
    const src = readFileSync(join(import.meta.dir, "..", "manifest.ts"), "utf8");
    expect(src).toContain('slug: "amazon-redshift-bridge",');
    expect(src).toContain('analytics_write: { target: "install-bound", source_vendor: "redshift" }');
    expect(src).toContain("runtime_api: null");
  });
});
