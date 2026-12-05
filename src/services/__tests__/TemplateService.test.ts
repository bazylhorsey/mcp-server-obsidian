import { TemplateService } from '../TemplateService.js';
import { formatDate } from '../../utils/date.js';
import { parseFrontmatter } from '../../utils/frontmatter.js';
import { createTempVault, withTimeZone } from '../../__tests__/helpers.js';
import type { TempVault } from '../../__tests__/helpers.js';

describe('TemplateService', () => {
  let temp: TempVault;
  let templates: TemplateService;

  const render = async (template: string, options?: Parameters<TemplateService['renderTemplate']>[2]) => {
    await temp.write('Templates/t.md', template);
    const result = await templates.renderTemplate(temp.vault, 'Templates/t.md', options);
    if (!result.success || !result.data) {
      throw new Error(result.error);
    }
    return result.data.content;
  };

  beforeEach(async () => {
    temp = await createTempVault();
    templates = new TemplateService();
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  describe('listTemplates', () => {
    it('lists templates with their variables and tags', async () => {
      await temp.write(
        'Templates/meeting.md',
        '---\ntags: [meeting]\ntemplateVariables:\n  - name: attendees\n    type: string\n---\n# {{title}}\n'
      );
      await temp.write('Templates/work/daily.md', '# Daily\n');
      await temp.write('Notes/not-a-template.md', '# No\n');

      const result = await templates.listTemplates(temp.vault);

      expect(result.success).toBe(true);
      expect(result.data?.map(t => [t.name, t.path, t.folder])).toEqual([
        ['meeting', 'Templates/meeting.md', 'Templates'],
        ['daily', 'Templates/work/daily.md', 'Templates/work'],
      ]);
      expect(result.data?.[0].variables).toEqual([{ name: 'attendees', type: 'string' }]);
      expect(result.data?.[0].tags).toEqual(['meeting']);
    });

    it('returns an empty list when there is no templates folder', async () => {
      expect(await templates.listTemplates(temp.vault)).toEqual({ success: true, data: [] });
    });

    it("uses the folder from Obsidian's own Templates settings", async () => {
      await temp.write('.obsidian/templates.json', JSON.stringify({ folder: 'Meta/Templates' }));
      await temp.write('Meta/Templates/custom.md', 'x');
      await temp.write('Templates/ignored.md', 'x');

      const result = await templates.listTemplates(temp.vault);

      expect(result.data?.map(t => t.path)).toEqual(['Meta/Templates/custom.md']);
    });

    it('lets explicit settings win over Obsidian settings', async () => {
      await temp.write('.obsidian/templates.json', JSON.stringify({ folder: 'Meta/Templates' }));
      await temp.write('Configured/c.md', 'x');

      const result = await templates.listTemplates(temp.vault, { folder: 'Configured' });

      expect(result.data?.map(t => t.path)).toEqual(['Configured/c.md']);
    });

    it('refuses a templates folder outside the vault', async () => {
      const result = await templates.listTemplates(temp.vault, { folder: '../elsewhere' });

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Path traversal is not allowed/);
    });
  });

  describe('getTemplate', () => {
    it('gets a template by path, with or without .md', async () => {
      await temp.write('Templates/meeting.md', '# Meeting');

      const withExtension = await templates.getTemplate(temp.vault, 'Templates/meeting.md');
      const without = await templates.getTemplate(temp.vault, 'Templates/meeting');

      expect(withExtension.data).toMatchObject({ name: 'meeting', path: 'Templates/meeting.md', content: '# Meeting' });
      expect(without.data?.path).toBe('Templates/meeting.md');
    });

    it('looks a bare name up in the templates folder', async () => {
      await temp.write('Templates/meeting.md', '# Meeting');

      const result = await templates.getTemplate(temp.vault, 'meeting');

      expect(result.data?.path).toBe('Templates/meeting.md');
    });

    it('reports a missing template', async () => {
      const result = await templates.getTemplate(temp.vault, 'Templates/nope.md');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Failed to get template: Template not found: Templates/nope.md');
    });
  });

  describe('renderTemplate', () => {
    it('fills in the built-in variables', async () => {
      const now = new Date();

      const content = await render('{{date}} {{year}}-{{month}}-{{day}} {{weekday}} W{{week}} {{title}} in {{folder}}', {
        targetPath: 'Meetings/Team Sync.md',
      });

      expect(content).toBe(
        `${formatDate(now, 'YYYY-MM-DD')} ${formatDate(now, 'YYYY-MM-DD')} ${formatDate(now, 'dddd')} W${formatDate(now, 'WW')} Team Sync in Meetings`
      );
    });

    it('prefers custom variables and falls back to defaults', async () => {
      const content = await render('{{who|nobody}} / {{missing|TBD}} / {{count}} / {{unknown}} / {{empty|}}', {
        variables: { who: 'Ada', count: 0 },
      });

      // A variable with no value and no default is left for the reader to see.
      expect(content).toBe('Ada / TBD / 0 / {{unknown}} / ');
    });

    it('formats dates with the whole format, colons included', async () => {
      const content = await render('{{time:HH:mm:ss}}|{{date:YYYY-MM-DD HH:mm}}|{{date:dddd, MMMM Do}}');
      const [time, dateTime, long] = content.split('|');

      // The format used to be cut at the first colon, giving just the hour.
      expect(time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
      expect(dateTime).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
      expect(long).toBe(formatDate(new Date(), 'dddd, MMMM Do'));
    });

    it('formats a date variable as the day it names, in every time zone', async () => {
      for (const timeZone of ['America/Chicago', 'UTC', 'Asia/Tokyo']) {
        await withTimeZone(timeZone, async () => {
          const content = await render('{{due:YYYY-MM-DD dddd}} / {{due:D MMM}}', { variables: { due: '2025-10-16' } });

          // West of UTC this used to render Wednesday the 15th.
          expect(content).toBe('2025-10-16 Thursday / 16 Oct');
        });
      }
    });

    it('describes the reference date when one is given', async () => {
      const content = await render('{{date}} {{weekday}} {{date:MMMM}} {{year}}', { date: new Date(2024, 1, 29) });

      expect(content).toBe('2024-02-29 Thursday February 2024');
    });

    it('formats Date values and lists', async () => {
      const content = await render('{{when:YYYY/MM/DD}} {{when}} [{{items}}] {{obj}}', {
        variables: { when: new Date(2024, 0, 2), items: ['a', 'b'], obj: { k: 1 } },
      });

      expect(content).toBe('2024/01/02 2024-01-02 [a, b] {"k":1}');
    });

    it('leaves text that is not a date alone when a format is given', async () => {
      const content = await render('{{name:YYYY}} {{bad:YYYY}}', { variables: { name: 'Ada', bad: '2025-99-99' } });

      expect(content).toBe('Ada 2025-99-99');
    });

    it("uses Obsidian's date and time formats for {{date}} and {{time}}", async () => {
      await temp.write('.obsidian/templates.json', JSON.stringify({ dateFormat: 'DD.MM.YYYY', timeFormat: 'h:mm A' }));

      const content = await render('{{date}} at {{time}}', { date: new Date(2024, 1, 29) });

      expect(content).toMatch(/^29\.02\.2024 at \d{1,2}:\d{2} (AM|PM)$/);
    });

    it('does not expose inherited object properties as variables', async () => {
      expect(await render('{{constructor}} {{toString}} {{__proto__}}')).toBe('{{constructor}} {{toString}} {{__proto__}}');
    });

    it('merges extra frontmatter as valid YAML', async () => {
      const content = await render('---\ntags: [meeting]\n---\n# {{title}}\n', {
        targetPath: 'M.md',
        frontmatter: { project: 'Q1: Planning', attendees: ['Ada', 'Bob'], nested: { a: 1 } },
      });

      const parsed = parseFrontmatter(content);
      expect(parsed.error).toBeUndefined();
      expect(parsed.data).toEqual({
        tags: ['meeting'],
        project: 'Q1: Planning',
        attendees: ['Ada', 'Bob'],
        nested: { a: 1 },
      });
      expect(parsed.content).toBe('# M\n');
    });

    it('reports the variables it used', async () => {
      await temp.write('Templates/t.md', '{{x}}');

      const result = await templates.renderTemplate(temp.vault, 'Templates/t.md', { variables: { x: 1 }, targetPath: 'A/B.md' });

      expect(result.data?.renderedVariables).toMatchObject({ x: 1, title: 'B', filename: 'B', folder: 'A' });
    });
  });

  describe('createFromTemplate', () => {
    beforeEach(async () => {
      await temp.write('Templates/meeting.md', '# {{title}}\n\nAttendees: {{attendees|TBD}}\n');
    });

    it('creates the note and returns its path', async () => {
      const result = await templates.createFromTemplate(temp.vault, 'Templates/meeting.md', 'Meetings/Sync', {
        variables: { attendees: 'Ada' },
      });

      expect(result).toEqual({ success: true, data: 'Meetings/Sync.md' });
      expect(await temp.read('Meetings/Sync.md')).toBe('# Sync\n\nAttendees: Ada\n');
    });

    it('refuses to replace an existing note', async () => {
      await temp.write('Meetings/Sync.md', 'my notes');

      const result = await templates.createFromTemplate(temp.vault, 'Templates/meeting.md', 'Meetings/Sync.md');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Note already exists: Meetings\/Sync\.md/);
      expect(await temp.read('Meetings/Sync.md')).toBe('my notes');
    });

    it('fails without writing anything when the template is missing', async () => {
      const result = await templates.createFromTemplate(temp.vault, 'Templates/none.md', 'Out.md');

      expect(result.success).toBe(false);
      expect(await temp.exists('Out.md')).toBe(false);
    });
  });
});
