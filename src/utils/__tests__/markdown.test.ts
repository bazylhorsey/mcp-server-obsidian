import { extractInternalLinks, extractEmbedLinks, extractTags, findLinkSpans, maskCode, parseNote, parseMarkdown, serializeNote, countWords, titleFromPath } from '../markdown.js';

describe('Markdown Utils', () => {
  describe('extractInternalLinks', () => {
    it('should extract simple internal links', () => {
      const content = 'This is a [[link]] to another note.';
      const links = extractInternalLinks(content, 'source.md');
      
      expect(links).toHaveLength(1);
      expect(links[0]).toEqual({
        source: 'source.md',
        target: 'link',
        type: 'internal',
        text: 'link'
      });
    });

    it('should extract links with aliases', () => {
      const content = 'Check [[note|alias text]] here.';
      const links = extractInternalLinks(content, 'source.md');
      
      expect(links).toHaveLength(1);
      expect(links[0].target).toBe('note');
      expect(links[0].text).toBe('alias text');
    });

    it('should extract multiple links', () => {
      const content = '[[first]] and [[second]] notes.';
      const links = extractInternalLinks(content, 'source.md');
      
      expect(links).toHaveLength(2);
      expect(links[0].target).toBe('first');
      expect(links[1].target).toBe('second');
    });

    it('should handle empty content', () => {
      const links = extractInternalLinks('', 'source.md');
      expect(links).toHaveLength(0);
    });
  });

  describe('extractEmbedLinks', () => {
    it('should extract embed links', () => {
      const content = 'Embed: ![[image.png]]';
      const links = extractEmbedLinks(content, 'source.md');
      
      expect(links).toHaveLength(1);
      expect(links[0]).toEqual({
        source: 'source.md',
        target: 'image.png',
        type: 'embed'
      });
    });

    it('should extract multiple embeds', () => {
      const content = '![[image1.png]] and ![[image2.jpg]]';
      const links = extractEmbedLinks(content, 'source.md');
      
      expect(links).toHaveLength(2);
    });
  });

  describe('findLinkSpans', () => {
    it('locates where each target is written', () => {
      const content = 'A [[ Plan#Goals|goals]], ![[pic.png]], [x](My%20Note.md#top) and [y](<My Note.md>). `[[code]]`';
      const spans = findLinkSpans(content);

      expect(spans.map(span => [span.kind, span.embed, span.target, content.slice(span.start, span.end), span.angle])).toEqual([
        ['wikilink', false, 'Plan', 'Plan', false],
        ['wikilink', true, 'pic.png', 'pic.png', false],
        ['markdown', false, 'My Note.md', 'My%20Note.md', false],
        ['markdown', false, 'My Note.md', 'My Note.md', true],
      ]);
    });
  });

  describe('extractTags', () => {
    it('should extract tags from content', () => {
      const content = 'This has #tag1 and #tag2';
      const tags = extractTags(content);
      
      expect(tags).toContain('tag1');
      expect(tags).toContain('tag2');
      expect(tags).toHaveLength(2);
    });

    it('should extract nested tags', () => {
      const content = 'Nested #project/frontend and #project/backend';
      const tags = extractTags(content);
      
      expect(tags).toContain('project/frontend');
      expect(tags).toContain('project/backend');
    });

    it('should extract tags from frontmatter', () => {
      const frontmatter = { tags: ['yaml-tag1', 'yaml-tag2'] };
      const tags = extractTags('Content with #content-tag', frontmatter);
      
      expect(tags).toContain('yaml-tag1');
      expect(tags).toContain('yaml-tag2');
      expect(tags).toContain('content-tag');
    });

    it('should handle single tag in frontmatter', () => {
      const frontmatter = { tags: 'single-tag' };
      const tags = extractTags('', frontmatter);
      
      expect(tags).toContain('single-tag');
    });

    it('should remove duplicates', () => {
      const content = '#duplicate and #duplicate again';
      const tags = extractTags(content);
      
      expect(tags).toHaveLength(1);
      expect(tags[0]).toBe('duplicate');
    });
  });

  describe('parseNote', () => {
    it('should parse note with frontmatter', () => {
      const content = `---
title: Test Note
tags: [test, demo]
---

# Test Note

Content goes here.`;

      const note = parseNote('test.md', content);
      
      expect(note.path).toBe('test.md');
      expect(note.title).toBe('Test Note');
      expect(note.frontmatter?.title).toBe('Test Note');
      expect(note.tags).toContain('test');
      expect(note.tags).toContain('demo');
      expect(note.content).toContain('Content goes here');
    });

    it('should extract title from first heading', () => {
      const content = `# My Heading\n\nSome content`;
      const note = parseNote('test.md', content);
      
      expect(note.title).toBe('My Heading');
    });

    it('should fallback to filename for title', () => {
      const content = 'Just content, no heading';
      const note = parseNote('my-file.md', content);
      
      expect(note.title).toBe('my-file');
    });

    it('should extract links', () => {
      const content = 'Link to [[other-note]] here.';
      const note = parseNote('test.md', content);
      
      expect(note.links).toHaveLength(1);
      expect(note.links![0].target).toBe('other-note');
    });

    it('should include file stats', () => {
      const content = 'Test content';
      const stats = {
        mtime: new Date('2024-01-01'),
        birthtime: new Date('2023-01-01')
      };
      const note = parseNote('test.md', content, stats);
      
      expect(note.modifiedAt).toEqual(stats.mtime);
      expect(note.createdAt).toEqual(stats.birthtime);
    });
  });

  describe('serializeNote', () => {
    it('should serialize note with frontmatter', () => {
      const note = {
        path: 'test.md',
        title: 'Test',
        content: 'Content here',
        frontmatter: {
          title: 'Test',
          tags: ['tag1', 'tag2']
        }
      };

      const serialized = serializeNote(note);
      
      expect(serialized).toContain('---');
      expect(serialized).toContain('title: Test');
      expect(serialized).toContain('Content here');
    });

    it('should serialize note without frontmatter', () => {
      const note = {
        path: 'test.md',
        title: 'Test',
        content: 'Just content'
      };

      const serialized = serializeNote(note);
      
      expect(serialized).toBe('Just content');
      expect(serialized).not.toContain('---');
    });
  });

  describe('countWords', () => {
    it('should count words in plain text', () => {
      const content = 'This is a test with five words';
      expect(countWords(content)).toBe(7);
    });

    it('should ignore frontmatter', () => {
      const content = `---
title: Test
---

Five words in content`;
      
      expect(countWords(content)).toBe(4);
    });

    it('should ignore code blocks', () => {
      const content = `
Text here

\`\`\`
code code code
\`\`\`

More text`;
      
      const count = countWords(content);
      expect(count).toBeLessThan(10); // Should not count code
    });

    it('should handle empty content', () => {
      expect(countWords('')).toBe(0);
      expect(countWords('   ')).toBe(0);
    });

    it('should convert links to text', () => {
      const content = 'Link to [[other note]] here';
      const count = countWords(content);
      expect(count).toBeGreaterThan(0);
    });
  });

  describe('extractInternalLinks (Obsidian link forms)', () => {
    it('separates the heading from the target', () => {
      const links = extractInternalLinks('See [[Note#Heading]] and [[Note#^block-id|that block]].', 'source.md');

      expect(links).toEqual([
        { source: 'source.md', target: 'Note', type: 'internal', text: 'Note#Heading', subpath: 'Heading' },
        { source: 'source.md', target: 'Note', type: 'internal', text: 'that block', subpath: '^block-id' },
      ]);
    });

    it('does not report embeds as internal links', () => {
      const links = extractInternalLinks('![[image.png]] and [[real]]', 'source.md');

      expect(links.map(link => link.target)).toEqual(['real']);
    });

    it('skips links to a heading of the same note', () => {
      expect(extractInternalLinks('Jump to [[#Summary]].', 'source.md')).toHaveLength(0);
    });

    it('ignores links inside code', () => {
      const content = [
        'Real [[one]].',
        '```',
        'Example: [[not-a-link]]',
        '```',
        'Inline `[[also-not]]` and real [[two]].',
        '~~~md',
        '[[nope]]',
        '~~~',
      ].join('\n');

      expect(extractInternalLinks(content, 'source.md').map(link => link.target)).toEqual(['one', 'two']);
    });

    it('reads the escaped pipe used inside tables', () => {
      const links = extractInternalLinks('| [[note\\|alias]] |', 'source.md');

      expect(links[0].target).toBe('note');
      expect(links[0].text).toBe('alias');
    });

    it('extracts relative markdown links but not web links', () => {
      const content = [
        '[Plan](Projects/Plan.md), [spaced](My%20Note.md#Section), [bare](Other)',
        '[web](https://example.com/a.md), [mail](mailto:a@b.c), [anchor](#top)',
      ].join('\n');

      const links = extractInternalLinks(content, 'source.md');

      expect(links.map(link => link.target)).toEqual(['Projects/Plan.md', 'My Note.md', 'Other']);
      expect(links[1].subpath).toBe('Section');
      expect(links[0].text).toBe('Plan');
    });

    it('keeps links in document order', () => {
      const links = extractInternalLinks('[a](A.md) then [[B]] then [c](C.md)', 'source.md');

      expect(links.map(link => link.target)).toEqual(['A.md', 'B', 'C.md']);
    });
  });

  describe('extractEmbedLinks (Obsidian embed forms)', () => {
    it('drops the size and heading from the target', () => {
      const links = extractEmbedLinks('![[image.png|300]] ![[Note#Section]]', 'source.md');

      expect(links).toEqual([
        { source: 'source.md', target: 'image.png', type: 'embed' },
        { source: 'source.md', target: 'Note', type: 'embed', subpath: 'Section' },
      ]);
    });

    it('extracts markdown images that live in the vault', () => {
      const links = extractEmbedLinks('![alt](assets/pic.png) ![remote](https://example.com/x.png)', 'source.md');

      expect(links.map(link => link.target)).toEqual(['assets/pic.png']);
    });
  });

  describe('extractTags (what is and is not a tag)', () => {
    it('does not turn link headings, URL fragments or anchors into tags', () => {
      const content = 'See [[Note#Heading]], https://example.com/page#fragment and [top](#anchor). Real #tag.';

      expect(extractTags(content)).toEqual(['tag']);
    });

    it('ignores tags inside code', () => {
      const content = 'Use `#not-a-tag` here.\n```css\n#header { color: #fff; }\n```\n#real';

      expect(extractTags(content)).toEqual(['real']);
    });

    it('requires a non-numeric character', () => {
      expect(extractTags('Issue #123 and #2024 but #y2024 and #2024/q1')).toEqual(['y2024', '2024/q1']);
    });

    it('does not treat headings as tags', () => {
      expect(extractTags('# Heading\n## Another\n#tag-at-line-start')).toEqual(['tag-at-line-start']);
    });

    it('supports non-ASCII and emoji tags', () => {
      expect(extractTags('#café #日本語 #проект #🔥')).toEqual(['café', '日本語', 'проект', '🔥']);
    });

    it('needs whitespace before the hash', () => {
      expect(extractTags('word#nope (#nope) #yes')).toEqual(['yes']);
    });

    it('accepts every frontmatter spelling', () => {
      expect(extractTags('', { tags: 'one, two three' })).toEqual(['one', 'two', 'three']);
      expect(extractTags('', { tags: ['#hashed', 'nested/tag/', null, 2024] })).toEqual(['hashed', 'nested/tag', '2024']);
      expect(extractTags('', { tag: 'legacy' })).toEqual(['legacy']);
      expect(extractTags('', { tags: null })).toEqual([]);
    });
  });

  describe('maskCode', () => {
    it('blanks code while keeping length and line count', () => {
      const content = 'a `b` c\n```js\nconst x = 1;\n```\nend';
      const masked = maskCode(content);

      expect(masked).toHaveLength(content.length);
      expect(masked.split('\n')).toHaveLength(5);
      expect(masked).toBe('a     c\n     \n            \n   \nend');
    });

    it('does not open a block for inline triple backticks', () => {
      const masked = maskCode('```inline``` then [[link]]\nnext #tag');

      expect(masked).toContain('[[link]]');
      expect(masked).toContain('#tag');
    });

    it('masks to the end when a fence is never closed', () => {
      expect(maskCode('```\n[[x]]\n#y').trim()).toBe('');
    });

    it('needs a closing fence at least as long as the opening one', () => {
      const masked = maskCode('````\n```\n[[still code]]\n````\n[[link]]');

      expect(masked).not.toContain('still code');
      expect(masked).toContain('[[link]]');
    });
  });

  describe('parseNote (robustness)', () => {
    it('turns a non-string frontmatter title into text', () => {
      const note = parseNote('year.md', '---\ntitle: 2024\n---\nBody');

      expect(note.title).toBe('2024');
      expect(typeof note.title).toBe('string');
    });

    it('ignores an unusable frontmatter title', () => {
      expect(parseNote('list.md', '---\ntitle: [a, b]\n---\n# Heading').title).toBe('Heading');
      expect(parseNote('empty.md', '---\ntitle: ""\n---\nBody').title).toBe('empty');
    });

    it('does not take a title from a heading inside a code block', () => {
      const note = parseNote('snippet.md', '```md\n# Not the title\n```\n\n# Real Title #\n');

      expect(note.title).toBe('Real Title');
    });

    it('keeps a note with invalid frontmatter and reports the problem', () => {
      const note = parseNote('broken.md', '---\na: [1, 2\n---\nBody with [[link]] and #tag');

      expect(note.content).toBe('Body with [[link]] and #tag');
      expect(note.frontmatter).toBeUndefined();
      expect(note.frontmatterError).toEqual(expect.any(String));
      expect(note.links).toHaveLength(1);
      expect(note.tags).toEqual(['tag']);
    });

    it('does not report a frontmatter error for a valid note', () => {
      expect(parseNote('ok.md', '---\na: 1\n---\nBody')).not.toHaveProperty('frontmatterError');
    });

    it('never executes JavaScript front matter', () => {
      (globalThis as any).__noteExecuted = false;

      parseNote('evil.md', '---js\n{ x: (globalThis.__noteExecuted = true) }\n---\nBody');

      expect((globalThis as any).__noteExecuted).toBe(false);
      delete (globalThis as any).__noteExecuted;
    });

    it('only strips a trailing .md from the file name', () => {
      expect(titleFromPath('folder/my.mdnotes/file.md')).toBe('file');
      expect(titleFromPath('Report.MD')).toBe('Report');
      expect(titleFromPath('no-extension')).toBe('no-extension');
    });
  });

  describe('parseMarkdown', () => {
    it('returns frontmatter, body and tags', () => {
      const parsed = parseMarkdown('---\ntags: [a]\n---\nBody #b');

      expect(parsed.frontmatter).toEqual({ tags: ['a'] });
      expect(parsed.content).toBe('Body #b');
      expect(parsed.tags).toEqual(['a', 'b']);
    });

    it('leaves frontmatter undefined when there is none', () => {
      expect(parseMarkdown('Body').frontmatter).toBeUndefined();
    });
  });

  describe('serializeNote (round trip)', () => {
    it('writes frontmatter that parses back to the same data', () => {
      const frontmatter = { title: 'A: B', tags: ['x', 'y'], date: '2024-01-15', nested: { key: 'value' } };

      const note = parseNote('n.md', serializeNote({ path: 'n.md', title: 'A: B', content: 'Body', frontmatter }));

      expect(note.frontmatter).toEqual(frontmatter);
      expect(note.content).toBe('Body');
    });
  });

});
