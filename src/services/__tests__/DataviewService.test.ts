import { DataviewService } from '../DataviewService.js';
import { parseNote } from '../../utils/markdown.js';
import type { Note } from '../../types/index.js';
import type { DataviewResult, GroupedDataviewResult } from '../../types/dataview.js';
import { withTimeZone } from '../../__tests__/helpers.js';

function note(path: string, raw: string, modified?: string): Note {
  return parseNote(path, raw, modified ? { mtime: new Date(modified), birthtime: new Date('2024-01-01T00:00:00Z') } : undefined);
}

describe('DataviewService', () => {
  let service: DataviewService;

  beforeEach(() => {
    service = new DataviewService();
    service.updateNotes([
      note(
        'projects/alpha.md',
        '---\nstatus: active\nrating: 5\ndue: 2024-03-01\ntags: [project, urgent]\nowner:\n  name: Ada\n---\n# Alpha\n\nPriority:: High\n',
        '2024-02-10T10:00:00Z'
      ),
      note(
        'projects/beta.md',
        '---\nstatus: done\nrating: 3\ndue: 2024-01-15\ntags: [project]\n---\n# Beta\n\nPriority:: Low\n',
        '2024-01-20T10:00:00Z'
      ),
      note(
        'projects/sub/gamma.md',
        '---\nstatus: active\nrating: 10\ntags: [project/internal]\n---\n# Gamma\n',
        '2024-03-05T10:00:00Z'
      ),
      note('projectile/delta.md', '# Delta\n\nstatus:: active\n', '2023-12-01T10:00:00Z'),
      note('journal.md', '---\nstatus: active\npublished: true\n---\nNo heading here.\n'),
    ]);
  });

  const run = async (query: Parameters<DataviewService['executeQuery']>[0]) => {
    const result = await service.executeQuery(query);
    return result;
  };
  const paths = async (query: Parameters<DataviewService['executeQuery']>[0]) =>
    ((await run(query)).results as DataviewResult[]).map(row => row.path);

  describe('rows', () => {
    it('returns one flat row per note', async () => {
      const result = await run({ from: 'projects/alpha.md' });
      const row = (result.results as DataviewResult[])[0];

      expect(result.totalCount).toBe(1);
      expect(result.grouped).toBe(false);
      expect(row).toMatchObject({
        path: 'projects/alpha.md',
        title: 'Alpha',
        status: 'active',
        rating: 5,
        due: '2024-03-01',
        Priority: 'High',
        tags: ['project', 'urgent'],
      });
      // Every field once, not once at the top and again under `metadata`.
      expect(row).not.toHaveProperty('metadata');
    });

    it('does not let frontmatter redefine file properties', () => {
      service.updateNotes([note('real/path.md', '---\npath: 42\ntitle: Custom\ntags: a b\ncreated: never\n---\nBody')]);

      const metadata = service.getMetadata('real/path.md');

      expect(metadata?.path).toBe('real/path.md');
      expect(metadata?.tags).toEqual(['a', 'b']);
      expect(metadata?.created).toBeUndefined();
      // The title is the note's title, which frontmatter legitimately sets.
      expect(metadata?.title).toBe('Custom');
    });
  });

  describe('from', () => {
    it('filters by folder on whole path segments', async () => {
      expect(await paths({ from: 'projects' })).toEqual(['projects/alpha.md', 'projects/beta.md', 'projects/sub/gamma.md']);
      expect(await paths({ from: 'projects/' })).toHaveLength(3);
      expect(await paths({ from: '"projects/sub"' })).toEqual(['projects/sub/gamma.md']);
      expect(await paths({ from: 'proj' })).toEqual([]);
    });

    it('filters by tag, including nested tags', async () => {
      expect(await paths({ from: '#project' })).toEqual(['projects/alpha.md', 'projects/beta.md', 'projects/sub/gamma.md']);
      expect(await paths({ from: '#project/internal' })).toEqual(['projects/sub/gamma.md']);
      expect(await paths({ from: '#URGENT' })).toEqual(['projects/alpha.md']);
    });

    it('accepts several sources and a single note', async () => {
      expect(await paths({ from: ['#urgent', 'projectile'] })).toEqual(['projects/alpha.md', 'projectile/delta.md']);
      expect(await paths({ from: 'journal' })).toEqual(['journal.md']);
    });
  });

  describe('where', () => {
    it('compares text exactly', async () => {
      expect(await paths({ where: [{ field: 'status', operator: 'eq', value: 'done' }] })).toEqual(['projects/beta.md']);
      expect(await paths({ where: [{ field: 'status', operator: 'eq', value: 'Done' }] })).toEqual([]);
      expect(await paths({ from: 'projects', where: [{ field: 'status', operator: 'neq', value: 'done' }] })).toEqual([
        'projects/alpha.md',
        'projects/sub/gamma.md',
      ]);
    });

    it('compares numbers as numbers even when the query sends text', async () => {
      // As strings, "10" < "5"; as numbers it is not.
      expect(await paths({ where: [{ field: 'rating', operator: 'gt', value: '4' }] })).toEqual([
        'projects/alpha.md',
        'projects/sub/gamma.md',
      ]);
      expect(await paths({ where: [{ field: 'rating', operator: 'eq', value: '5' }] })).toEqual(['projects/alpha.md']);
      expect(await paths({ where: [{ field: 'rating', operator: 'lte', value: 3 }] })).toEqual(['projects/beta.md']);
    });

    it('compares dates written in frontmatter', async () => {
      expect(await paths({ where: [{ field: 'due', operator: 'gte', value: '2024-02-01' }] })).toEqual(['projects/alpha.md']);
      expect(await paths({ where: [{ field: 'due', operator: 'lt', value: '2024-02-01' }] })).toEqual(['projects/beta.md']);
    });

    it('compares file dates with a date in the query', async () => {
      expect(await paths({ where: [{ field: 'modified', operator: 'gte', value: '2024-02-01' }] })).toEqual([
        'projects/alpha.md',
        'projects/sub/gamma.md',
      ]);
      expect(await paths({ where: [{ field: 'modified', operator: 'lt', value: '2024-01-01' }] })).toEqual(['projectile/delta.md']);
    });

    // A date in a query is a calendar day where the server runs. Read as UTC
    // it would be off by the UTC offset: in Chicago "2024-02-01" would start
    // at 18:00 on 31 January.
    it.each(['America/Chicago', 'UTC', 'Asia/Tokyo', 'Pacific/Auckland'])(
      'reads a date in a query as a calendar day in %s',
      async timeZone => {
        await withTimeZone(timeZone, async () => {
          const at = (path: string, modified: Date) => parseNote(path, '# Note\n', { mtime: modified, birthtime: modified });
          // Wall-clock times, so the same moments of the day in every zone.
          service.updateNotes([
            at('a-late.md', new Date(2024, 0, 31, 23, 30)),
            at('b-early.md', new Date(2024, 1, 1, 0, 30)),
            at('c-noon.md', new Date(2024, 1, 1, 12, 0)),
            at('d-night.md', new Date(2024, 1, 1, 23, 59, 59)),
            at('e-next.md', new Date(2024, 1, 2, 0, 0)),
          ]);
          const matching = (operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte') =>
            paths({ where: [{ field: 'modified', operator, value: '2024-02-01' }] });

          expect(await matching('gte')).toEqual(['b-early.md', 'c-noon.md', 'd-night.md', 'e-next.md']);
          expect(await matching('lt')).toEqual(['a-late.md']);
          // Against a time of day, the date stands for the whole day.
          expect(await matching('eq')).toEqual(['b-early.md', 'c-noon.md', 'd-night.md']);
          expect(await matching('neq')).toEqual(['a-late.md', 'e-next.md']);
          expect(await matching('lte')).toEqual(['a-late.md', 'b-early.md', 'c-noon.md', 'd-night.md']);
          expect(await matching('gt')).toEqual(['e-next.md']);
        });
      }
    );

    it('compares a date with a time written in frontmatter', async () => {
      service.updateNotes([
        note('morning.md', '---\nstart: 2024-06-01T09:00\n---\n'),
        note('evening.md', '---\nstart: 2024-06-01 21:30\n---\n'),
        note('day.md', '---\nstart: 2024-06-01\n---\n'),
        note('tomorrow.md', '---\nstart: 2024-06-02T00:00:00\n---\n'),
        note('never.md', '---\nstart: 2024-02-30\n---\n'),
      ]);
      const matching = (operator: 'eq' | 'gt' | 'lt', value: string) =>
        paths({ where: [{ field: 'start', operator, value }], sort: [{ field: 'path', direction: 'asc' }] });

      expect(await matching('eq', '2024-06-01')).toEqual(['day.md', 'evening.md', 'morning.md']);
      expect(await matching('gt', '2024-06-01')).toEqual(['tomorrow.md']);
      // Two times of day are compared to the minute. A day without a time is
      // neither before nor after a time on that day.
      expect(await matching('lt', '2024-06-01T12:00')).toEqual(['morning.md']);
      expect(await matching('gt', '2024-06-01T12:00')).toEqual(['evening.md', 'tomorrow.md']);
      expect(await matching('eq', '2024-06-01T09:00:00')).toEqual(['day.md', 'morning.md']);
      // 30 February is not a date, so it is neither before nor after one.
      expect(await matching('lt', '2025-01-01')).not.toContain('never.md');
    });

    it('compares booleans', async () => {
      expect(await paths({ where: [{ field: 'published', operator: 'eq', value: 'true' }] })).toEqual(['journal.md']);
      expect(await paths({ where: [{ field: 'published', operator: 'eq', value: true }] })).toEqual(['journal.md']);
    });

    it('supports contains, startsWith, endsWith and exists', async () => {
      expect(await paths({ where: [{ field: 'tags', operator: 'contains', value: 'urgent' }] })).toEqual(['projects/alpha.md']);
      expect(await paths({ where: [{ field: 'title', operator: 'contains', value: 'et' }] })).toEqual(['projects/beta.md']);
      expect(await paths({ where: [{ field: 'path', operator: 'startsWith', value: 'projectile' }] })).toEqual(['projectile/delta.md']);
      expect(await paths({ where: [{ field: 'path', operator: 'endsWith', value: 'gamma.md' }] })).toEqual(['projects/sub/gamma.md']);
      expect(await paths({ where: [{ field: 'due', operator: 'exists' }] })).toEqual(['projects/alpha.md', 'projects/beta.md']);
    });

    it('reads nested fields and inline fields', async () => {
      expect(await paths({ where: [{ field: 'owner.name', operator: 'eq', value: 'Ada' }] })).toEqual(['projects/alpha.md']);
      expect(await paths({ where: [{ field: 'Priority', operator: 'eq', value: 'Low' }] })).toEqual(['projects/beta.md']);
      // delta.md has no frontmatter; its status comes from `status:: active`.
      expect(await paths({ where: [{ field: 'status', operator: 'eq', value: 'active' }] })).toContain('projectile/delta.md');
    });

    it('still accepts the old metadata.<field> spelling', async () => {
      expect(await paths({ where: [{ field: 'metadata.status', operator: 'eq', value: 'done' }] })).toEqual(['projects/beta.md']);
    });

    it('requires every condition to hold', async () => {
      const result = await paths({
        where: [
          { field: 'status', operator: 'eq', value: 'active' },
          { field: 'rating', operator: 'gte', value: 6 },
        ],
      });

      expect(result).toEqual(['projects/sub/gamma.md']);
    });

    it('never matches values that cannot be compared', async () => {
      expect(await paths({ where: [{ field: 'status', operator: 'gt', value: 5 }] })).toEqual([]);
      expect(await paths({ where: [{ field: 'missing', operator: 'lt', value: 5 }] })).toEqual([]);
      expect(await paths({ where: [{ field: 'status', operator: 'bogus' as never, value: 1 }] })).toEqual([]);
    });
  });

  describe('sort, limit and select', () => {
    it('sorts by number in both directions', async () => {
      expect(await paths({ from: 'projects', sort: [{ field: 'rating', direction: 'asc' }] })).toEqual([
        'projects/beta.md',
        'projects/alpha.md',
        'projects/sub/gamma.md',
      ]);
      expect(await paths({ from: 'projects', sort: [{ field: 'rating', direction: 'desc' }] })).toEqual([
        'projects/sub/gamma.md',
        'projects/alpha.md',
        'projects/beta.md',
      ]);
    });

    it('puts notes without the field last in either direction', async () => {
      const ascending = await paths({ sort: [{ field: 'due', direction: 'asc' }] });
      const descending = await paths({ sort: [{ field: 'due', direction: 'desc' }] });

      expect(ascending.slice(0, 2)).toEqual(['projects/beta.md', 'projects/alpha.md']);
      expect(descending.slice(0, 2)).toEqual(['projects/alpha.md', 'projects/beta.md']);
      expect(ascending.slice(2)).toEqual(descending.slice(2));
    });

    it('sorts by several fields', async () => {
      const result = await paths({
        from: 'projects',
        sort: [
          { field: 'status', direction: 'asc' },
          { field: 'rating', direction: 'desc' },
        ],
      });

      expect(result).toEqual(['projects/sub/gamma.md', 'projects/alpha.md', 'projects/beta.md']);
    });

    it('sorts a day before the times on that day', async () => {
      service.updateNotes([
        note('time.md', '---\nstart: 2024-06-01T09:00\n---\n'),
        note('later.md', '---\nstart: 2024-06-02\n---\n'),
        note('day.md', '---\nstart: 2024-06-01\n---\n'),
        note('before.md', '---\nstart: 2024-05-31T23:59\n---\n'),
      ]);

      expect(await paths({ sort: [{ field: 'start', direction: 'asc' }] })).toEqual([
        'before.md',
        'day.md',
        'time.md',
        'later.md',
      ]);
    });

    it('sorts by file date', async () => {
      expect((await paths({ sort: [{ field: 'modified', direction: 'desc' }] }))[0]).toBe('projects/sub/gamma.md');
    });

    it('does not reorder the notes it was given', async () => {
      const before = await paths({});

      await run({ sort: [{ field: 'rating', direction: 'desc' }] });

      expect(await paths({})).toEqual(before);
    });

    it('limits rows but reports the full count', async () => {
      const result = await run({ from: 'projects', sort: [{ field: 'rating', direction: 'desc' }], limit: 2 });

      expect(result.results).toHaveLength(2);
      expect(result.totalCount).toBe(3);
    });

    it('selects fields, always keeping path and title', async () => {
      const result = await run({ from: 'projects/alpha.md', select: ['status', 'owner.name', 'missing'] });

      expect(result.results).toEqual([
        { path: 'projects/alpha.md', title: 'Alpha', status: 'active', owner: { name: 'Ada' } },
      ]);
    });
  });

  describe('groupBy', () => {
    it('groups rows by a field', async () => {
      const result = await run({ from: 'projects', groupBy: 'status' });
      const groups = result.results as GroupedDataviewResult[];

      expect(result.grouped).toBe(true);
      expect(result.totalCount).toBe(3);
      expect(groups.map(group => [group.group, group.items.map(item => item.path)])).toEqual([
        ['active', ['projects/alpha.md', 'projects/sub/gamma.md']],
        ['done', ['projects/beta.md']],
      ]);
    });

    it('groups correctly when the grouping field is not selected', async () => {
      // Selecting first used to drop `status`, leaving one "(none)" group.
      const result = await run({ from: 'projects', groupBy: 'status', select: ['rating'] });
      const groups = result.results as GroupedDataviewResult[];

      expect(groups.map(group => group.group)).toEqual(['active', 'done']);
      expect(groups[0].items[0]).toEqual({ path: 'projects/alpha.md', title: 'Alpha', rating: 5 });
    });

    it('puts notes without the field in a group of their own and limits groups', async () => {
      const all = (await run({ groupBy: 'due' })).results as GroupedDataviewResult[];
      const limited = (await run({ groupBy: 'due', limit: 1 })).results as GroupedDataviewResult[];

      expect(all.map(group => group.group)).toContain('(none)');
      expect(limited).toHaveLength(1);
    });
  });

  describe('extractInlineFields', () => {
    it('reads fields on their own line, in lists and in bold', () => {
      const fields = service.extractInlineFields(
        ['Status:: In Progress', '- due:: 2024-05-01', '- [ ] **Owner**:: Ada', 'Reading Time:: 5'].join('\n')
      );

      expect(fields).toEqual([
        { key: 'Status', value: 'In Progress', line: 1 },
        { key: 'due', value: '2024-05-01', line: 2 },
        { key: 'Owner', value: 'Ada', line: 3 },
        { key: 'Reading Time', value: '5', line: 4 },
      ]);
    });

    it('reads bracketed fields inside a sentence', () => {
      const fields = service.extractInlineFields('Rated [rating:: 9] by (reviewer:: Sam) today.');

      expect(fields).toEqual([
        { key: 'rating', value: '9', line: 1 },
        { key: 'reviewer', value: 'Sam', line: 1 },
      ]);
    });

    it('ignores fields inside code and empty values', () => {
      const fields = service.extractInlineFields('```\nkey:: value\n```\n`inline:: nope`\nempty::\nreal:: yes');

      expect(fields).toEqual([{ key: 'real', value: 'yes', line: 6 }]);
    });

    it('converts numbers and booleans but keeps dates as written', () => {
      service.updateNotes([note('f.md', 'count:: 12\nratio:: -0.5\ndone:: TRUE\nwhen:: 2024-05-01\nlist:: [1, 2]\nbad:: [oops\n')]);

      expect(service.getMetadata('f.md')).toMatchObject({
        count: 12,
        ratio: -0.5,
        done: true,
        when: '2024-05-01',
        list: [1, 2],
        bad: '[oops',
      });
    });

    it('lets frontmatter win over an inline field of the same name', () => {
      service.updateNotes([note('f.md', '---\nstatus: from-frontmatter\n---\nstatus:: from-body\n')]);

      expect(service.getMetadata('f.md')?.status).toBe('from-frontmatter');
    });
  });

  describe('getMetadata, getUniqueValues and groupNotesByField', () => {
    it('returns null for an unknown note and ignores letter case', () => {
      expect(service.getMetadata('nope.md')).toBeNull();
      expect(service.getMetadata('PROJECTS/ALPHA.md')?.title).toBe('Alpha');
    });

    it('lists aliases from either frontmatter key', () => {
      service.updateNotes([note('a.md', '---\naliases: [One, Two]\n---\n'), note('b.md', '---\nalias: Solo\n---\n')]);

      expect(service.getMetadata('a.md')?.aliases).toEqual(['One', 'Two']);
      expect(service.getMetadata('b.md')?.aliases).toEqual(['Solo']);
    });

    it('lists the distinct values of a field, sorted', () => {
      expect(service.getUniqueValues('status')).toEqual(['active', 'done']);
      expect(service.getUniqueValues('rating')).toEqual([3, 5, 10]);
      expect(service.getUniqueValues('tags')).toEqual(['project', 'project/internal', 'urgent']);
      expect(service.getUniqueValues('missing')).toEqual([]);
    });

    it('treats equal dates as one value', () => {
      const values = service.getUniqueValues('created');

      expect(values).toHaveLength(1);
    });

    it('groups notes by a field', () => {
      const groups = service.groupNotesByField('status');

      expect(groups.get('active')?.map(n => n.path)).toEqual([
        'projects/alpha.md',
        'projects/sub/gamma.md',
        'projectile/delta.md',
        'journal.md',
      ]);
      expect(groups.get('done')).toHaveLength(1);
    });
  });

  describe('hostile field names', () => {
    it('cannot reach or change Object.prototype through a field path', async () => {
      service.updateNotes([note('evil.md', '---\ninner:\n  x: 1\n---\n')]);

      const result = await run({
        select: ['__proto__.polluted', 'constructor.prototype.polluted', 'inner.__proto__.polluted', 'toString'],
        where: [{ field: '__proto__', operator: 'exists' }],
      });
      const viaConstructor = await paths({ where: [{ field: 'constructor', operator: 'exists' }] });

      expect(result.results).toEqual([]);
      expect(viaConstructor).toEqual([]);
      expect(({} as any).polluted).toBeUndefined();
    });

    it('ignores frontmatter keys that would replace an object prototype', () => {
      service.updateNotes([note('evil.md', '---\n__proto__:\n  admin: true\nconstructor: x\nok: 1\n---\n')]);

      const metadata = service.getMetadata('evil.md') as Record<string, unknown>;

      expect(metadata.ok).toBe(1);
      expect(metadata.admin).toBeUndefined();
      expect(Object.keys(metadata)).not.toContain('__proto__');
      expect(Object.hasOwn(metadata, 'constructor')).toBe(false);
    });
  });
});
