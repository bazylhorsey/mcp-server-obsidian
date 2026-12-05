import { PeriodicNotesService } from '../PeriodicNotesService.js';
import { formatDate, parseLocalDate } from '../../utils/date.js';
import { createTempVault, withTimeZone } from '../../__tests__/helpers.js';
import type { TempVault } from '../../__tests__/helpers.js';

describe('PeriodicNotesService', () => {
  let temp: TempVault;
  let service: PeriodicNotesService;

  beforeEach(async () => {
    temp = await createTempVault();
    service = new PeriodicNotesService();
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  describe('createPeriodicNote', () => {
    it('creates each kind of note in its default place', async () => {
      const date = new Date(2025, 9, 16);

      const daily = await service.createPeriodicNote(temp.vault, 'daily', date);
      const weekly = await service.createPeriodicNote(temp.vault, 'weekly', date);
      const monthly = await service.createPeriodicNote(temp.vault, 'monthly', date);
      const yearly = await service.createPeriodicNote(temp.vault, 'yearly', date);

      expect(daily).toEqual({ success: true, data: 'Daily Notes/2025-10-16.md' });
      expect(weekly).toEqual({ success: true, data: 'Weekly Notes/2025-W42.md' });
      expect(monthly).toEqual({ success: true, data: 'Monthly Notes/2025-10.md' });
      expect(yearly).toEqual({ success: true, data: 'Yearly Notes/2025.md' });
    });

    it('writes default content with the right dates', async () => {
      await service.createPeriodicNote(temp.vault, 'daily', new Date(2025, 9, 16));
      await service.createPeriodicNote(temp.vault, 'weekly', new Date(2025, 9, 1));
      await service.createPeriodicNote(temp.vault, 'monthly', new Date(2025, 0, 31));

      expect(await temp.read('Daily Notes/2025-10-16.md')).toBe(
        '---\ndate: 2025-10-16\ntype: daily\n---\n\n# 2025-10-16\n\n## Tasks\n\n- [ ] \n\n## Notes\n\n'
      );
      // A week across a month boundary used to end a month late.
      expect(await temp.read('Weekly Notes/2025-W40.md')).toContain('**Period:** 2025-09-29 to 2025-10-05');
      expect(await temp.read('Monthly Notes/2025-01.md')).toContain('## January 2025');
    });

    // A date-only argument used to be read as UTC midnight, which west of
    // Greenwich is the day before.
    it.each(['America/Chicago', 'America/Los_Angeles', 'UTC', 'Asia/Tokyo'])(
      'files a note for 2025-10-16 under that day in %s',
      async timeZone => {
        await withTimeZone(timeZone, async () => {
          const result = await service.createPeriodicNote(temp.vault, 'daily', parseLocalDate('2025-10-16'));

          expect(result.data).toBe('Daily Notes/2025-10-16.md');
        });
      }
    );

    it('names weekly notes by ISO week-year around New Year', async () => {
      const lateDecember = await service.createPeriodicNote(temp.vault, 'weekly', new Date(2025, 11, 29));
      const earlyJanuary = await service.createPeriodicNote(temp.vault, 'weekly', new Date(2027, 0, 1));
      const firstWeek2025 = await service.createPeriodicNote(temp.vault, 'weekly', new Date(2025, 0, 2));

      // 2025-12-29 used to be "2025-W01" and collide with January 2025.
      expect(lateDecember.data).toBe('Weekly Notes/2026-W01.md');
      expect(earlyJanuary.data).toBe('Weekly Notes/2026-W53.md');
      expect(firstWeek2025.data).toBe('Weekly Notes/2025-W01.md');
    });

    it('returns an existing note without touching it', async () => {
      await temp.write('Daily Notes/2025-10-16.md', 'my day');

      const result = await service.createPeriodicNote(temp.vault, 'daily', new Date(2025, 9, 16));

      expect(result).toEqual({ success: true, data: 'Daily Notes/2025-10-16.md' });
      expect(await temp.read('Daily Notes/2025-10-16.md')).toBe('my day');
    });

    it('creates one note when called several times at once', async () => {
      const date = new Date(2025, 9, 16);

      const results = await Promise.all(Array.from({ length: 5 }, () => service.createPeriodicNote(temp.vault, 'daily', date)));

      expect(results.every(result => result.success && result.data === 'Daily Notes/2025-10-16.md')).toBe(true);
      expect(await temp.read('Daily Notes/2025-10-16.md')).toContain('type: daily');
    });

    it('rejects an invalid date instead of creating NaN-NaN-NaN.md', async () => {
      const result = await service.createPeriodicNote(temp.vault, 'daily', new Date('garbage'));

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Invalid date/);
      expect(await temp.exists('Daily Notes')).toBe(false);
    });

    it('defaults to today', async () => {
      const result = await service.createPeriodicNote(temp.vault, 'daily');

      expect(result.data).toBe(`Daily Notes/${formatDate(new Date(), 'YYYY-MM-DD')}.md`);
    });
  });

  describe('settings', () => {
    it('uses configured folders, formats and templates', async () => {
      await temp.write('Templates/daily.md', '# {{date:dddd D MMMM YYYY}}\n\nWeekday: {{weekday}}, type: {{type}}, mood: {{mood|?}}\n');
      const configured = new PeriodicNotesService({
        daily: { folder: 'Journal/Daily', format: 'YYYY/MM/YYYY-MM-DD', template: 'Templates/daily.md' },
        weekly: { enabled: false },
      });

      const daily = await configured.createPeriodicNote(temp.vault, 'daily', new Date(2025, 9, 16), { mood: 'good' });
      const weekly = await configured.createPeriodicNote(temp.vault, 'weekly', new Date(2025, 9, 16));

      expect(daily).toEqual({ success: true, data: 'Journal/Daily/2025/10/2025-10-16.md' });
      expect(await temp.read('Journal/Daily/2025/10/2025-10-16.md')).toBe(
        '# Thursday 16 October 2025\n\nWeekday: Thursday, type: daily, mood: good\n'
      );
      expect(weekly).toEqual({ success: false, error: 'weekly notes are not enabled' });
    });

    it("follows Obsidian's own Daily notes settings when nothing is configured", async () => {
      await temp.write('.obsidian/daily-notes.json', JSON.stringify({ folder: 'Journal', format: 'YYYY-MM-DD dddd', template: 'Meta/Day' }));
      await temp.write('Meta/Day.md', 'Day {{date}}');

      const result = await service.createPeriodicNote(temp.vault, 'daily', new Date(2025, 9, 16));

      expect(result.data).toBe('Journal/2025-10-16 Thursday.md');
      expect(await temp.read('Journal/2025-10-16 Thursday.md')).toBe('Day 2025-10-16');
    });

    it('puts daily notes in the vault root when Obsidian has no folder set', async () => {
      await temp.write('.obsidian/daily-notes.json', JSON.stringify({ format: '' }));

      const result = await service.createPeriodicNote(temp.vault, 'daily', new Date(2025, 9, 16));

      expect(result.data).toBe('2025-10-16.md');
    });

    it('lets server settings win over Obsidian settings, and per-vault settings win over both', async () => {
      await temp.write('.obsidian/daily-notes.json', JSON.stringify({ folder: 'FromObsidian' }));
      const configured = new PeriodicNotesService({ daily: { folder: 'FromServer' } });

      const fromServer = await configured.getSettings(temp.vault);
      const fromVault = await configured.getSettings(temp.vault, { daily: { folder: 'FromVault' } });

      expect(fromServer.daily.folder).toBe('FromServer');
      expect(fromVault.daily.folder).toBe('FromVault');
      expect(fromVault.weekly.folder).toBe('Weekly Notes');
    });

    it('ignores unreadable Obsidian settings', async () => {
      await temp.write('.obsidian/daily-notes.json', '{ not json');

      expect((await service.getSettings(temp.vault)).daily.folder).toBe('Daily Notes');
    });

    it('refuses a configured folder that leaves the vault', async () => {
      const escaping = new PeriodicNotesService({ daily: { folder: '../outside' } });

      const create = await escaping.createPeriodicNote(temp.vault, 'daily', new Date(2025, 9, 16));
      const list = await escaping.listPeriodicNotes(temp.vault, 'daily');

      expect(create.error).toMatch(/Path traversal is not allowed/);
      expect(list.error).toMatch(/Path traversal is not allowed/);
    });

    it('reports a missing template', async () => {
      const configured = new PeriodicNotesService({ daily: { template: 'Templates/none.md' } });

      const result = await configured.createPeriodicNote(temp.vault, 'daily', new Date(2025, 9, 16));

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Template not found/);
    });
  });

  describe('getPeriodicNoteInfo', () => {
    it('describes a note that exists and one that does not', async () => {
      await temp.write('Daily Notes/2025-10-16.md', 'x');

      const existing = await service.getPeriodicNoteInfo(temp.vault, 'daily', new Date(2025, 9, 16));
      const missing = await service.getPeriodicNoteInfo(temp.vault, 'daily', new Date(2025, 9, 17));

      expect(existing.data).toEqual({
        type: 'daily',
        date: '2025-10-16',
        path: 'Daily Notes/2025-10-16.md',
        title: '2025-10-16',
        exists: true,
      });
      expect(missing.data?.exists).toBe(false);
    });

    it('reports the first day of the period as a plain date', async () => {
      const weekly = await service.getPeriodicNoteInfo(temp.vault, 'weekly', new Date(2025, 9, 16));
      const monthly = await service.getPeriodicNoteInfo(temp.vault, 'monthly', new Date(2025, 9, 16));

      expect(weekly.data).toMatchObject({ date: '2025-10-13', path: 'Weekly Notes/2025-W42.md' });
      expect(monthly.data).toMatchObject({ date: '2025-10-01', path: 'Monthly Notes/2025-10.md' });
    });

    it('rejects an invalid date', async () => {
      const result = await service.getPeriodicNoteInfo(temp.vault, 'daily', new Date(Number.NaN));

      expect(result.success).toBe(false);
    });
  });

  describe('listPeriodicNotes', () => {
    beforeEach(async () => {
      for (const day of ['2025-10-14', '2025-10-15', '2025-10-16', '2025-11-01']) {
        await temp.write(`Daily Notes/${day}.md`, day);
      }
      await temp.write('Daily Notes/Meeting notes.md', 'not a daily note');
      await temp.write('Weekly Notes/2025-W42.md', 'w');
      await temp.write('Weekly Notes/2026-W01.md', 'w');
    });

    it('lists notes newest first and skips files that are not periodic notes', async () => {
      const result = await service.listPeriodicNotes(temp.vault, 'daily');

      expect(result.data?.map(info => info.date)).toEqual(['2025-11-01', '2025-10-16', '2025-10-15', '2025-10-14']);
      expect(result.data?.[0]).toEqual({
        type: 'daily',
        date: '2025-11-01',
        path: 'Daily Notes/2025-11-01.md',
        title: '2025-11-01',
        exists: true,
      });
    });

    it('includes both ends of the date range', async () => {
      for (const timeZone of ['America/Chicago', 'UTC', 'Asia/Tokyo']) {
        await withTimeZone(timeZone, async () => {
          const result = await service.listPeriodicNotes(
            temp.vault,
            'daily',
            parseLocalDate('2025-10-15'),
            parseLocalDate('2025-10-16')
          );

          expect(result.data?.map(info => info.date)).toEqual(['2025-10-16', '2025-10-15']);
        });
      }
    });

    it('reads weekly notes back to the Monday of their week', async () => {
      const result = await service.listPeriodicNotes(temp.vault, 'weekly');

      expect(result.data?.map(info => [info.title, info.date])).toEqual([
        ['2026-W01', '2025-12-29'],
        ['2025-W42', '2025-10-13'],
      ]);
    });

    it('lists notes filed in dated subfolders', async () => {
      const nested = new PeriodicNotesService({ daily: { folder: 'Journal', format: 'YYYY/MM/DD' } });
      await temp.write('Journal/2025/10/16.md', 'x');
      await temp.write('Journal/2025/10/readme.md', 'x');

      const result = await nested.listPeriodicNotes(temp.vault, 'daily');

      expect(result.data).toEqual([
        { type: 'daily', date: '2025-10-16', path: 'Journal/2025/10/16.md', title: '16', exists: true },
      ]);
    });

    it('returns an empty list when the folder does not exist', async () => {
      expect(await service.listPeriodicNotes(temp.vault, 'yearly')).toEqual({ success: true, data: [] });
    });

    it('rejects invalid range dates', async () => {
      const result = await service.listPeriodicNotes(temp.vault, 'daily', new Date('nope'));

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Invalid start date/);
    });
  });

  describe('getDateRange', () => {
    it('returns the period around a date', () => {
      const { start, end } = service.getDateRange('weekly', new Date(2025, 9, 1));

      expect([formatDate(start, 'YYYY-MM-DD'), formatDate(end, 'YYYY-MM-DD')]).toEqual(['2025-09-29', '2025-10-05']);
    });
  });
});
