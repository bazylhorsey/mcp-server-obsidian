/**
 * Filesystem helpers shared by the local connector and the services.
 */

import { promises as fs } from 'fs';
import path from 'path';
import { errorMessage } from './errors.js';
import { isInsideVault } from './paths.js';

export interface WalkedFile {
  /** Vault-relative path with forward slashes. */
  relativePath: string;
  absolutePath: string;
  size: number;
  mtime: Date;
  birthtime: Date;
}

export interface WalkOptions {
  /** Lower-case extensions to collect, including the dot, e.g. `['.md']`. */
  extensions: string[];
  /** Vault-relative folder to start from. Defaults to the vault root. */
  subfolder?: string;
  /** Follow symbolic links that lead outside the vault. */
  allowSymlinkEscape?: boolean;
}

const SKIPPED_FOLDERS = new Set(['node_modules']);

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/**
 * List files under a vault folder.
 *
 * Hidden entries (`.obsidian`, `.trash`, `.git`, ...) are not part of the
 * vault's content and are skipped, as is `node_modules`. Symbolic links are
 * followed only while they stay inside the vault, unless told otherwise, and
 * a link back to a folder already visited is not entered twice.
 */
export async function walkVault(vaultPath: string, options: WalkOptions): Promise<WalkedFile[]> {
  const root = path.resolve(vaultPath);
  const realRoot = await fs.realpath(root);
  const extensions = new Set(options.extensions.map((extension) => extension.toLowerCase()));
  const files: WalkedFile[] = [];
  const visited = new Set<string>();

  const startRelative = options.subfolder ? options.subfolder.split('/').filter(Boolean) : [];
  const startAbsolute = path.join(root, ...startRelative);

  let startReal: string;
  try {
    startReal = await fs.realpath(startAbsolute);
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') {
      return files;
    }
    throw error;
  }

  const insideVault = (real: string) => real === realRoot || isInsideVault(realRoot, real);

  // The starting folder may itself be a link that leaves the vault.
  if (!options.allowSymlinkEscape && !insideVault(startReal)) {
    return files;
  }

  const pending: Array<{ absolute: string; real: string; relative: string[] }> = [
    { absolute: startAbsolute, real: startReal, relative: startRelative },
  ];

  while (pending.length > 0) {
    const folder = pending.pop()!;
    if (visited.has(folder.real)) {
      continue;
    }
    visited.add(folder.real);

    let entries;
    try {
      entries = await fs.readdir(folder.absolute, { withFileTypes: true });
    } catch (error) {
      const code = errorCode(error);
      // A folder that vanished or cannot be read is skipped, not fatal.
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') {
        continue;
      }
      throw error;
    }

    await Promise.all(
      entries.map(async (entry) => {
        if (entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name)) {
          return;
        }

        const absolute = path.join(folder.absolute, entry.name);
        const relative = [...folder.relative, entry.name];
        let real = path.join(folder.real, entry.name);
        let isDirectory = entry.isDirectory();
        let isFile = entry.isFile();

        try {
          if (entry.isSymbolicLink()) {
            real = await fs.realpath(absolute);
            if (!options.allowSymlinkEscape && !insideVault(real)) {
              return;
            }
            const target = await fs.stat(absolute);
            isDirectory = target.isDirectory();
            isFile = target.isFile();
          }

          if (isDirectory) {
            pending.push({ absolute, real, relative });
            return;
          }

          if (!isFile || !extensions.has(path.extname(entry.name).toLowerCase())) {
            return;
          }

          const stats = await fs.stat(absolute);
          files.push({
            relativePath: relative.join('/'),
            absolutePath: absolute,
            size: stats.size,
            mtime: stats.mtime,
            birthtime: stats.birthtime,
          });
        } catch (error) {
          const code = errorCode(error);
          // Broken link, or a file removed while we were looking.
          if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'EACCES' || code === 'EPERM') {
            return;
          }
          throw error;
        }
      })
    );
  }

  return files.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
}

const lockChains = new Map<string, Promise<void>>();

/**
 * Run `task` while holding an in-process lock on `key`.
 *
 * Read-modify-write sequences on one file (adding a node to a canvas, say)
 * must not interleave: MCP clients routinely issue several tool calls at once,
 * and without a lock the last writer silently discards the others' changes.
 */
export async function withFileLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = lockChains.get(key) ?? Promise.resolve();
  const run = previous.then(task);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  lockChains.set(key, tail);

  try {
    return await run;
  } finally {
    if (lockChains.get(key) === tail) {
      lockChains.delete(key);
    }
  }
}

/**
 * True when a file or folder exists at `absolutePath` (without following a
 * final symbolic link).
 */
export async function pathExists(absolutePath: string): Promise<boolean> {
  try {
    await fs.lstat(absolutePath);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') {
      return false;
    }
    throw error;
  }
}

const FS_ERROR_TEXT: Record<string, string> = {
  ENOENT: 'File not found',
  ENOTDIR: 'File not found',
  EEXIST: 'File already exists',
  EISDIR: 'Path is a folder, not a file',
  EACCES: 'Permission denied',
  EPERM: 'Permission denied',
  ENOSPC: 'No space left on device',
  EROFS: 'File system is read-only',
};

/**
 * Describe an error for a tool result.
 *
 * Node's filesystem errors embed the absolute path, which tells the model
 * where the vault lives on disk and nothing it needs. They are rewritten in
 * terms of the vault-relative path the caller used.
 */
export function describeError(error: unknown, displayPath?: string): string {
  const code = errorCode(error);
  if (code) {
    const syscall = (error as NodeJS.ErrnoException).syscall;
    const text = FS_ERROR_TEXT[code] ?? (typeof syscall === 'string' ? `${syscall} failed (${code})` : undefined);
    if (text) {
      return displayPath ? `${text}: ${displayPath}` : text;
    }
  }
  return errorMessage(error);
}
