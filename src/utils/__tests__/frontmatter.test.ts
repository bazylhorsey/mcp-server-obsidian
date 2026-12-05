import {
  composeNote,
  mergeFrontmatter,
  parseFrontmatter,
  replaceBody,
  splitFrontmatter,
  stringifyFrontmatter,
} from '../frontmatter.js';

describe('Frontmatter utils', () => {
  describe('splitFrontmatter', () => {
    it('splits a note into YAML and body', () => {
      const split = splitFrontmatter('---\ntitle: A\n---\n\n# Body\n');

      expect(split).toEqual({ hasFrontmatter: true, yaml: 'title: A', body: '\n# Body\n' });
    });

    it('recognises an empty frontmatter block', () => {
      expect(splitFrontmatter('---\n---\nbody')).toEqual({ hasFrontmatter: true, yaml: '', body: 'body' });
    });

    it('handles Windows line endings', () => {
      const split = splitFrontmatter('---\r\ntitle: A\r\n---\r\nbody');

      expect(split.hasFrontmatter).toBe(true);
      expect(split.yaml).toBe('title: A');
      expect(split.body).toBe('body');
    });

    it('does not treat a horizontal rule further down as frontmatter', () => {
      const raw = '# Title\n\n---\n\ntext\n\n---\n';

      expect(splitFrontmatter(raw)).toEqual({ hasFrontmatter: false, yaml: '', body: raw });
    });

    it('needs a closing delimiter', () => {
      expect(splitFrontmatter('---\ntitle: A\nno end').hasFrontmatter).toBe(false);
    });

    it('only ends the block at a line that is exactly ---', () => {
      const split = splitFrontmatter('---\ntext: "a --- b"\nrule: ----\n---\nbody');

      expect(split.yaml).toBe('text: "a --- b"\nrule: ----');
      expect(split.body).toBe('body');
    });
  });

  describe('parseFrontmatter', () => {
    it('parses YAML into data and returns the body', () => {
      const parsed = parseFrontmatter('---\ntitle: Test\ntags: [a, b]\ncount: 3\n---\nBody');

      expect(parsed.data).toEqual({ title: 'Test', tags: ['a', 'b'], count: 3 });
      expect(parsed.content).toBe('Body');
      expect(parsed.error).toBeUndefined();
    });

    it('returns the text unchanged when there is no frontmatter', () => {
      expect(parseFrontmatter('Just text')).toEqual({ data: {}, content: 'Just text' });
    });

    it('keeps dates as the text that was written', () => {
      const parsed = parseFrontmatter('---\ndate: 2024-01-15\n---\n');

      expect(parsed.data.date).toBe('2024-01-15');
    });

    it('reports invalid YAML instead of throwing, and keeps the body', () => {
      const parsed = parseFrontmatter('---\na: [1, 2\nb: {\n---\nBody survives');

      expect(parsed.data).toEqual({});
      expect(parsed.content).toBe('Body survives');
      expect(parsed.error).toEqual(expect.any(String));
    });

    it('rejects frontmatter that is not a mapping', () => {
      const parsed = parseFrontmatter('---\n- just\n- a list\n---\nBody');

      expect(parsed.data).toEqual({});
      expect(parsed.error).toMatch(/not a YAML mapping/);
    });

    it('never executes front matter marked as JavaScript', () => {
      (globalThis as any).__frontmatterExecuted = false;

      // gray-matter evaluated blocks like this one as code.
      const parsed = parseFrontmatter('---js\n{ x: (globalThis.__frontmatterExecuted = true) }\n---\nBody');

      expect((globalThis as any).__frontmatterExecuted).toBe(false);
      expect(parsed.content).toContain('Body');
      delete (globalThis as any).__frontmatterExecuted;
    });

    it('survives an alias expansion bomb', () => {
      const bomb = [
        '---',
        'a: &a [x,x,x,x,x,x,x,x,x]',
        'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]',
        'c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]',
        'd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]',
        'e: [*d,*d,*d,*d,*d,*d,*d,*d,*d]',
        '---',
        'Body',
      ].join('\n');

      const parsed = parseFrontmatter(bomb);

      expect(parsed.data).toEqual({});
      expect(parsed.error).toEqual(expect.any(String));
      expect(parsed.content).toBe('Body');
    });

    it('does not let a __proto__ key touch Object.prototype', () => {
      const parsed = parseFrontmatter('---\n__proto__:\n  polluted: true\n---\n');

      expect(({} as any).polluted).toBeUndefined();
      expect(Object.keys(parsed.data)).toEqual(['__proto__']);
    });
  });

  describe('stringifyFrontmatter / composeNote', () => {
    it('writes block sequences and plain dates', () => {
      expect(stringifyFrontmatter({ title: 'Test', tags: ['a', 'b'], date: '2024-01-15' })).toBe(
        'title: Test\ntags:\n  - a\n  - b\ndate: 2024-01-15\n'
      );
    });

    it('quotes values that would otherwise change meaning', () => {
      const yaml = stringifyFrontmatter({ note: 'key: value', hash: '# not a comment' });

      expect(parseFrontmatter(`---\n${yaml}---\n`).data).toEqual({ note: 'key: value', hash: '# not a comment' });
    });

    it('does not fold long lines', () => {
      const long = 'word '.repeat(60).trim();

      expect(stringifyFrontmatter({ summary: long })).toBe(`summary: ${long}\n`);
    });

    it('composes a note with frontmatter', () => {
      expect(composeNote('Body', { title: 'T' })).toBe('---\ntitle: T\n---\nBody');
    });

    it('returns the body untouched without frontmatter', () => {
      expect(composeNote('Body')).toBe('Body');
      expect(composeNote('Body', {})).toBe('Body');
    });
  });

  describe('mergeFrontmatter', () => {
    it('adds a block to a note that has none', () => {
      expect(mergeFrontmatter('Body', { status: 'draft' })).toBe('---\nstatus: draft\n---\nBody');
    });

    it('changes only the given keys and keeps comments and order', () => {
      const raw = '---\n# keep this comment\ntitle: Old\ndate: 2024-01-15\ntags: [a, b]\n---\nBody\n';

      const merged = mergeFrontmatter(raw, { title: 'New', status: 'done' });

      expect(merged).toBe(
        '---\n# keep this comment\ntitle: New\ndate: 2024-01-15\ntags: [a, b]\nstatus: done\n---\nBody\n'
      );
    });

    it('writes nested values as valid YAML', () => {
      const merged = mergeFrontmatter('Body', { people: [{ name: 'Ada', role: 'lead: dev' }], empty: null });

      expect(parseFrontmatter(merged).data).toEqual({
        people: [{ name: 'Ada', role: 'lead: dev' }],
        empty: null,
      });
    });

    it('replaces frontmatter that cannot be parsed', () => {
      const merged = mergeFrontmatter('---\na: [1, 2\n---\nBody', { ok: true });

      expect(parseFrontmatter(merged)).toEqual({ data: { ok: true }, content: 'Body' });
    });

    it('returns the text unchanged when there is nothing to merge', () => {
      expect(mergeFrontmatter('---\na: 1\n---\nBody', {})).toBe('---\na: 1\n---\nBody');
    });
  });

  describe('replaceBody', () => {
    it('keeps the frontmatter block byte for byte', () => {
      const raw = '---\n# comment\ndate: 2024-01-15\ntags: [a,   b]\n---\nold body\n';

      expect(replaceBody(raw, 'new body')).toBe('---\n# comment\ndate: 2024-01-15\ntags: [a,   b]\n---\nnew body');
    });

    it('returns just the body for a note without frontmatter', () => {
      expect(replaceBody('old body', 'new body')).toBe('new body');
    });
  });
});
