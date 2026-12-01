/**
 * k9o-redshift-bridge — analytics-forward path.
 *
 * Distinct from writer.ts's write-back-to-Redshift direction: this takes the
 * SAME normalised CDC events cdc.ts already produces (Redshift -> Stack) and
 * forwards them into an analytics dataset instead of/in addition to a
 * Stack table, via k9o.analytics.write() (the databridge/write_analytics grant).
 * The bridge owns the external protocol and the write path owns governance:
 * this module turns a CDC event into an analytics row; schema conformance
 * against the target dataset is checked by the write path.
 *
 * A delete's `document` is whatever cdc.ts reconstructed from the before
 * image — in practice just the primary-key columns. The `?? primaryKeyValues`
 * fallback only fires on the rare event with neither; either way _op="d" lets
 * the Dataset represent a tombstone if its schema declares one; nothing is
 * invented here.
 */

import { createExtensionClient, type ExtensionClient } from "@k9o/extension-runtime";
import type { NormalisedRedshiftCdcEvent } from "./cdc.ts";

export type AnalyticsForwardResult = {
  ingested: number;
  skipped: number;
  skippedDetails: ReadonlyArray<{ index: number; reason: string }>;
};

export function eventToAnalyticsRow(event: NormalisedRedshiftCdcEvent): Record<string, unknown> {
  return {
    ...(event.document ?? event.primaryKeyValues),
    _op: event.op,
    _table_fqn: event.tableFqn,
    _commit_ts_ms: event.commitTsMs,
    _xid: event.xid,
  };
}

/**
 * forwardToAnalytics — send a batch of already-normalised CDC events to the
 * named Pulse Analytics Dataset. `datasetSlug` must match a
 * `databridge`/`write_analytics` manifest grant for this bridge's install.
 * No-ops (returns zeros) on an empty batch rather than making a pointless call.
 */
export async function forwardToAnalytics(
  datasetSlug: string,
  events: readonly NormalisedRedshiftCdcEvent[],
  onError: "skip" | "reject" = "skip",
  k9o: Pick<ExtensionClient, "analytics"> = createExtensionClient(),
): Promise<AnalyticsForwardResult> {
  if (events.length === 0) return { ingested: 0, skipped: 0, skippedDetails: [] };
  const rows = events.map(eventToAnalyticsRow);
  const res = await k9o.analytics.write(datasetSlug, rows, { onError });
  return { ingested: res.ingested, skipped: res.skipped, skippedDetails: res.skippedDetails };
}
