# Contributing

Thanks for helping out. Bug reports, fixes, documentation and new tools are all welcome.

## Before you start

- **Questions and setup help:** use [Discussions](https://github.com/bazylhorsey/mcp-server-obsidian/discussions).
- **Bugs and ideas:** open an issue with the matching form. For a larger change, please
  describe it in an issue first so nobody spends time on something that will not fit.
- **Vulnerabilities:** do not open an issue. Follow the [security policy](./SECURITY.md).

## Setting up

You need Node.js 22.13 or newer.

```bash
git clone https://github.com/bazylhorsey/mcp-server-obsidian.git
cd mcp-server-obsidian
npm ci
npm run check
```

`npm run check` is what CI runs: lint, type-check, the tests with coverage and the build.
While working, `npm run test:watch` re-runs the tests that are affected by a change, and
`npm run dev` builds the server and starts it. The [testing guide](./docs/TESTING.md)
explains how the tests are laid out and how time zones are handled in them.

## Rules the code relies on

- **Every path from a tool argument goes through `resolveVaultPath`** (`src/utils/paths.ts`),
  so a client cannot reach files outside the vault. A new tool that touches files needs a test
  that tries `../` and an absolute path.
- **Nothing may print to stdout.** It carries the MCP protocol stream. Log with
  `console.error` or `console.warn`; ESLint enforces this.
- **Notes are data.** Frontmatter is parsed as plain YAML and nothing in a note is executed.

## Pull requests

- Keep a pull request to one change, and add tests with it.
- Describe user-visible changes in [`CHANGELOG.md`](./CHANGELOG.md) under `## [Unreleased]`.
- Update the documentation when a tool, option or default changes.
- CI runs on Linux with Node.js 22.13, 22, 24 and 26, and on macOS with Node.js 24. It must be green to merge.
- Pull requests are squash-merged, so the pull request title becomes the commit message.

## Releases

Only the maintainer publishes releases. The steps are in the README under
[Releasing](./README.md#releasing).

## Repository settings

`scripts/setup-github.sh` applies the repository's GitHub settings: description and topics,
merge options, security features, Actions permissions, and the rules for the default branch
and for `v*` tags. It can be run again at any time, `--dry-run` shows what it would change, and
it needs the GitHub CLI logged in with admin rights on the repository.
