# Quick Start Guide

## Installation

Requires Node.js 22.13 or newer. There is nothing else to install: `npx` downloads the server the first time it is used.

```bash
npx -y mcp-server-obsidian --version
```

To work on the server itself, see [From source](#from-source) below.

## Configuration

### Option 1: Environment Variables

One vault needs no file:

```bash
export OBSIDIAN_VAULT_PATH="/path/to/your/vault"
export OBSIDIAN_VAULT_NAME="my-vault"   # optional
```

Set `OBSIDIAN_READ_ONLY=true` to let the assistant read the vault without being able to change anything.

### Option 2: Using a Config File

For several vaults or any other option, create `~/.obsidian-mcp.json`:

```json
{
  "vaults": [
    {
      "name": "my-vault",
      "type": "local",
      "path": "/absolute/path/to/your/obsidian/vault"
    }
  ]
}
```

The file is found at `~/.obsidian-mcp.json` or as `obsidian-mcp.json` in the directory the server is started from. To use a file somewhere else, start the server with `--config /path/to/file.json` or set `OBSIDIAN_MCP_CONFIG`. A configuration file takes precedence over the environment variables.

Add `"readOnly": true` to a vault to let the assistant read it without being able to change anything.

## Running the Server

An MCP client starts the server by itself (next section). To try it by hand:

```bash
npx -y mcp-server-obsidian
```

The server will output initialization messages to stderr and wait for MCP protocol messages on stdin/stdout.

## Testing with Claude Desktop

Add to your Claude Desktop MCP configuration (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS):

```json
{
  "mcpServers": {
    "obsidian": {
      "command": "npx",
      "args": ["-y", "mcp-server-obsidian"],
      "env": {
        "OBSIDIAN_VAULT_PATH": "/path/to/your/vault",
        "OBSIDIAN_VAULT_NAME": "my-vault"
      }
    }
  }
}
```

## Available Tools

Once connected, you can use these tools:

- `list_vaults` - List the configured vaults
- `get_note` - Get a specific note
- `list_notes` - List the notes in the vault or a folder
- `search_notes` - Search notes by query, tags, or folder
- `create_note` - Create a new note
- `update_note` - Update an existing note
- `move_note` - Move or rename a note, keeping links to it working
- `delete_note` - Delete a note
- `get_vault_stats` - Get vault statistics
- `list_tags` - List all tags
- `list_folders` - List all folders
- `get_knowledge_graph` - Get the complete knowledge graph
- `get_related_notes` - Find related notes
- `analyze_graph` - Analyze graph structure
- `suggest_links` - Suggest potential links
- `find_path` - Find how two notes are connected

Plus canvas, Dataview, template and periodic-note tools; see the [full list](../README.md#available-mcp-tools).

## Example Prompts

Once configured with Claude Desktop, you can ask:

- "Show me all notes tagged with #project"
- "Create a new note called 'Meeting Notes.md' with today's date"
- "Find notes related to 'Architecture Design'"
- "Analyze my knowledge graph and show me orphan notes"
- "Suggest potential links for my note about machine learning"

## Advanced Configuration

### Using Remote Vaults

For remote vaults (requires your own sync server; see [Vault Types](VAULT_TYPES.md#the-remote-vault-rest-contract) for the API it has to provide):

```json
{
  "vaults": [
    {
      "name": "remote-vault",
      "type": "remote",
      "url": "https://your-sync-server.com/api",
      "apiKey": "your-api-key",
      "syncInterval": 60000
    }
  ]
}
```

The Obsidian Local REST API plugin is not a remote vault server. Point a `local` vault at the folder instead.

### Multiple Vaults

You can configure multiple vaults:

```json
{
  "vaults": [
    {
      "name": "personal",
      "type": "local",
      "path": "/path/to/personal/vault"
    },
    {
      "name": "work",
      "type": "local",
      "path": "/path/to/work/vault"
    }
  ]
}
```

When using tools, specify which vault:
- `vault: "personal"` or `vault: "work"`

With a single vault the `vault` argument can be left out.

## Troubleshooting

### Server won't start
- Check that your vault path exists and is accessible
- Verify Node.js version is 22.13 or higher
- When running from source, run `npm run build` to ensure compilation succeeded
- Read the message on stderr: an invalid config file is reported with the file name and the setting that is wrong

### No notes found
- Ask for `list_vaults`: it shows each configured vault and why one could not be opened
- Verify the vault path is correct
- Ensure there are `.md` files in the vault
- Check stderr output for error messages; "No configuration found" means no config file was found in any of the places above

### Permission errors
- Ensure the vault directory has read/write permissions
- On Unix systems, check with `ls -la /path/to/vault`

## From source

```bash
git clone https://github.com/bazylhorsey/mcp-server-obsidian.git
cd mcp-server-obsidian
npm install
npm run build
node dist/index.js
```

In an MCP client, use `"command": "node"` with `"args": ["/absolute/path/to/mcp-server-obsidian/dist/index.js"]`. An `obsidian-mcp.json` in the project root (next to `dist/`) is found automatically.

Watch mode for development:
```bash
npm run watch
```

This will automatically recompile when you make changes.

## Next Steps

- See [README.md](../README.md) for full documentation
- Check [obsidian-mcp.example.json](../obsidian-mcp.example.json) for configuration examples
- Explore the source code in `src/` for customization
