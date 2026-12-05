import { promises as fs } from 'fs';
import path from 'path';
import {
  assertRealPathInsideVault,
  ensureExtension,
  isInsideVault,
  normalizeCanvasPath,
  normalizeNotePath,
  normalizeVaultRelativePath,
  resolveInVault,
  resolveVaultPath,
  resolveVaultPathStrict,
  toVaultRelativePath,
  vaultRootPath,
  VaultPathError,
} from '../paths.js';
import { createTempVault } from '../../__tests__/helpers.js';
import type { TempVault } from '../../__tests__/helpers.js';

describe('Vault path utils', () => {
  const vault = path.resolve('/tmp/test-vault');

  describe('isInsideVault', () => {
    it('accepts a direct child', () => {
      expect(isInsideVault(vault, path.join(vault, 'note.md'))).toBe(true);
    });

    it('accepts a nested descendant', () => {
      expect(isInsideVault(vault, path.join(vault, 'a', 'b', 'note.md'))).toBe(true);
    });

    it('rejects the vault root itself', () => {
      expect(isInsideVault(vault, vault)).toBe(false);
    });

    it('rejects a parent directory', () => {
      expect(isInsideVault(vault, path.dirname(vault))).toBe(false);
    });

    it('rejects a traversal that escapes the vault', () => {
      expect(isInsideVault(vault, path.join(vault, '..', 'etc', 'passwd'))).toBe(false);
    });

    it('does not confuse a sibling with a shared name prefix', () => {
      // /tmp/test-vault-backup must not be treated as inside /tmp/test-vault
      expect(isInsideVault(vault, `${vault}-backup/secret.md`)).toBe(false);
    });

    it('treats a traversal that lands back inside as inside', () => {
      expect(isInsideVault(vault, path.join(vault, 'a', '..', 'b', 'note.md'))).toBe(true);
    });
  });

  describe('resolveVaultPath', () => {
    it('resolves a normal vault-relative path', () => {
      expect(resolveVaultPath(vault, 'folder/note.md')).toBe(path.join(vault, 'folder', 'note.md'));
    });

    it('rejects a missing path', () => {
      expect(() => resolveVaultPath(vault, '')).toThrow(VaultPathError);
    });

    it('rejects an absolute path', () => {
      expect(() => resolveVaultPath(vault, '/etc/passwd')).toThrow(/Absolute paths are not allowed/);
    });

    it('rejects a null byte', () => {
      expect(() => resolveVaultPath(vault, 'note.md\0.png')).toThrow(/null byte/);
    });

    it('rejects a leading traversal', () => {
      expect(() => resolveVaultPath(vault, '../outside.canvas')).toThrow(/Path traversal is not allowed/);
    });

    it('rejects an embedded traversal', () => {
      expect(() => resolveVaultPath(vault, 'sub/../../outside.canvas')).toThrow(/Path traversal is not allowed/);
    });

    it('rejects a backslash traversal', () => {
      expect(() => resolveVaultPath(vault, '..\\outside.canvas')).toThrow(/Path traversal is not allowed/);
    });

    it('rejects deep traversal payloads', () => {
      expect(() => resolveVaultPath(vault, '../../../../../../etc/passwd')).toThrow(/Path traversal is not allowed/);
    });

    it('allows a file whose name merely starts with dots', () => {
      expect(resolveVaultPath(vault, '..notes/..draft.md')).toBe(
        path.join(vault, '..notes', '..draft.md')
      );
    });

    it('allows dot-prefixed hidden files', () => {
      expect(resolveVaultPath(vault, '.obsidian/workspace.json')).toBe(
        path.join(vault, '.obsidian', 'workspace.json')
      );
    });

    it('resolves against a relative vault path', () => {
      const relativeVault = path.relative(process.cwd(), vault);
      expect(resolveVaultPath(relativeVault, 'note.md')).toBe(path.join(vault, 'note.md'));
    });
  });

  describe('normalizeVaultRelativePath', () => {
    it('converts Windows separators and tidies the path', () => {
      expect(normalizeVaultRelativePath('folder\\sub\\note.md')).toBe('folder/sub/note.md');
      expect(normalizeVaultRelativePath('./a//b///c.md')).toBe('a/b/c.md');
      expect(normalizeVaultRelativePath('  folder/  ')).toBe('folder');
    });

    it('leaves traversal and absolute paths for resolveVaultPath to reject', () => {
      expect(normalizeVaultRelativePath('..\\outside.md')).toBe('../outside.md');
      expect(normalizeVaultRelativePath('/etc/passwd')).toBe('/etc/passwd');
      expect(() => resolveVaultPath(vault, normalizeVaultRelativePath('a\\..\\..\\b.md'))).toThrow(
        /Path traversal is not allowed/
      );
    });

    it('rejects a value that is not a string', () => {
      expect(() => normalizeVaultRelativePath(undefined as unknown as string)).toThrow(VaultPathError);
    });
  });

  describe('extension helpers', () => {
    it('adds a missing extension only', () => {
      expect(ensureExtension('note', '.md')).toBe('note.md');
      expect(ensureExtension('note.md', '.md')).toBe('note.md');
      expect(ensureExtension('NOTE.MD', '.md')).toBe('NOTE.MD');
      expect(ensureExtension('', '.md')).toBe('');
    });

    it('makes every note path a Markdown file', () => {
      expect(normalizeNotePath('Projects/Plan')).toBe('Projects/Plan.md');
      expect(normalizeNotePath('Projects\\Plan.md')).toBe('Projects/Plan.md');
      // Whatever is asked for, a note tool can only ever reach a .md file.
      expect(normalizeNotePath('.obsidian/workspace.json')).toBe('.obsidian/workspace.json.md');
      expect(normalizeNotePath('script.sh')).toBe('script.sh.md');
    });

    it('makes every canvas path a canvas file', () => {
      expect(normalizeCanvasPath('boards/map')).toBe('boards/map.canvas');
      expect(normalizeCanvasPath('boards/map.canvas')).toBe('boards/map.canvas');
      expect(normalizeCanvasPath('note.md')).toBe('note.md.canvas');
    });
  });

  describe('toVaultRelativePath', () => {
    it('returns a forward-slash path relative to the vault', () => {
      expect(toVaultRelativePath(vault, path.join(vault, 'a', 'b', 'note.md'))).toBe('a/b/note.md');
    });
  });

  describe('symbolic links', () => {
    let temp: TempVault;
    let outside: string;

    beforeEach(async () => {
      temp = await createTempVault({ 'inside/note.md': 'inside' });
      outside = path.join(temp.base, 'outside');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'secret.md'), 'secret');
    });

    afterEach(async () => {
      await temp.cleanup();
    });

    it('accepts ordinary paths, existing or not', async () => {
      await expect(resolveVaultPathStrict(temp.vault, 'inside/note.md')).resolves.toBe(
        path.join(temp.vault, 'inside', 'note.md')
      );
      await expect(resolveVaultPathStrict(temp.vault, 'new/folder/note.md')).resolves.toBe(
        path.join(temp.vault, 'new', 'folder', 'note.md')
      );
    });

    it('still applies the lexical rules first', async () => {
      await expect(resolveVaultPathStrict(temp.vault, '../outside/secret.md')).rejects.toThrow(
        /Path traversal is not allowed/
      );
    });

    it('rejects a file symlink that points outside the vault', async () => {
      await fs.symlink(path.join(outside, 'secret.md'), path.join(temp.vault, 'link.md'), 'file');

      await expect(resolveVaultPathStrict(temp.vault, 'link.md')).rejects.toThrow(
        /outside the vault through a symbolic link/
      );
    });

    it('rejects paths below a folder symlink that points outside the vault', async () => {
      await fs.symlink(outside, path.join(temp.vault, 'escape'), 'dir');

      await expect(resolveVaultPathStrict(temp.vault, 'escape/secret.md')).rejects.toThrow(VaultPathError);
      // Not existing yet does not help: writing there would still land outside.
      await expect(resolveVaultPathStrict(temp.vault, 'escape/new/note.md')).rejects.toThrow(VaultPathError);
    });

    it('rejects a broken symlink, which a write would otherwise create through', async () => {
      await fs.symlink(path.join(outside, 'not-yet.md'), path.join(temp.vault, 'dangling.md'), 'file');

      await expect(resolveVaultPathStrict(temp.vault, 'dangling.md')).rejects.toThrow(/broken symbolic link/);
    });

    it('allows a symlink that stays inside the vault', async () => {
      await fs.symlink(path.join(temp.vault, 'inside'), path.join(temp.vault, 'alias'), 'dir');

      await expect(resolveVaultPathStrict(temp.vault, 'alias/note.md')).resolves.toBe(
        path.join(temp.vault, 'alias', 'note.md')
      );
    });

    it('follows outside symlinks only when the vault allows it', async () => {
      await fs.symlink(outside, path.join(temp.vault, 'shared'), 'dir');

      await expect(
        resolveVaultPathStrict(temp.vault, 'shared/secret.md', { allowSymlinkEscape: true })
      ).resolves.toBe(path.join(temp.vault, 'shared', 'secret.md'));
    });

    it('works when the vault itself is reached through a symlink', async () => {
      const alias = path.join(temp.base, 'vault-alias');
      await fs.symlink(temp.vault, alias, 'dir');

      await expect(resolveVaultPathStrict(alias, 'inside/note.md')).resolves.toBe(
        path.join(alias, 'inside', 'note.md')
      );
      await expect(assertRealPathInsideVault(alias, path.join(alias, 'inside', 'note.md'))).resolves.toBeUndefined();
    });

    it('applies the policy carried by a vault root', async () => {
      await fs.symlink(outside, path.join(temp.vault, 'shared'), 'dir');

      expect(vaultRootPath(temp.vault)).toBe(temp.vault);
      expect(vaultRootPath({ path: temp.vault })).toBe(temp.vault);
      await expect(resolveInVault(temp.vault, 'shared/secret.md')).rejects.toThrow(VaultPathError);
      await expect(resolveInVault({ path: temp.vault }, 'shared/secret.md')).rejects.toThrow(VaultPathError);
      await expect(
        resolveInVault({ path: temp.vault, allowSymlinkEscape: true }, 'shared/secret.md')
      ).resolves.toBe(path.join(temp.vault, 'shared', 'secret.md'));
    });
  });

});
