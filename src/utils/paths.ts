/**
 * Vault path safety helpers.
 *
 * Every caller-supplied path that is turned into an absolute filesystem path
 * must be resolved through `resolveVaultPath`, so that it cannot escape the
 * selected vault root.
 *
 * See issues #3 and #5: note, canvas and template tools previously joined
 * untrusted paths straight onto the vault path, which allowed a malicious MCP
 * client to read, write and delete arbitrary files reachable by the server
 * process.
 */

import { promises as fs } from 'fs';
import path from 'path';

/**
 * Thrown when a caller-supplied path is unusable or would resolve outside the
 * selected vault.
 */
export class VaultPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultPathError';
  }
}

/**
 * Check whether `candidatePath` is a strict descendant of `vaultPath`.
 *
 * Uses `path.relative` instead of a string prefix comparison so that sibling
 * directories sharing a name prefix (`/vault-backup` next to `/vault`) and any
 * resolved `..` segments are handled correctly.
 */
export function isInsideVault(vaultPath: string, candidatePath: string): boolean {
  const root = path.resolve(vaultPath);
  const target = path.resolve(candidatePath);
  const relative = path.relative(root, target);

  // Resolving to the vault root itself is never a valid note/canvas/template
  // path, so treat it as outside.
  if (relative === '') {
    return false;
  }

  // `path.relative` returns an absolute path when the two paths are on
  // different roots or drives.
  if (path.isAbsolute(relative)) {
    return false;
  }

  // Only `..` as a whole segment escapes. `..foo` is a legitimate file name.
  return relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

/**
 * Resolve a vault-relative path to an absolute path, rejecting anything that
 * would leave the vault.
 *
 * Rejects null bytes, absolute paths, and `..` traversal segments, then
 * re-checks the resolved path against the vault root as defense in depth.
 *
 * @param vaultPath Absolute or cwd-relative vault root.
 * @param relativePath Vault-relative path supplied by a caller.
 * @returns The absolute, vault-contained path.
 * @throws {VaultPathError} If the path is empty, absolute, or escapes the vault.
 */
export function resolveVaultPath(vaultPath: string, relativePath: string): string {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new VaultPathError('Path is required');
  }

  if (relativePath.includes('\0')) {
    throw new VaultPathError('Path contains a null byte');
  }

  if (path.isAbsolute(relativePath)) {
    throw new VaultPathError(`Absolute paths are not allowed: ${relativePath}`);
  }

  // Split on both separators: on POSIX a backslash is a legal filename
  // character, but rejecting `..\` there costs nothing and keeps the rule
  // identical across platforms.
  const segments = relativePath.split(/[\\/]+/);
  if (segments.includes('..')) {
    throw new VaultPathError(`Path traversal is not allowed: ${relativePath}`);
  }

  const root = path.resolve(vaultPath);
  const resolved = path.resolve(root, relativePath);

  if (!isInsideVault(root, resolved)) {
    throw new VaultPathError(`Path resolves outside the vault: ${relativePath}`);
  }

  return resolved;
}

/**
 * Options for the filesystem-aware resolvers.
 */
export interface VaultPathOptions {
  /**
   * Follow symbolic links that point outside the vault. Off by default: a
   * link inside the vault must not be a way out of it.
   */
  allowSymlinkEscape?: boolean;
}

/**
 * Tidy a caller-supplied vault-relative path without resolving it.
 *
 * Backslashes become forward slashes (Obsidian forbids `\` in file names, so
 * this only ever turns a Windows-style path into the portable form), repeated
 * separators collapse, and a leading `./` or trailing `/` is dropped. `..`
 * segments and absolute paths are deliberately left alone so that
 * `resolveVaultPath` still sees and rejects them.
 */
export function normalizeVaultRelativePath(relativePath: string): string {
  if (typeof relativePath !== 'string') {
    throw new VaultPathError('Path is required');
  }

  let normalized = relativePath.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/');

  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }

  if (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }

  return normalized;
}

/**
 * Append `extension` unless the path already ends with it (case-insensitive).
 */
export function ensureExtension(relativePath: string, extension: string): string {
  if (relativePath.length === 0) {
    return relativePath;
  }
  return relativePath.toLowerCase().endsWith(extension.toLowerCase())
    ? relativePath
    : `${relativePath}${extension}`;
}

/**
 * Normalise a note path: portable separators and a `.md` extension.
 *
 * Note tools only ever touch Markdown files, so a path without the extension
 * names the note (`Projects/Plan` -> `Projects/Plan.md`) and anything else
 * simply is not a note.
 */
export function normalizeNotePath(notePath: string): string {
  return ensureExtension(normalizeVaultRelativePath(notePath), '.md');
}

/**
 * Normalise a canvas path: portable separators and a `.canvas` extension.
 */
export function normalizeCanvasPath(canvasPath: string): string {
  return ensureExtension(normalizeVaultRelativePath(canvasPath), '.canvas');
}

/**
 * Convert an absolute path inside the vault to its vault-relative form, always
 * with forward slashes so that note paths are identical on every platform.
 */
export function toVaultRelativePath(vaultPath: string, absolutePath: string): string {
  return path.relative(path.resolve(vaultPath), absolutePath).split(path.sep).join('/');
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Check that `resolvedPath`, after following symbolic links, is still inside
 * the vault.
 *
 * The path itself may not exist yet (a note about to be created), so the
 * deepest existing ancestor is the one that gets checked. A dangling link is
 * rejected outright: writing through it would create its target, wherever
 * that is.
 *
 * @throws {VaultPathError} If a symbolic link leads outside the vault.
 */
export async function assertRealPathInsideVault(
  vaultPath: string,
  resolvedPath: string,
  displayPath: string = resolvedPath
): Promise<void> {
  const root = path.resolve(vaultPath);
  const realRoot = await fs.realpath(root);

  let probe = resolvedPath;
  for (;;) {
    let exists = true;
    try {
      await fs.lstat(probe);
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
      exists = false;
    }

    if (exists) {
      let real: string;
      try {
        real = await fs.realpath(probe);
      } catch (error) {
        if (isMissing(error)) {
          throw new VaultPathError(`Path goes through a broken symbolic link: ${displayPath}`);
        }
        throw error;
      }

      if (real !== realRoot && !isInsideVault(realRoot, real)) {
        throw new VaultPathError(
          `Path resolves outside the vault through a symbolic link: ${displayPath}`
        );
      }
      return;
    }

    const parent = path.dirname(probe);
    if (parent === probe) {
      return;
    }
    probe = parent;
  }
}

/**
 * `resolveVaultPath` plus a symbolic-link check against the real filesystem.
 *
 * Use this for every path that is about to be read, written or deleted.
 *
 * @throws {VaultPathError} If the path is unusable, escapes the vault
 *   lexically, or escapes it through a symbolic link.
 */
export async function resolveVaultPathStrict(
  vaultPath: string,
  relativePath: string,
  options: VaultPathOptions = {}
): Promise<string> {
  const resolved = resolveVaultPath(vaultPath, relativePath);

  if (!options.allowSymlinkEscape) {
    await assertRealPathInsideVault(vaultPath, resolved, relativePath);
  }

  return resolved;
}

/**
 * A vault root as passed to the services: either the folder itself, or the
 * folder together with the path policy that applies to it.
 */
export type VaultRoot = string | ({ path: string } & VaultPathOptions);

/**
 * The folder of a `VaultRoot`.
 */
export function vaultRootPath(vault: VaultRoot): string {
  return typeof vault === 'string' ? vault : vault.path;
}

/**
 * Resolve a vault-relative path against a `VaultRoot`, applying its policy.
 *
 * @throws {VaultPathError} If the path is unusable or leaves the vault.
 */
export function resolveInVault(vault: VaultRoot, relativePath: string): Promise<string> {
  return typeof vault === 'string'
    ? resolveVaultPathStrict(vault, relativePath)
    : resolveVaultPathStrict(vault.path, relativePath, { allowSymlinkEscape: vault.allowSymlinkEscape });
}
