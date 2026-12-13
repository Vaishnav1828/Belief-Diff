import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STORE_DIR, createProvider, type ProbeSettings, type Provider, type ProviderName } from "@belief-diff/core";

/** Per-repository settings, kept next to the store in .belief-diff/config.json. */
export interface Config {
  provider?: ProviderName;
  model?: string;
  /** Most beliefs sent to the model in one check. Free Gemini keys allow about 20 calls a day per model. */
  maxJudged?: number;
  /** Write probe tests for beliefs the judge says broke. Default true. */
  probes?: boolean;
  /** Most probes per check. Default 3. */
  maxProbes?: number;
  /** Where probes go and how they run, if the defaults don't fit the repo. */
  probe?: ProbeSettings;
}

export function configPath(root: string): string {
  return join(root, STORE_DIR, "config.json");
}

export function readConfig(root: string): Config {
  const path = configPath(root);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Config) : {};
}

export function writeConfig(root: string, config: Config): void {
  writeFileSync(configPath(root), JSON.stringify(config, null, 2) + "\n");
}

export function providerFor(root: string): Provider {
  const config = readConfig(root);
  return createProvider({ provider: config.provider, model: config.model });
}
