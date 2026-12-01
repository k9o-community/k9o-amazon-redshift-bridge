/**
 * k9o-amazon-redshift-bridge — Amazon Redshift Data Bridge for K9O Extensions.
 *
 * Surface-only release: a platform driver
 * runs this bridge, so the extension ships no function, no tables, no migrations, no schema block, no runtime API and
 * no background logic. It declares the two analytics surfaces with the databridge grants and egress from the
 * operator binding. The helper library in src/ is not shipped.
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

export const manifest: Manifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "amazon-redshift-bridge",
  name: "Redshift Bridge",
  version: "1.1.2",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev"
  },
  description:
    "Connects Amazon Redshift to K9O datasets: reads from a table in an Amazon Redshift cluster or Serverless workgroup into a dataset, and writes a dataset out to one. The connection comes from the install's binding.",
  permissions: [
    // No documents, collections, attributes or webhooks grants. The extension ships no function, so nothing calls them; a webhook subscription needs a declared verification scheme and a handler.
    // The databridge grants name the two surfaces; there is no extension code and no state table (a surface-only release ships the canonical empty bundle); egress hosts come from the operator binding.
    { domain: "databridge", action: "write_analytics", qualifier: "*" },
    { domain: "databridge", action: "read_analytics", qualifier: "*" },
    { domain: "egress", action: "fetch", qualifier: "@binding" },
  ],
  surfaces: {
    // No extension code: a platform driver runs this bridge. Direction is the surface; the kind is the vendor field.
    console: null,
    runtime_api: null,
    background_logic: null,
    analytics_write: { target: "install-bound", source_vendor: "redshift" },
    analytics_read: { target: "install-bound", sink_vendor: "redshift" },
  },
  attribution: {
    built_by: "kilimanjaro",
    function_category: "data-bridge",
  },
  listing: {
    tagline: "Connect K9O to Amazon Redshift",
    documentation_url: "https://github.com/k9o-community/k9o-amazon-redshift-bridge/docs/",
    long_description:
      "**Amazon Redshift connector for K9O.** Reads from a table in an Amazon Redshift cluster or Serverless workgroup into a K9O dataset, and writes a K9O dataset out to one. The connection is set when the connector is bound to a project. The bridge declares install-bound analytics surfaces (read into a dataset, write out of a dataset) with the databridge grants, and no Console, runtime API or background logic.",
    categories_secondary: ["data-bridge", "amazon-redshift-bridge"],
    keywords: ["amazon-redshift-bridge", "data-bridge", "redshift"],
  } as Manifest["listing"] & {
    readonly appIconUrl?: string;
    readonly bannerUrl?: string;
    readonly previewUrls?: readonly string[];
  },
};
