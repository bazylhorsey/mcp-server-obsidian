# Security Policy

## Supported versions

Security fixes are released for the latest version only.

| Version | Supported |
|---|---|
| 2.x | ✅ |
| 1.x | ❌ (upgrade to 2.x; see the [changelog](CHANGELOG.md)) |

## Reporting a vulnerability

Please report vulnerabilities privately, so that a fix can be released before the details
are public:

1. Open the repository's **Security** tab and choose **Report a vulnerability**
   ([direct link](https://github.com/bazylhorsey/mcp-server-obsidian/security/advisories/new)).
2. If that option is not available, open an issue that says only that you have a security
   report and how to reach you. Do not include the details or a proof of concept in a
   public issue.

Useful things to include: the affected version, the tool and arguments involved, what an
attacker gains, and a minimal reproduction.

Fixes are announced in the [changelog](CHANGELOG.md) and the release notes.

## What the server protects

This server lets an MCP client, usually an AI assistant, work with the notes in the vaults
you configure. The assistant may be acting on text it read somewhere else (a web page, an
email, another note), so tool arguments are treated as untrusted:

- **The vault folder is the boundary.** Every path is resolved inside the selected vault.
  Absolute paths, `..` segments and symbolic links leading out of the vault are refused.
  Symlinks out of the vault can be allowed per vault with `allowSymlinksOutsideVault`.
- **Only note and canvas files.** Note tools read and write `.md` files; canvas tools
  `.canvas` files. Other files in the vault folder, such as `.obsidian/` settings and
  plugin code, cannot be reached through them.
- **Notes are data.** Frontmatter is parsed as plain YAML. Nothing in a note is executed.
- **Read-only vaults.** `"readOnly": true` disables every tool that changes a vault.

## What it does not protect against

- **Anything the tools are meant to do.** A client that may call `update_note` or
  `delete_note` can change or permanently delete any note in a writable vault. Use
  `readOnly` and your MCP client's tool approvals accordingly.
- **Note contents reaching the model.** Whatever is in your notes can be read by the
  client, and text inside a note can try to instruct the model (prompt injection).
- **`execute_obsidian_command`.** When `obsidianApi` is configured, this tool can run any
  command in Obsidian's command palette, including commands added by plugins. Leave
  `obsidianApi` out of the configuration if you do not need it.
- **Other local processes and users.** The server speaks MCP over stdio to the process that
  started it and has no authentication of its own. API keys in `obsidian-mcp.json` are
  stored in plain text; keep that file out of version control.
- **Remote vault servers.** A `remote` vault trusts the server at its `url`. Use HTTPS.
