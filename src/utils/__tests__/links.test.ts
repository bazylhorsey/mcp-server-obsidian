import { LinkResolver, assignBacklinks, isAttachmentTarget } from '../links.js';
import { parseNote } from '../markdown.js';
import type { Note } from '../../types/index.js';

const note = (path: string, title = path): Pick<Note, 'path' | 'title'> => ({ path, title });

describe('Link utils', () => {
  describe('LinkResolver', () => {
    const resolver = new LinkResolver([
      note('Index.md'),
      note('Projects/Plan.md'),
      note('Projects/Alpha/Notes.md'),
      note('Archive/Plan.md'),
      note('Archive/2023/Plan.md'),
      note('People/Ada Lovelace.md', 'Ada'),
    ]);

    it('resolves a note by file name wherever it lives', () => {
      expect(resolver.resolve('Notes')).toBe('Projects/Alpha/Notes.md');
      expect(resolver.resolve('Ada Lovelace')).toBe('People/Ada Lovelace.md');
    });

    it('accepts the .md extension and ignores letter case', () => {
      expect(resolver.resolve('Index.md')).toBe('Index.md');
      expect(resolver.resolve('index')).toBe('Index.md');
      expect(resolver.resolve('projects/alpha/NOTES')).toBe('Projects/Alpha/Notes.md');
    });

    it('resolves a full path', () => {
      expect(resolver.resolve('Archive/2023/Plan')).toBe('Archive/2023/Plan.md');
    });

    it('resolves a partial path by its trailing folders', () => {
      expect(resolver.resolve('Alpha/Notes')).toBe('Projects/Alpha/Notes.md');
      expect(resolver.resolve('2023/Plan')).toBe('Archive/2023/Plan.md');
    });

    it('prefers the note in the same folder when names collide', () => {
      expect(resolver.resolve('Plan', 'Archive/Old.md')).toBe('Archive/Plan.md');
      expect(resolver.resolve('Plan', 'Projects/Readme.md')).toBe('Projects/Plan.md');
    });

    it('otherwise prefers the note closest to the vault root', () => {
      expect(resolver.resolve('Plan', 'Index.md')).toBe('Archive/Plan.md');
    });

    it('resolves a path relative to the linking note', () => {
      expect(resolver.resolve('../Plan', 'Projects/Alpha/Notes.md')).toBe('Projects/Plan.md');
      expect(resolver.resolve('./Alpha/Notes', 'Projects/Plan.md')).toBe('Projects/Alpha/Notes.md');
    });

    it('falls back to the note title', () => {
      expect(resolver.resolve('Ada')).toBe('People/Ada Lovelace.md');
    });

    it('can resolve by path and file name only, as Obsidian does', () => {
      const strict = new LinkResolver([note('People/Ada Lovelace.md', 'Ada')], { titles: false });

      expect(strict.resolve('Ada')).toBeUndefined();
      expect(strict.resolve('Ada Lovelace')).toBe('People/Ada Lovelace.md');
    });

    it('returns undefined for a note that does not exist', () => {
      expect(resolver.resolve('Missing')).toBeUndefined();
      expect(resolver.resolve('image.png')).toBeUndefined();
    });

    it('treats an empty target as the linking note itself', () => {
      expect(resolver.resolve('', 'Index.md')).toBe('Index.md');
    });
  });

  describe('isAttachmentTarget', () => {
    it('recognises files that are not notes', () => {
      expect(isAttachmentTarget('image.png')).toBe(true);
      expect(isAttachmentTarget('files/report.PDF')).toBe(true);
    });

    it('does not mistake notes for attachments', () => {
      expect(isAttachmentTarget('Note')).toBe(false);
      expect(isAttachmentTarget('Note.md')).toBe(false);
      expect(isAttachmentTarget('v1.2 release notes')).toBe(false);
      expect(isAttachmentTarget('.hidden')).toBe(false);
    });
  });

  describe('assignBacklinks', () => {
    it('collects the links pointing at each note', () => {
      const notes = [
        parseNote('Home.md', 'See [[Plan]] and [[Projects/Plan|the plan]] and [[Missing]].'),
        parseNote('Projects/Plan.md', 'Back to [[Home]]. Also [[Plan]] (itself).'),
        parseNote('Lonely.md', 'No links here.'),
      ];

      assignBacklinks(notes);
      const byPath = Object.fromEntries(notes.map(n => [n.path, n]));

      expect(byPath['Projects/Plan.md'].backlinks?.map(link => link.source)).toEqual(['Home.md', 'Home.md']);
      expect(byPath['Home.md'].backlinks?.map(link => link.source)).toEqual(['Projects/Plan.md']);
      expect(byPath['Lonely.md'].backlinks).toEqual([]);
    });

    it('replaces stale backlinks', () => {
      const notes = [parseNote('A.md', 'plain'), parseNote('B.md', 'plain')];
      notes[1].backlinks = [{ source: 'A.md', target: 'B', type: 'internal' }];

      assignBacklinks(notes);

      expect(notes[1].backlinks).toEqual([]);
    });
  });
});
