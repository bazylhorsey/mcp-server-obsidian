/**
 * Configuration management for the MCP server
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { z } from 'zod';
import { errorMessage } from './errors.js';
import type { VaultConfig } from '../types/index.js';
import type { PeriodicNotesConfigInput } from '../types/periodic.js';
import type { TemplatesConfigInput } from '../types/template.js';
import type { ObsidianAPIConfig } from '../api/ObsidianAPI.js';

export interface ServerConfig {
  vaults: VaultConfig[];
  obsidianApi?: ObsidianAPIConfig;
  /** Folders, file-name formats and templates for periodic notes. */
  periodicNotes?: PeriodicNotesConfigInput;
  /** Where templates live and how their date variables are formatted. */
  templates?: TemplatesConfigInput;
  server?: {
    name?: string;
    version?: string;
  };
}

export interface LoadConfigOptions {
  /** Environment to read. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Working directory. Defaults to `process.cwd()`. */
  cwd?: string;
  /** Home directory. Defaults to `os.homedir()`. */
  home?: string;
  /**
   * Folder the server is installed in. A config file next to the server is
   * found no matter which directory the MCP client starts it from.
   */
  packageRoot?: string;
}

export const CONFIG_FILE_NAME = 'obsidian-mcp.json';

const DEFAULT_CONFIG: ServerConfig = {
  vaults: [],
  server: {
    name: 'mcp-server-obsidian'
  }
};

const periodSchema = z.object({
  enabled: z.boolean().optional(),
  folder: z.string().optional(),
  format: z.string().optional(),
  template: z.string().optional(),
  templatePath: z.string().optional(),
});

const periodicNotesSchema = z.object({
  daily: periodSchema.optional(),
  weekly: periodSchema.optional(),
  monthly: periodSchema.optional(),
  yearly: periodSchema.optional(),
});

const templatesSchema = z.object({
  folder: z.string().optional(),
  dateFormat: z.string().optional(),
  timeFormat: z.string().optional(),
});

const vaultSchema = z
  .object({
    name: z.string({ error: 'Each vault must have a "name"' }).min(1, 'Each vault must have a "name"'),
    type: z.enum(['local', 'remote'], { error: 'Vault "type" must be "local" or "remote"' }),
    path: z.string().optional(),
    url: z.string().optional(),
    apiKey: z.string().optional(),
    syncInterval: z.number().nonnegative().optional(),
    readOnly: z.boolean().optional(),
    allowSymlinksOutsideVault: z.boolean().optional(),
    rescanIntervalMs: z.number().nonnegative().optional(),
    periodicNotes: periodicNotesSchema.optional(),
    templates: templatesSchema.optional(),
  })
  .superRefine((vault, context) => {
    if (vault.type === 'local' && !vault.path) {
      context.addIssue({ code: 'custom', path: ['path'], message: 'Local vaults must have a "path"' });
    }
    if (vault.type === 'remote') {
      if (!vault.url) {
        context.addIssue({ code: 'custom', path: ['url'], message: 'Remote vaults must have a "url"' });
      } else if (!/^https?:\/\//i.test(vault.url)) {
        context.addIssue({ code: 'custom', path: ['url'], message: 'Remote vault "url" must start with http:// or https://' });
      }
    }
  });

const configSchema = z
  .object({
    vaults: z.array(vaultSchema, { error: 'Configuration must have a "vaults" array' }),
    obsidianApi: z
      .object({
        restApiUrl: z.string().optional(),
        apiKey: z.string().optional(),
        vaultName: z.string().optional(),
      })
      .optional(),
    periodicNotes: periodicNotesSchema.optional(),
    templates: templatesSchema.optional(),
    server: z
      .object({
        name: z.string().optional(),
        version: z.string().optional(),
      })
      .optional(),
  })
  .superRefine((config, context) => {
    const seen = new Set<string>();
    config.vaults.forEach((vault, index) => {
      if (seen.has(vault.name)) {
        context.addIssue({
          code: 'custom',
          path: ['vaults', index, 'name'],
          message: `Vault name "${vault.name}" is used more than once`,
        });
      }
      seen.add(vault.name);
    });
  });

function isMissingFile(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Expand a leading `~` and make the path absolute, relative to `baseDir`.
 */
export function expandPath(value: string, baseDir: string, home: string = os.homedir()): string {
  let expanded = value.trim();
  if (expanded === '~') {
    expanded = home;
  } else if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    expanded = path.join(home, expanded.slice(2));
  }
  return path.resolve(baseDir, expanded);
}

/**
 * Where a config file is looked for when none is named, in order.
 */
export function defaultConfigPaths(options: LoadConfigOptions = {}): string[] {
  const cwd = options.cwd ?? process.cwd();
  const home = options.home ?? os.homedir();

  const candidates = [
    path.join(cwd, CONFIG_FILE_NAME),
    ...(options.packageRoot ? [path.join(options.packageRoot, CONFIG_FILE_NAME)] : []),
    path.join(home, `.${CONFIG_FILE_NAME}`),
  ];

  return Array.from(new Set(candidates.map(candidate => path.resolve(candidate))));
}

async function readConfigFile(configPath: string, options: LoadConfigOptions): Promise<ServerConfig> {
  const content = await fs.readFile(configPath, 'utf-8');

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new Error(`not valid JSON (${errorMessage(error)})`, { cause: error });
  }

  // Relative vault paths are relative to the file that names them.
  return validateConfig(parsed, path.dirname(path.resolve(configPath)), options.home);
}

/**
 * Load configuration from file or environment
 *
 * Order: the file named by `configPath` (or the `OBSIDIAN_MCP_CONFIG`
 * environment variable), then `obsidian-mcp.json` in the working directory,
 * next to the server, or `~/.obsidian-mcp.json`, then environment variables.
 *
 * A config file that exists but cannot be used is an error, never silently
 * skipped: starting with no vaults because of a typo helps nobody.
 */
export async function loadConfig(configPath?: string, options: LoadConfigOptions = {}): Promise<ServerConfig> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  // Try to load from specified path
  const explicitPath = configPath ?? env.OBSIDIAN_MCP_CONFIG;
  if (explicitPath) {
    const resolved = expandPath(explicitPath, cwd, options.home);
    try {
      return await readConfigFile(resolved, options);
    } catch (error) {
      const reason = isMissingFile(error) ? 'file not found' : errorMessage(error);
      throw new Error(`Failed to load config from ${resolved}: ${reason}`, { cause: error });
    }
  }

  // Try to load from default locations
  for (const defaultPath of defaultConfigPaths(options)) {
    try {
      return await readConfigFile(defaultPath, options);
    } catch (error) {
      if (isMissingFile(error)) {
        // Continue to next path
        continue;
      }
      throw new Error(
        `Failed to load config from ${defaultPath}: ${errorMessage(error)}`,
        { cause: error }
      );
    }
  }

  // Load from environment variables
  const envConfig = loadFromEnvironment(env, cwd, options.home);
  if (envConfig.vaults.length > 0) {
    return envConfig;
  }

  // Return default config
  console.warn(
    `No configuration found: create ${CONFIG_FILE_NAME}, pass --config <file>, or set OBSIDIAN_VAULT_PATH`
  );
  return { ...DEFAULT_CONFIG, vaults: [], server: { ...DEFAULT_CONFIG.server } };
}

/**
 * Load configuration from environment variables
 */
function loadFromEnvironment(env: NodeJS.ProcessEnv, cwd: string, home?: string): ServerConfig {
  const config: Record<string, any> = {
    vaults: [],
    server: { ...DEFAULT_CONFIG.server }
  };

  const readOnly = /^(1|true|yes)$/i.test(env.OBSIDIAN_READ_ONLY ?? '') ? true : undefined;

  // Load vault from environment
  if (env.OBSIDIAN_VAULT_PATH) {
    config.vaults.push({
      name: env.OBSIDIAN_VAULT_NAME || 'default',
      type: 'local',
      path: env.OBSIDIAN_VAULT_PATH,
      readOnly
    });
  }

  if (env.OBSIDIAN_REMOTE_URL) {
    const syncInterval = Number.parseInt(env.OBSIDIAN_SYNC_INTERVAL ?? '', 10);
    config.vaults.push({
      name: env.OBSIDIAN_REMOTE_NAME || 'remote',
      type: 'remote',
      url: env.OBSIDIAN_REMOTE_URL,
      apiKey: env.OBSIDIAN_REMOTE_API_KEY,
      syncInterval: Number.isFinite(syncInterval) && syncInterval > 0 ? syncInterval : undefined,
      readOnly
    });
  }

  // Load Obsidian API config
  if (env.OBSIDIAN_API_URL) {
    config.obsidianApi = {
      restApiUrl: env.OBSIDIAN_API_URL,
      apiKey: env.OBSIDIAN_API_KEY,
      vaultName: env.OBSIDIAN_VAULT_NAME
    };
  }

  return validateConfig(config, cwd, home);
}

/**
 * Validate and normalize configuration
 */
export function validateConfig(config: unknown, baseDir: string = process.cwd(), home?: string): ServerConfig {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('Invalid configuration format');
  }

  const result = configSchema.safeParse(config);
  if (!result.success) {
    const details = result.error.issues
      .map(issue => {
        const where = issue.path
          .map((part, index) => (typeof part === 'number' ? `[${part}]` : index === 0 ? String(part) : `.${String(part)}`))
          .join('');
        return where ? `${where}: ${issue.message}` : issue.message;
      })
      .join('; ');
    throw new Error(`Invalid configuration: ${details}`);
  }

  const { vaults, obsidianApi, periodicNotes, templates, server } = result.data;

  return {
    vaults: vaults.map(vault => ({
      ...vault,
      // `~/Documents/Vault` and paths relative to the config file both work.
      ...(vault.path ? { path: expandPath(vault.path, baseDir, home) } : {})
    })),
    obsidianApi,
    periodicNotes,
    templates,
    server: server ?? { ...DEFAULT_CONFIG.server }
  };
}

/**
 * Save configuration to file
 */
export async function saveConfig(config: ServerConfig, configPath: string): Promise<void> {
  const content = JSON.stringify(config, null, 2);
  await fs.writeFile(configPath, content, 'utf-8');
}

/**
 * Create example configuration file
 */
export function getExampleConfig(): ServerConfig {
  return {
    vaults: [
      {
        name: 'my-vault',
        type: 'local',
        path: '/path/to/obsidian/vault'
      },
      {
        name: 'remote-vault',
        type: 'remote',
        url: 'https://your-sync-server.example.com/api',
        apiKey: 'your-api-key-here',
        syncInterval: 60000
      }
    ],
    obsidianApi: {
      restApiUrl: 'http://127.0.0.1:27123',
      apiKey: 'your-api-key-here',
      vaultName: 'my-vault'
    },
    server: {
      name: 'mcp-server-obsidian',
      version: '1.0.0'
    }
  };
}
