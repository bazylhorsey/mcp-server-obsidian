#!/usr/bin/env node

/**
 * mcp-server-obsidian
 * Provides access to Obsidian vaults through the Model Context Protocol
 *
 * This file is the command-line entry point: it reads the arguments and the
 * configuration, then serves MCP over stdio until the client goes away.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ObsidianMCPServer } from './server.js';
import { CONFIG_FILE_NAME, loadConfig } from './utils/config.js';
import { errorMessage } from './utils/errors.js';

// dist/index.js -> the package folder
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface CliOptions {
  configPath?: string;
  help: boolean;
  version: boolean;
}

function readPackageInfo(): { name: string; version: string; command: string } {
  const manifest = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf-8'));
  const name = String(manifest.name);
  // The command this package installs, for the usage text.
  const command = manifest.bin && typeof manifest.bin === 'object' ? Object.keys(manifest.bin)[0] : undefined;
  return { name, version: String(manifest.version), command: command ?? name };
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { help: false, version: false };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--version' || arg === '-v') {
      options.version = true;
    } else if (arg === '--config' || arg === '-c') {
      const value = argv[++i];
      if (!value) {
        throw new Error(`${arg} needs a file path`);
      }
      options.configPath = value;
    } else if (arg.startsWith('--config=')) {
      options.configPath = arg.slice('--config='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

function usage(name: string): string {
  return [
    `Usage: ${name} [--config <file>]`,
    '',
    'Serves Obsidian vaults over the Model Context Protocol on stdio.',
    '',
    'Options:',
    '  -c, --config <file>  Configuration file to use',
    '  -v, --version        Print the version and exit',
    '  -h, --help           Print this help and exit',
    '',
    'Without --config the configuration is taken from, in order:',
    '  1. the file named by the OBSIDIAN_MCP_CONFIG environment variable',
    `  2. ${CONFIG_FILE_NAME} in the current directory`,
    `  3. ${CONFIG_FILE_NAME} next to the server (${packageRoot})`,
    `  4. ~/.${CONFIG_FILE_NAME}`,
    '  5. the OBSIDIAN_VAULT_PATH / OBSIDIAN_VAULT_NAME environment variables',
  ].join('\n');
}

async function main(): Promise<void> {
  const packageInfo = readPackageInfo();

  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(errorMessage(error));
    console.error(usage(packageInfo.command));
    process.exit(2);
  }

  if (options.help) {
    process.stdout.write(`${usage(packageInfo.command)}\n`);
    return;
  }
  if (options.version) {
    process.stdout.write(`${packageInfo.version}\n`);
    return;
  }

  // Load configuration
  const config = await loadConfig(options.configPath, { packageRoot });

  const server = new ObsidianMCPServer(config, {
    name: config.server?.name || packageInfo.name,
    version: packageInfo.version,
  });

  // Handle shutdown
  let shuttingDown = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.error(`Shutting down (${reason})...`);
    try {
      await server.shutdown();
    } catch (error) {
      console.error('Error during shutdown:', error);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  // The client closing our stdin is how a stdio server is told to stop;
  // without this the process can outlive the client.
  process.stdin.on('end', () => void shutdown('client disconnected'));
  process.stdin.on('close', () => void shutdown('client disconnected'));

  await server.initialize();
  await server.connect(new StdioServerTransport());
  console.error(`Obsidian MCP server ${packageInfo.version} running on stdio`);
}

main().catch((error: unknown) => {
  console.error('Server error:', errorMessage(error));
  process.exit(1);
});
