export {
  type AuditLedgerRow,
  type WriteOutcome,
  type WriteOutcomeKind,
  buildAuditLedgerRow,
} from "./audit-emit.ts";
export {
  validateBridgeIdentifier,
} from "./bridge-credential.ts";
export {
  type CdcOp,
  type Position,
  comparePositions,
  compareLsnStrings,
  highestLsn,
  parseNumericPosition,
  processConsumerTick,
} from "./cdc-consumer.ts";
export {
  deepEqual,
} from "./deep-equal.ts";
export {
  ALL_BRIDGE_TABLES,
  BRIDGE_AUDIT_LEDGER_SPEC,
  BRIDGE_CONFLICT_RESOLUTION_POLICIES_SPEC,
  BRIDGE_CONNECTIONS_SPEC,
  BRIDGE_SCHEMA_MAPPINGS_SPEC,
  BRIDGE_SYNC_STATE_SPEC,
  type DdlEmitter,
  type MigrationTableSpec,
  PostgresDdlEmitter,
  emitAllBridgeTablesDown,
  emitAllBridgeTablesUp,
} from "./migration-ddl.ts";
export {
  type ColumnMapping,
  type StackType,
  type TableMapping,
  canonicaliseTypeName,
  mapDocumentToRow,
  mapRowToDocument,
  validateTableMappingShape,
} from "./schema-mapper-helpers.ts";
export {
  type ConflictResolution,
  type WriteBackRequest,
  resolveConflict,
  withRegisteredPolicy,
  type RegisteredConflictPolicy,
  ExplicitMergeUnsupportedError,
  UnknownConflictStrategyError,
} from "./writer-conflict.ts";
