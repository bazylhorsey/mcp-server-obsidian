import { promises as fs } from 'fs';
import path from 'path';
import { LocalConnector } from '../LocalConnector.js';
import { createTempVault, tick } from '../../__tests__/helpers.js';
import type { TempVault } from '../../__tests__/helpers.js';
import type { VaultConfig } from '../../types/index.js';

describe('LocalConnector', () => {
  let temp: TempVault;
  let connector: LocalConnector;
  let outsideFile: string;

  const open = async (overrides: Partial<VaultConfig> = {}): Promise<LocalConnector> => {
    const created = new LocalConnector({
      name: 'test',
      type: 'local',
      path: temp.vault,
      // Check the folder on every call so tests see outside changes at once.
      rescanIntervalMs: 0,
      ...overrides,
    });
    const result = await created.initialize();
    expect(result).toEqual({ success: true });
    return created;
  };

  beforeEach(async () => {
    temp = await createTempVault({
      'Home.md': '# Home\n\nSee [[Plan]] and [[Projects/Alpha/Notes|notes]]. #index\n',
      'Projects/Plan.md': '---\ntitle: The Plan\nstatus: active\ntags: [project, planning]\n---\n\nBack to [[Home]].\n',
      'Projects/Alpha/Notes.md': '# Alpha Notes\n\nSome #project/alpha thoughts about [[Plan]].\n',
      'Projectile/Other.md': 'Unrelated.\n',
      '.obsidian/app.json': '{}',
      '.trash/Deleted.md': 'gone',
    });
    outsideFile = path.join(temp.base, 'secret.txt');
    await fs.writeFile(outsideFile, 'TOP SECRET');
    connector = await open();
  });

  afterEach(async () => {
    await connector.close();
    await temp.cleanup();
  });

  describe('initialize', () => {
    it('fails for a folder that does not exist', async () => {
      const missing = new LocalConnector({ name: 'x', type: 'local', path: path.join(temp.base, 'nope') });

      const result = await missing.initialize();

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Failed to initialize local vault: folder not found: .*nope/);
    });

    it('fails for a path that is a file', async () => {
      const file = new LocalConnector({ name: 'x', type: 'local', path: outsideFile });

      const result = await file.initialize();

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/is not a directory/);
    });

    it('requires a path', () => {
      expect(() => new LocalConnector({ name: 'x', type: 'local' })).toThrow('Local vault path is required');
    });
  });

  describe('reading', () => {
    it('lists every note with forward-slash paths and skips hidden folders', async () => {
      const result = await connector.getAllNotes();

      expect(result.data?.map(note => note.path).sort()).toEqual([
        'Home.md',
        'Projectile/Other.md',
        'Projects/Alpha/Notes.md',
        'Projects/Plan.md',
      ]);
    });

    it('gets a note with parsed frontmatter, tags and links', async () => {
      const result = await connector.getNote('Projects/Plan.md');

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({
        path: 'Projects/Plan.md',
        title: 'The Plan',
        frontmatter: { title: 'The Plan', status: 'active', tags: ['project', 'planning'] },
        tags: ['project', 'planning'],
      });
      expect(result.data?.content).toBe('\nBack to [[Home]].\n');
      expect(result.data?.links?.map(link => link.target)).toEqual(['Home']);
    });

    it('accepts a path without .md, with backslashes, or in another letter case', async () => {
      for (const variant of ['Projects/Plan', 'Projects\\Plan.md', 'projects/plan.MD', './Projects//Plan.md']) {
        const result = await connector.getNote(variant);

        expect(result.success).toBe(true);
        expect(result.data?.path).toBe('Projects/Plan.md');
      }
    });

    it('finds backlinks from links written by file name only', async () => {
      const result = await connector.getNote('Projects/Plan.md');

      // [[Plan]] in Home.md and in Projects/Alpha/Notes.md both mean this note.
      expect(result.data?.backlinks?.map(link => link.source).sort()).toEqual(['Home.md', 'Projects/Alpha/Notes.md']);
    });

    it('reports a missing note without revealing where the vault is', async () => {
      const result = await connector.getNote('Nope.md');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Failed to get note: Note not found: Nope.md');
      expect(result.error).not.toContain(temp.vault);
    });
  });

  describe('vault boundary (issues #3, #5)', () => {
    const traversals = ['../secret.txt', '../../secret.txt', 'Projects/../../secret.txt', '..\\secret.txt'];

    it.each(traversals)('refuses to read %s', async badPath => {
      const result = await connector.getNote(badPath);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Path traversal is not allowed/);
    });

    it.each(traversals)('refuses to create %s', async badPath => {
      const result = await connector.createNote(badPath, 'pwned');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Path traversal is not allowed/);
      expect(await fs.readdir(temp.base)).toEqual(expect.arrayContaining(['secret.txt', 'vault']));
      expect(await fs.readdir(temp.base)).toHaveLength(2);
    });

    it('refuses to update or delete outside the vault and leaves the file alone', async () => {
      const update = await connector.updateNote('../secret.txt', 'overwritten');
      const remove = await connector.deleteNote('../secret.txt');

      expect(update.success).toBe(false);
      expect(remove.success).toBe(false);
      expect(await fs.readFile(outsideFile, 'utf-8')).toBe('TOP SECRET');
    });

    it('refuses absolute paths', async () => {
      const read = await connector.getNote(outsideFile);
      const write = await connector.createNote(path.join(temp.base, 'abs.md'), 'x');

      expect(read.error).toMatch(/Absolute paths are not allowed/);
      expect(write.error).toMatch(/Absolute paths are not allowed/);
    });

    it('only ever touches Markdown files', async () => {
      await temp.write('data.json', '{"secret": true}');

      const read = await connector.getNote('data.json');
      const remove = await connector.deleteNote('data.json');
      const config = await connector.getNote('.obsidian/app.json');

      expect(read.success).toBe(false);
      expect(remove.success).toBe(false);
      expect(config.success).toBe(false);
      expect(await temp.read('data.json')).toBe('{"secret": true}');
    });

    it('refuses to follow a symlink out of the vault', async () => {
      const outsideDir = path.join(temp.base, 'outside');
      await fs.mkdir(outsideDir);
      await fs.writeFile(path.join(outsideDir, 'private.md'), 'private');
      await fs.symlink(outsideDir, path.join(temp.vault, 'link'), 'dir');
      await fs.symlink(path.join(outsideDir, 'private.md'), path.join(temp.vault, 'alias.md'), 'file');

      const viaFolder = await connector.getNote('link/private.md');
      const viaFile = await connector.getNote('alias.md');
      const write = await connector.createNote('link/new.md', 'x');
      const all = await connector.getAllNotes();

      expect(viaFolder.error).toMatch(/outside the vault through a symbolic link/);
      expect(viaFile.error).toMatch(/outside the vault through a symbolic link/);
      expect(write.success).toBe(false);
      expect(await fs.readdir(outsideDir)).toEqual(['private.md']);
      expect(all.data?.some(note => note.content === 'private')).toBe(false);
    });

    it('follows such symlinks when the vault opts in', async () => {
      const outsideDir = path.join(temp.base, 'shared');
      await fs.mkdir(outsideDir);
      await fs.writeFile(path.join(outsideDir, 'common.md'), 'common');
      await fs.symlink(outsideDir, path.join(temp.vault, 'Shared'), 'dir');
      const permissive = await open({ allowSymlinksOutsideVault: true });

      const note = await permissive.getNote('Shared/common.md');
      const all = await permissive.getAllNotes();

      expect(note.data?.content).toBe('common');
      expect(all.data?.map(n => n.path)).toContain('Shared/common.md');
      await permissive.close();
    });
  });

  describe('createNote', () => {
    it('creates a note, its folders and returns it parsed', async () => {
      const result = await connector.createNote('New/Deep/Idea', '# Idea\n\nLinks to [[Home]].', { status: 'draft' });

      expect(result.success).toBe(true);
      expect(result.data?.path).toBe('New/Deep/Idea.md');
      expect(result.data?.frontmatter).toEqual({ status: 'draft' });
      expect(await temp.read('New/Deep/Idea.md')).toBe('---\nstatus: draft\n---\n# Idea\n\nLinks to [[Home]].');
    });

    it('refuses to replace an existing note', async () => {
      const before = await temp.read('Home.md');

      const result = await connector.createNote('Home.md', 'clobbered');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Note already exists: Home\.md/);
      expect(await temp.read('Home.md')).toBe(before);
    });

    it('treats a path that differs only by case as the same note', async () => {
      const result = await connector.createNote('home.md', 'clobbered');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/already exists/);
    });

    it('replaces an existing note when asked to', async () => {
      const result = await connector.createNote('Home.md', 'fresh start', undefined, { overwrite: true });

      expect(result.success).toBe(true);
      expect(await temp.read('Home.md')).toBe('fresh start');
    });

    it('merges separate frontmatter over a block in the content', async () => {
      const result = await connector.createNote('Merged.md', '---\na: 1\nb: 2\n---\nBody', { b: 3, c: 4 });

      expect(result.data?.frontmatter).toEqual({ a: 1, b: 3, c: 4 });
      expect(result.data?.content).toBe('Body');
    });

    it('makes the new note visible to searches and backlinks immediately', async () => {
      await connector.createNote('Fresh.md', 'Points at [[Home]].');

      const all = await connector.getAllNotes();
      const home = await connector.getNote('Home.md');

      expect(all.data?.map(note => note.path)).toContain('Fresh.md');
      expect(home.data?.backlinks?.map(link => link.source)).toContain('Fresh.md');
    });
  });

  describe('updateNote', () => {
    it('keeps the existing frontmatter when none is given', async () => {
      const result = await connector.updateNote('Projects/Plan.md', 'New body.');

      expect(result.success).toBe(true);
      expect(await temp.read('Projects/Plan.md')).toBe(
        '---\ntitle: The Plan\nstatus: active\ntags: [project, planning]\n---\nNew body.'
      );
      expect(result.data?.frontmatter?.status).toBe('active');
    });

    it('replaces the frontmatter when one is given', async () => {
      const result = await connector.updateNote('Projects/Plan.md', 'New body.', { status: 'done' });

      expect(result.data?.frontmatter).toEqual({ status: 'done' });
      expect(await temp.read('Projects/Plan.md')).toBe('---\nstatus: done\n---\nNew body.');
    });

    it('removes the frontmatter when an empty one is given', async () => {
      await connector.updateNote('Projects/Plan.md', 'Bare.', {});

      expect(await temp.read('Projects/Plan.md')).toBe('Bare.');
    });

    it('takes content that already contains frontmatter as the whole note', async () => {
      await connector.updateNote('Projects/Plan.md', '---\nfresh: true\n---\nBody');

      expect(await temp.read('Projects/Plan.md')).toBe('---\nfresh: true\n---\nBody');
    });

    it('does not create a note that does not exist', async () => {
      const result = await connector.updateNote('Ghost.md', 'boo');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Note not found: Ghost\.md/);
      expect(await temp.exists('Ghost.md')).toBe(false);
    });

    it('applies simultaneous updates one after the other', async () => {
      const bodies = Array.from({ length: 8 }, (_, index) => `body ${index}`);

      const results = await Promise.all(bodies.map(body => connector.updateNote('Projects/Plan.md', body)));

      expect(results.every(result => result.success)).toBe(true);
      const final = await temp.read('Projects/Plan.md');
      // Whole writes only: the frontmatter survives and the body is one of them.
      expect(final).toMatch(/^---\ntitle: The Plan\nstatus: active\ntags: \[project, planning\]\n---\nbody \d$/);
    });
  });

  describe('deleteNote', () => {
    it('deletes a note and forgets it', async () => {
      const result = await connector.deleteNote('Projectile/Other');

      expect(result).toEqual({ success: true });
      expect(await temp.exists('Projectile/Other.md')).toBe(false);
      expect((await connector.getAllNotes()).data?.map(note => note.path)).not.toContain('Projectile/Other.md');
    });

    it('reports a note that is not there', async () => {
      const result = await connector.deleteNote('Nope.md');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Failed to delete note: File not found: Nope.md');
    });
  });

  describe('changes made outside the server', () => {
    it('sees notes that another program added, changed or removed', async () => {
      await tick();
      await temp.write('Added By Obsidian.md', '# Added\n');
      await temp.write('Home.md', '# Home, edited\n\nNow links to [[Added By Obsidian]].\n');
      await fs.rm(path.join(temp.vault, 'Projectile', 'Other.md'));

      const notes = (await connector.getAllNotes()).data ?? [];
      const byPath = Object.fromEntries(notes.map(note => [note.path, note]));

      expect(Object.keys(byPath).sort()).toEqual([
        'Added By Obsidian.md',
        'Home.md',
        'Projects/Alpha/Notes.md',
        'Projects/Plan.md',
      ]);
      expect(byPath['Home.md'].title).toBe('Home, edited');
      expect(byPath['Added By Obsidian.md'].backlinks?.map(link => link.source)).toEqual(['Home.md']);
      // Plan lost its backlink from Home when Home was rewritten.
      expect(byPath['Projects/Plan.md'].backlinks?.map(link => link.source)).toEqual(['Projects/Alpha/Notes.md']);
    });

    it('spaces out folder checks by rescanIntervalMs, and invalidate() forces one', async () => {
      const relaxed = await open({ rescanIntervalMs: 60_000 });
      await temp.write('Later.md', 'later');

      const before = (await relaxed.getAllNotes()).data?.map(note => note.path);
      relaxed.invalidate();
      const after = (await relaxed.getAllNotes()).data?.map(note => note.path);

      expect(before).not.toContain('Later.md');
      expect(after).toContain('Later.md');
      await relaxed.close();
    });

    it('always reads a single note fresh from disk', async () => {
      const relaxed = await open({ rescanIntervalMs: 60_000 });
      await tick();
      await temp.write('Home.md', '# Changed outside\n');

      const result = await relaxed.getNote('Home.md');

      expect(result.data?.title).toBe('Changed outside');
      await relaxed.close();
    });

    it('keeps a note with broken frontmatter visible', async () => {
      await temp.write('Broken.md', '---\na: [1, 2\n---\nStill here.\n');

      const result = await connector.getNote('Broken.md');

      expect(result.success).toBe(true);
      expect(result.data?.content).toBe('Still here.\n');
      expect(result.data?.frontmatterError).toEqual(expect.any(String));
    });
  });

  describe('searchNotes', () => {
    const paths = async (options: Parameters<LocalConnector['searchNotes']>[0]) =>
      (await connector.searchNotes(options)).data?.map(note => note.path).sort();

    it('searches titles, paths and content, ignoring case', async () => {
      expect(await paths({ query: 'ALPHA', includeContent: true })).toEqual(['Home.md', 'Projects/Alpha/Notes.md']);
      expect(await paths({ query: 'the plan' })).toEqual(['Projects/Plan.md']);
      expect(await paths({ query: 'unrelated', includeContent: true })).toEqual(['Projectile/Other.md']);
      expect(await paths({ query: 'unrelated' })).toEqual([]);
    });

    it('filters by folder on whole path segments', async () => {
      // "Projects" must not match the "Projectile" folder.
      expect(await paths({ query: '', folder: 'Projects' })).toEqual(['Projects/Alpha/Notes.md', 'Projects/Plan.md']);
      expect(await paths({ query: '', folder: '/Projects/Alpha/' })).toEqual(['Projects/Alpha/Notes.md']);
      expect(await paths({ query: '', folder: 'Proj' })).toEqual([]);
    });

    it('filters by tag, including nested tags and a leading #', async () => {
      expect(await paths({ query: '', tags: ['project'] })).toEqual(['Projects/Alpha/Notes.md', 'Projects/Plan.md']);
      expect(await paths({ query: '', tags: ['#Project/Alpha'] })).toEqual(['Projects/Alpha/Notes.md']);
      expect(await paths({ query: '', tags: ['index', 'planning'] })).toEqual(['Home.md', 'Projects/Plan.md']);
    });

    it('applies the limit', async () => {
      const result = await connector.searchNotes({ query: '', limit: 2 });

      expect(result.data).toHaveLength(2);
    });

    it('does not fail on a note whose title is a number', async () => {
      await temp.write('Year.md', '---\ntitle: 2024\n---\nA year in review.\n');

      const result = await connector.searchNotes({ query: '2024' });

      expect(result.success).toBe(true);
      expect(result.data?.map(note => note.path)).toEqual(['Year.md']);
    });
  });

  describe('vault information', () => {
    it('reports statistics that survive JSON', async () => {
      const result = await connector.getStats();
      const roundTripped = JSON.parse(JSON.stringify(result.data));

      expect(roundTripped.noteCount).toBe(4);
      expect(roundTripped.totalLinks).toBe(4);
      // A Map would have serialised to {}.
      expect(roundTripped.tags).toEqual({ index: 1, project: 1, planning: 1, 'project/alpha': 1 });
      expect(roundTripped.totalWords).toBeGreaterThan(0);
      expect(typeof roundTripped.lastModified).toBe('string');
    });

    it('lists every folder, including ones that only hold subfolders', async () => {
      await temp.write('Deep/Only/Nested/Note.md', 'x');

      const result = await connector.listFolders();

      expect(result.data).toEqual([
        'Deep',
        'Deep/Only',
        'Deep/Only/Nested',
        'Projectile',
        'Projects',
        'Projects/Alpha',
      ]);
    });

    it('lists tags in order', async () => {
      expect((await connector.listTags()).data).toEqual(['index', 'planning', 'project', 'project/alpha']);
    });
  });

  describe('read-only vault', () => {
    it('refuses every change and still reads', async () => {
      const readOnly = await open({ readOnly: true });
      const before = await temp.read('Home.md');

      const create = await readOnly.createNote('New.md', 'x');
      const update = await readOnly.updateNote('Home.md', 'x');
      const remove = await readOnly.deleteNote('Home.md');
      const read = await readOnly.getNote('Home.md');

      for (const result of [create, update, remove]) {
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Vault "test" is read-only/);
      }
      expect(read.success).toBe(true);
      expect(await temp.read('Home.md')).toBe(before);
      expect(await temp.exists('New.md')).toBe(false);
      await readOnly.close();
    });
  });
});
