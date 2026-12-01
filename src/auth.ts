/**
 * k9o-redshift-bridge — bridge configuration shape + validation.
 *
 * This file holds no credential: the connection comes from the install's
 * binding, which the platform driver resolves.
 *
 * Auth modes:
 *   - password: standard username + password in connection string
 *   - iam: AWS STS GetClusterCredentials API → temporary credentials
 *   - federated: SAML-based federation via AWS IAM Identity Center
 *
 * CDC limitation: Redshift does NOT support logical replication. Available CDC
 * vehicles:
 *   1. xid sequence polling — query STL_QUERY_METRICS / SVV_TRANSACTIONS for
 *      DML transactions touching tracked tables; xid is monotone-ish (assigned
 *      by leader, but not strictly monotone across all nodes)
 *   2. Snapshot diff approach — periodically diff table snapshots; high-cost
 *      but accurate; suitable for low-velocity tables
 *   3. Materialised view + STREAM (preview feature) — recent addition
 *
 *   Bridge v1.0.0 supports xid polling as primary; snapshot diff as fallback.
 */

import { validateBridgeIdentifier } from "./shared/index.ts";

export type AuthMode = "password" | "iam" | "federated";
export type CdcVehicle = "xid_polling" | "snapshot_diff" | "stream_preview";

export type BridgeConnectionConfig = {
  /** Auth mode */
  authMode: AuthMode;
  /** CDC vehicle */
  cdcVehicle: CdcVehicle;
  /** Cluster identifier (for IAM GetClusterCredentials calls) */
  clusterId: string;
  /** AWS region (for IAM auth) */
  awsRegion: string;
  /** Bridge identifier */
  bridgeId: string;
};

/**
 * validateClusterId — AWS Redshift cluster identifier rules.
 *
 * 1-63 chars; lowercase letters / digits / hyphen; must start with letter;
 * cannot end with hyphen; cannot contain two consecutive hyphens.
 */
export function validateClusterId(s: string): void {
  if (!s) throw new Error("clusterId is empty.");
  if (s.length > 63) throw new Error("clusterId exceeds 63-char limit.");
  if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(s)) {
    throw new Error(`clusterId must be lowercase letter-start, no trailing hyphen: got "${s}".`);
  }
  if (s.includes("--")) {
    throw new Error(`clusterId cannot contain consecutive hyphens: got "${s}".`);
  }
}

/**
 * validateAwsRegion — basic AWS region format check.
 */
export function validateAwsRegion(s: string): void {
  if (!s) throw new Error("awsRegion is empty.");
  if (!/^[a-z]{2,3}-[a-z]+-[0-9]+$/.test(s)) {
    throw new Error(`awsRegion must match "<area>-<sub>-<digit>" (e.g. us-east-1): got "${s}".`);
  }
}

export function validateBridgeConfig(c: Partial<BridgeConnectionConfig>): asserts c is BridgeConnectionConfig {
  if (!c.bridgeId) throw new Error("bridgeId is required.");
  validateBridgeIdentifier(c.bridgeId, "bridgeId");
  validateClusterId(c.clusterId ?? "");
  validateAwsRegion(c.awsRegion ?? "");
  c.authMode = c.authMode ?? "password";
  c.cdcVehicle = c.cdcVehicle ?? "xid_polling";
}
