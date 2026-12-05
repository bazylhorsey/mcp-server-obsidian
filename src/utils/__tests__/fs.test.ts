import { promises as fs } from 'fs';
import path from 'path';
import { describeError, pathExists, walkVault, withFileLock } from '../fs.js';
import { createTempVault } from '../../__tests__/helpers.js';
import type { TempVault } from '../../__tests__/helpers.js';

describe('Filesystem utils', () => {
  let temp: TempVault;

  beforeEach(async () => {
    temp = await createTempVault();
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  describe('walkVault', () => {
    it('lists matching files with forward-slash paths, sorted', async () => {
      await temp.write('b.md', 'b');
      await temp.write('a/z.md', 'z');
      await temp.write('a/b/c.md', 'c');
      await temp.write('a/picture.png', 'png');

      const files = await walkVault(temp.vault, { extensions: ['.md'] });

      expect(files.map(file => file.relativePath)).toEqual(['a/b/c.md', 'a/z.md', 'b.md']);
      expect(files[2].absolutePath).toBe(path.join(temp.vault, 'b.md'));
      expect(files[2].size).toBe(1);
      expect(files[2].mtime.getTime()).toBeGreaterThan(0);
    });

    it('matches extensions without regard to case', async () => {
      await temp.write('Upper.MD', 'x');

      const files = await walkVault(temp.vault, { extensions: ['.md'] });

      expect(files.map(file => file.relativePath)).toEqual(['Upper.MD']);
    });

    it('skips hidden folders, hidden files and node_modules', async () => {
      await temp.write('.obsidian/workspace.md', 'config');
      await temp.write('.trash/deleted.md', 'gone');
      await temp.write('.hidden.md', 'hidden');
      await temp.write('node_modules/pkg/README.md', 'dep');
      await temp.write('visible.md', 'visible');

      const files = await walkVault(temp.vault, { extensions: ['.md'] });

      expect(files.map(file => file.relativePath)).toEqual(['visible.md']);
    });

    it('can start from a subfolder', async () => {
      await temp.write('Templates/daily.md', 't');
      await temp.write('Templates/work/meeting.md', 't');
      await temp.write('Notes/n.md', 'n');

      const files = await walkVault(temp.vault, { extensions: ['.md'], subfolder: 'Templates' });

      expect(files.map(file => file.relativePath)).toEqual(['Templates/daily.md', 'Templates/work/meeting.md']);
    });

    it('returns nothing for a subfolder that does not exist', async () => {
      expect(await walkVault(temp.vault, { extensions: ['.md'], subfolder: 'Missing' })).toEqual([]);
    });

    it('does not follow a symlink that leaves the vault', async () => {
      const outside = path.join(temp.base, 'outside');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'secret.md'), 'secret');
      await fs.symlink(outside, path.join(temp.vault, 'escape'), 'dir');
      await fs.symlink(path.join(outside, 'secret.md'), path.join(temp.vault, 'linked.md'), 'file');
      await temp.write('inside.md', 'inside');

      const files = await walkVault(temp.vault, { extensions: ['.md'] });

      expect(files.map(file => file.relativePath)).toEqual(['inside.md']);
    });

    it('follows such symlinks when explicitly allowed', async () => {
      const outside = path.join(temp.base, 'outside');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'shared.md'), 'shared');
      await fs.symlink(outside, path.join(temp.vault, 'shared'), 'dir');

      const files = await walkVault(temp.vault, { extensions: ['.md'], allowSymlinkEscape: true });

      expect(files.map(file => file.relativePath)).toEqual(['shared/shared.md']);
    });

    it('follows symlinks that stay inside the vault, without looping', async () => {
      await temp.write('real/note.md', 'note');
      await fs.symlink(path.join(temp.vault, 'real'), path.join(temp.vault, 'alias'), 'dir');
      // A link back to the vault root would recurse forever if followed blindly.
      await fs.symlink(temp.vault, path.join(temp.vault, 'real', 'loop'), 'dir');

      const files = await walkVault(temp.vault, { extensions: ['.md'] });

      // The folder is listed once, under whichever name was reached first.
      expect(files).toHaveLength(1);
      expect(files[0].relativePath).toMatch(/^(real|alias)\/note\.md$/);
    });

    it('does not start from a subfolder that is a link out of the vault', async () => {
      const outside = path.join(temp.base, 'outside-templates');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'secret.md'), 'secret');
      await fs.symlink(outside, path.join(temp.vault, 'Templates'), 'dir');

      expect(await walkVault(temp.vault, { extensions: ['.md'], subfolder: 'Templates' })).toEqual([]);
      expect(await walkVault(temp.vault, { extensions: ['.md'], subfolder: 'Templates', allowSymlinkEscape: true })).toHaveLength(1);
    });

    it('ignores a broken symlink', async () => {
      await fs.symlink(path.join(temp.base, 'nowhere.md'), path.join(temp.vault, 'broken.md'), 'file');
      await temp.write('ok.md', 'ok');

      const files = await walkVault(temp.vault, { extensions: ['.md'] });

      expect(files.map(file => file.relativePath)).toEqual(['ok.md']);
    });
  });

  describe('withFileLock', () => {
    it('runs tasks for the same key one at a time, in order', async () => {
      const events: string[] = [];
      const task = (name: string, delay: number) => async () => {
        events.push(`start ${name}`);
        await new Promise(resolve => setTimeout(resolve, delay));
        events.push(`end ${name}`);
        return name;
      };

      const results = await Promise.all([
        withFileLock('file', task('a', 30)),
        withFileLock('file', task('b', 5)),
        withFileLock('file', task('c', 1)),
      ]);

      expect(results).toEqual(['a', 'b', 'c']);
      expect(events).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    });

    it('does not make different keys wait for each other', async () => {
      const events: string[] = [];

      await Promise.all([
        withFileLock('one', async () => {
          await new Promise(resolve => setTimeout(resolve, 30));
          events.push('one');
        }),
        withFileLock('two', async () => {
          events.push('two');
        }),
      ]);

      expect(events).toEqual(['two', 'one']);
    });

    it('keeps going after a task fails', async () => {
      const failing = withFileLock('file', async () => {
        throw new Error('boom');
      });
      const next = withFileLock('file', async () => 'still runs');

      await expect(failing).rejects.toThrow('boom');
      await expect(next).resolves.toBe('still runs');
    });
  });

  describe('pathExists', () => {
    it('reports files, folders and missing paths', async () => {
      await temp.write('a/file.md', 'x');

      expect(await pathExists(path.join(temp.vault, 'a', 'file.md'))).toBe(true);
      expect(await pathExists(path.join(temp.vault, 'a'))).toBe(true);
      expect(await pathExists(path.join(temp.vault, 'missing.md'))).toBe(false);
      expect(await pathExists(path.join(temp.vault, 'a', 'file.md', 'below'))).toBe(false);
    });

    it('sees a broken symlink as existing', async () => {
      const link = path.join(temp.vault, 'broken.md');
      await fs.symlink(path.join(temp.base, 'nowhere.md'), link, 'file');

      expect(await pathExists(link)).toBe(true);
    });
  });

  describe('describeError', () => {
    it('describes filesystem errors without the absolute path', async () => {
      const error = await fs.readFile(path.join(temp.vault, 'missing.md')).catch((e: unknown) => e);

      const message = describeError(error, 'missing.md');

      expect(message).toBe('File not found: missing.md');
      expect(message).not.toContain(temp.vault);
    });

    it('works without a display path', async () => {
      const error = await fs.readFile(temp.vault).catch((e: unknown) => e);

      expect(describeError(error)).toBe('Path is a folder, not a file');
    });

    it('never repeats the absolute path Node puts in its own messages', () => {
      const error = Object.assign(new Error("ENAMETOOLONG: name too long, open '/Users/someone/Vault/aaaa.md'"), {
        code: 'ENAMETOOLONG',
        syscall: 'open',
        path: '/Users/someone/Vault/aaaa.md',
      });

      expect(describeError(error, 'aaaa.md')).toBe('open failed (ENAMETOOLONG): aaaa.md');
      expect(describeError(error)).toBe('open failed (ENAMETOOLONG)');
    });

    it('passes other errors through', () => {
      expect(describeError(new Error('custom message'), 'x.md')).toBe('custom message');
      expect(describeError('just a string')).toBe('just a string');
    });
  });
});
