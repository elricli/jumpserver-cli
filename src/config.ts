import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { CredentialSource } from "./authentication-mode.js";
import { isPlainObject } from "./json.js";

export interface CliConfig extends CredentialSource {
  host?: string | undefined;
  org?: string | undefined;
}

const CONFIG_KEYS = [
  "host",
  "accessKeyId",
  "accessKeySecret",
  "token",
  "privateToken",
  "org"
] satisfies Array<keyof CliConfig>;

export function resolveConfigPath(
  explicitPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (explicitPath) {
    return explicitPath;
  }
  if (env.JMS_CONFIG) {
    return env.JMS_CONFIG;
  }
  if (env.XDG_CONFIG_HOME) {
    return join(env.XDG_CONFIG_HOME, "jms", "config.json");
  }
  return join(homedir(), ".config", "jms", "config.json");
}

export function loadConfig(configPath: string): CliConfig {
  if (!existsSync(configPath)) {
    return {};
  }

  const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid config file: ${configPath}`);
  }
  return pickConfigFields(parsed);
}

export async function saveConfig(configPath: string, config: CliConfig): Promise<void> {
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(configPath, 0o600);
}

export function tokenConfig(updates: CliConfig & { token: string }): CliConfig {
  return pickConfigFields({
    host: updates.host,
    token: updates.token,
    org: updates.org
  });
}

export function accessKeyConfig(
  updates: CliConfig & { accessKeyId: string; accessKeySecret: string }
): CliConfig {
  return pickConfigFields({
    host: updates.host,
    accessKeyId: updates.accessKeyId,
    accessKeySecret: updates.accessKeySecret,
    org: updates.org
  });
}

function pickConfigFields(input: Record<string, unknown>): CliConfig {
  const config: CliConfig = {};
  for (const key of CONFIG_KEYS) {
    const value = input[key];
    if (Object.hasOwn(input, key) && typeof value === "string" && value.length > 0) {
      config[key] = value;
    }
  }
  return config;
}
