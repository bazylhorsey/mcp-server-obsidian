# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.0] - 2026-12-05

### Added

- **`move_note`** moves or renames a note and keeps the links to it working, as Obsidian
  does: wikilinks, Markdown links and embeds in every note (the moved note's own relative
  links included), and file cards on canvases in local vaults. A link is rewritten only when
  it would otherwise reach a different note, in the shortest form that is still unambiguous;
  headings, block references and aliases are kept. It never replaces an existing note, and
  `updateLinks: false` moves the file alone. Remote vaults move a note by writing it under
  the new path and deleting the old one.
- **`list_notes`** lists the notes in a vault or folder by path, title and modification time,
  without their content, with `limit` and `offset` for large vaults.
- `glama.json`, naming the maintainer for the server's listing on Glama.

### Changed

- **Every tool description was rewritten** to say what the tool returns, what it changes, and
  when to use it instead of a similar tool, so that clients pick the right tool the first time.

## [2.0.1] - 2026-12-05

### Fixed

- **The package page on npm showed no README.** The README lived in `docs/`, and npm only
  reads one from the root of the package. It now sits at the root of the repository and of the
  package, with its links to the other documents adjusted.

## [2.0.0] - 2026-12-05

A security and correctness release. Everyone on 1.0.0 should upgrade. The project also has
a new name, `mcp-server-obsidian`, and is on npm for the first time.

### Security

- **Path traversal in every file tool** ([#3], [#5]). Note, canvas and template tools joined
  caller-supplied paths onto the vault folder without checking the result, so an MCP client
  could read, write and delete files anywhere the server process could reach, with paths
  such as `../../.ssh/id_rsa`. All paths now go through `resolveVaultPath` (introduced in [#4]
  for canvas and templates, and extended here to `get_note`, `create_note`, `update_note`,
  `delete_note`, periodic notes and note resources): absolute paths and `..` segments are
  rejected and the resolved path must lie inside the vault.
- **Symbolic links out of the vault are refused.** A link inside the vault that points
  outside it was followed. It is now rejected, as is a broken link (writing through one
  creates its target). Set `"allowSymlinksOutsideVault": true` on a vault that shares
  folders through symlinks on purpose.
- **Code execution through frontmatter.** Notes were parsed with gray-matter, which
  evaluates front matter fenced as `---js` as JavaScript. Opening or indexing a note with
  such a block ran its code with the server's privileges. Frontmatter is now parsed as YAML
  data only.
- **Tools are limited to their file types.** Note tools only touch `.md` files and canvas
  tools only `.canvas` files, so they cannot be used on `.obsidian/` configuration, plugin
  code or anything else in the vault folder.
- **Prototype pollution in `dataview_query`.** Field paths such as `__proto__.x` in
  `select` could write to `Object.prototype`. Field paths now only follow own properties.
- **Vulnerable dependencies removed.** `npm audit` reported 17 advisories in production
  dependencies (2 critical, 12 high); it now reports none. See *Dependencies* below.
- Error messages no longer include the absolute path of the vault on disk.
- Added `"readOnly": true` for vaults, [SECURITY.md](SECURITY.md) and tool annotations
  (`readOnlyHint`, `destructiveHint`) so clients can tell which tools change things.

### Fixed

- **`create_note` silently replaced existing notes.** It now fails if the note exists, unless
  `overwrite: true` is passed. `create_canvas` and `create_from_template` no longer overwrite
  either.
- **`update_note` erased frontmatter** whenever it was called without a `frontmatter`
  argument. The existing frontmatter is now kept, byte for byte. It also no longer creates
  a note that does not exist.
- **Changes made in Obsidian were never seen.** The file watcher used a glob pattern that
  chokidar 4 does not support, so it never fired, and newly created files were not handled
  at all. The index is now checked against the vault folder (size and modification time)
  before it is used, and re-reads only what changed.
- **Dates were off by one day west of UTC.** `create_daily_note` with `2025-10-16` created
  the note for 15 October in American time zones, `{{date:FORMAT}}` in templates had the
  same error, and date-range filters were off at their ends. Dates are now calendar days in
  the server's time zone. An invalid date is an error rather than a note called `NaN-NaN-NaN.md`.
- **Weekly notes around New Year got the wrong name.** The week of 29 December 2025 was named
  `2025-W01`, the same as the first week of January 2025. The default format is now
  `GGGG-[W]WW` (ISO week-numbering year).
- **Week and month ranges were wrong** for weeks that cross a month boundary and for months
  when computed from the 29th to the 31st (`startDate` / `endDate` template variables).
- **Template formats were cut at the first colon**: `{{time:HH:mm:ss}}` rendered only the
  hour. Extra frontmatter passed to templates is now written as valid YAML (values with
  colons, lists of objects and nested values were corrupted before).
- **Backlinks, related notes and orphan detection missed most links.** `[[Plan]]` was only
  matched against `Plan.md` in the vault root. Links are now resolved the way Obsidian
  resolves them: by file name anywhere in the vault, by partial path, or relative to the
  linking note. `get_related_notes` could also miss notes within the requested depth.
- **Bogus tags and links.** `[[Note#Heading]]` produced a tag `Heading` and a link to a note
  called `Note#Heading`; URL fragments and `#` inside code became tags; `![[embed]]` was
  counted as an embed and as a link. Tags now also support non-ASCII characters.
- **`get_vault_stats` always returned `"tags": {}`** (a `Map` does not serialise to JSON).
- **A numeric frontmatter `title` broke `search_notes`** for the whole vault, and a note with
  invalid YAML frontmatter disappeared from the vault. Such notes now stay visible and
  carry a `frontmatterError`.
- **Canvas edits overwrote each other** when a client issued several tool calls at once;
  edits to one canvas are now applied one after the other. Canvases that Obsidian created
  as an empty file or `{}` no longer crash `add_canvas_node`, and `add_canvas_edge` rejects
  edges to nodes that are not on the canvas.
- **`dataview_query`:** numbers and dates are compared as numbers and dates (`rating > "4"`,
  `due < "2024-06-01"` and `modified >= "2024-01-01"` now work). A date in a filter is a
  calendar day in the server's time zone and, compared with a time of day, stands for the
  whole day, so `modified = "2024-06-01"` finds the notes changed that day. `groupBy`
  together with `select` no longer puts everything in one `(none)` group; notes missing the
  sort field always sort last; frontmatter can no longer override `path` or `tags`; `from`
  and the `folder` filter of `search_notes` match whole folder names (`Proj` no longer
  matches `Projects/`); inline fields inside code blocks are ignored.
- **The config file was not found under Claude Desktop.** It was looked up relative to the
  working directory, which the client chooses. It is now also looked for next to the server,
  and can be named with `--config` or `OBSIDIAN_MCP_CONFIG`. `~` in vault paths is expanded.
  An invalid config file is reported instead of being silently ignored.
- **Resource URIs were invalid** for vault names or paths containing spaces; they are now
  percent-encoded.
- The server now exits when the client disconnects instead of lingering.
- Failed operations are reported as MCP tool errors (`isError`); many previously came back
  as successful results containing `"success": false`.
- `npm run lint` works again (ESLint 9 dropped the old config format; CI was hiding the
  failure), and the coverage thresholds that failed CI are now met (96% of statements).

### Added

- Tools that were documented but missing: `delete_canvas_node`, `delete_canvas_edge` and
  `find_path`.
- `list_vaults`, and `vault` may be omitted on every tool when only one vault is configured.
- Obsidian app tools, offered only when `obsidianApi` is configured: `open_in_obsidian`,
  `get_active_note`, `list_obsidian_commands`, `execute_obsidian_command`. The previous
  client used routes that the Local REST API plugin does not have and no tool called it.
- The documented `periodicNotes` config section now works, globally and per vault, along
  with a `templates` section. With no configuration, daily notes and templates follow the
  vault's own Obsidian settings (`.obsidian/daily-notes.json`, `.obsidian/templates.json`).
- Moment-style date formats everywhere (`dddd`, `MMMM`, `Do`, `[literal]`, ...).
- Markdown-style links to notes (`[text](Folder/Note.md)`) count as links.
- `analyze_graph` reports clusters; the graph marks unresolved links and attachments
  instead of leaving edges that point nowhere.
- Input validation for every tool, with titles and descriptions.
- `--config`, `--version`, `--help`; a `LICENSE` file.
- The package is published to npm, so an MCP client can start the server with
  `npx -y mcp-server-obsidian`; no clone or build is needed. `scripts/release.sh` runs the
  checks, pushes, publishes to npm, tags and creates the GitHub release.
- `server.json` and the `mcpName` field, for listing the server in the MCP Registry.
- 570 new tests (625 in total), including end-to-end tests through an MCP client. Date
  handling is tested in several time zones.

### Changed

- **New name: `mcp-server-obsidian`** (was `obsidian-mcp-server`), for the package and the
  GitHub repository; links to the old repository redirect. The installed command is
  `mcp-server-obsidian` (was `obsidian-mcp`). Configuration files (`obsidian-mcp.json`) and
  environment variables keep their names.
- **Node.js 22.13 or newer is required** (was 18; Node.js 18 and 20 are end-of-life).
- `dataview_query` rows are flat: each field appears once instead of once at the top level
  and again under `metadata`. `metadata.<field>` is still accepted in queries.
- Frontmatter dates are kept as written (`2024-01-15`) rather than converted to
  timestamps (`2024-01-15T00:00:00.000Z`).
- Periodic note results give `date` as `YYYY-MM-DD` (the first day of the period).
- `{{week}}` in templates is zero-padded (`03`), as documented.
- Weekly notes are named by ISO week-numbering year (see *Fixed*).
- The server is built on the SDK's `McpServer` API; the low-level `Server` class it used is
  deprecated. The entry point is split into `src/index.ts` (command line) and `src/server.ts`.
- Remote vaults: `get_note` always asks the server instead of answering from a cache that
  was never refreshed; path segments are encoded separately (`a/b.md`, not `a%2Fb.md`);
  empty notes are no longer dropped. The REST contract a remote server has to implement is
  now documented in `docs/VAULT_TYPES.md`. The quick start wrongly said remote vaults work
  with the Local REST API plugin; they do not.
- `server.version` in the config file is ignored; the version reported to clients is the
  package version.

### Dependencies

- Removed `gray-matter` (unmaintained; see *Security*), `chokidar`, `glob`, `axios` and the
  unused `ws`, in favour of the `yaml` package and Node.js built-ins. Production
  dependencies are now `@modelcontextprotocol/sdk`, `yaml` and `zod`.
- `@modelcontextprotocol/sdk` 1.20.1 → 1.32.2, `zod` 4.1.12 → 4.6.7.
- TypeScript 5.9 → 6.0, ESLint 9 → 10 (flat config), Jest 30.2 → 30.5, typescript-eslint
  8.46 → 8.74. TypeScript 7 is not used yet because ts-jest and typescript-eslint do not
  support it.
- GitHub Actions updated to their current major versions; CI runs on Node.js 22 (including
  22.13, the oldest supported version), 24 and 26, and on macOS.

## [1.0.0] - 2025-10-16

Initial version.

[2.1.0]: https://github.com/bazylhorsey/mcp-server-obsidian/releases/tag/v2.1.0
[2.0.1]: https://github.com/bazylhorsey/mcp-server-obsidian/releases/tag/v2.0.1
[2.0.0]: https://github.com/bazylhorsey/mcp-server-obsidian/releases/tag/v2.0.0
[1.0.0]: https://github.com/bazylhorsey/mcp-server-obsidian/tree/ba06b16757467b5a0acf5eebc71398213c254ede
[#3]: https://github.com/bazylhorsey/mcp-server-obsidian/issues/3
[#4]: https://github.com/bazylhorsey/mcp-server-obsidian/pull/4
[#5]: https://github.com/bazylhorsey/mcp-server-obsidian/issues/5
