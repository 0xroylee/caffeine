import { readProgress } from "./board-view.ts";
import { readReportSamples } from "./report.ts";
import type { Plugin, PluginManifest } from "../shared/plugin-contract.ts";

export const reportingManifest = {
  id: "caffeine-reporting",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["reporting"],
} as const satisfies PluginManifest;

export const reportingPlugin: Plugin<typeof reportingManifest> = {
  manifest: reportingManifest,
  implementations: { reporting: { readProgress, readSamples: readReportSamples } },
};
