# Claude Desktop Setup Guide

## Step-by-Step Instructions

### 1. Check Node.js

Claude Desktop starts the server with `npx`, which comes with Node.js. Version 22.13 or newer is needed:

```bash
node --version  # Should be v22.13.0 or higher
```

There is nothing else to install: `npx` downloads `mcp-server-obsidian` the first time it runs.

### 2. Find Claude Desktop's Configuration File

Its location depends on your OS:

- **Linux:** `~/.config/Claude/claude_desktop_config.json`
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

On Linux, for example:
```bash
mkdir -p ~/.config/Claude
nano ~/.config/Claude/claude_desktop_config.json
```

### 3. Add the Server

Edit the Claude Desktop config file:

```json
{
  "mcpServers": {
    "obsidian": {
      "command": "npx",
      "args": ["-y", "mcp-server-obsidian"],
      "env": {
        "OBSIDIAN_VAULT_PATH": "/absolute/path/to/your/vault",
        "OBSIDIAN_VAULT_NAME": "notes"
      }
    }
  }
}
```

**Key Points:**
- `OBSIDIAN_VAULT_PATH` is the folder that holds your notes (the one with the `.obsidian` folder inside). It may start with `~` for your home folder
- `OBSIDIAN_VAULT_NAME` is optional; it is the name Claude sees
- Add `"OBSIDIAN_READ_ONLY": "true"` if Claude should only read the vault
- The Claude config file is in your home directory, NOT in your vault

### 4. Alternative: A Configuration File

For more than one vault, or for any other option, describe the vaults in `~/.obsidian-mcp.json` instead:

```json
{
  "vaults": [
    {
      "name": "notes",
      "type": "local",
      "path": "~/Documents/Notes"
    }
  ]
}
```

The vault `path` may start with `~` for your home folder, or be relative to the config file. Add `"readOnly": true` to the vault if Claude should only read it.

Then leave the `env` block out of the Claude Desktop config:

```json
{
  "mcpServers": {
    "obsidian": {
      "command": "npx",
      "args": ["-y", "mcp-server-obsidian"]
    }
  }
}
```

To keep the file somewhere else, name it: `"args": ["-y", "mcp-server-obsidian", "--config", "/absolute/path/to/obsidian-mcp.json"]`. Environment variables are only used when no configuration file is found.

### 5. Restart Claude Desktop

After editing the config:

1. **Quit Claude Desktop completely** (not just close the window)
   - On Linux: `pkill -9 claude` or use your system tray to quit
2. **Restart Claude Desktop**
3. The MCP server will auto-start when Claude launches

### 6. Verify Connection

In Claude Desktop, you should see:

1. **MCP icon/indicator** showing the server is connected
2. **Available tools** - Claude will mention it has access to Obsidian tools
3. Try asking: **"What vaults do you have access to?"**

### 7. Test with a Simple Query

Try these prompts:

```
"Search my Obsidian vault for notes about projects"

"Show me vault statistics"

"List all tags in my vault"

"Create a new note called 'Test.md' with the content 'Hello World'"
```

---

## Troubleshooting

### Claude Desktop doesn't show the MCP server

**Check the logs:**
```bash
# Linux
tail -f ~/.config/Claude/logs/mcp*.log

# Or check Claude's developer console
# Menu: View > Toggle Developer Tools > Console tab
```

**Common issues:**
1. ❌ Claude Desktop cannot find `npx`, or finds a Node.js older than 22.13 (see below)
2. ❌ The vault path is wrong, or `obsidian-mcp.json` is not valid JSON (the log says which)
3. ❌ The Claude Desktop config file itself is not valid JSON (a missing comma is the usual cause)
4. ❌ Didn't restart Claude Desktop after config change

### Server starts but can't access vault

**Check:**
1. Ask Claude to call `list_vaults`: it shows every configured vault and, for one that could not be opened, why
2. Vault path is correct
3. Path exists: `ls -la ~/Documents/Notes`
4. You have read permissions: `ls -la ~/Documents/Notes/*.md`

**View server logs:**
The server logs go to stderr, which Claude Desktop captures. Check the developer console.

### Node version issues

Make sure you have Node.js 22.13+ installed:
```bash
node --version  # Should be v22.13.0 or higher
```

Claude Desktop does not read your shell profile, so a Node.js installed with a version manager such as nvm may not be found, or an older system Node.js may be picked up instead. Find the folder of the right one:

```bash
nvm use 22
dirname "$(which npx)"  # e.g. /Users/you/.nvm/versions/node/v22.x.x/bin
```

Then name `npx` by its full path and put that folder first in `PATH`, because `npx` itself runs on `node`:

```json
{
  "mcpServers": {
    "obsidian": {
      "command": "/absolute/path/to/.nvm/versions/node/v22.x.x/bin/npx",
      "args": ["-y", "mcp-server-obsidian"],
      "env": {
        "PATH": "/absolute/path/to/.nvm/versions/node/v22.x.x/bin:/usr/local/bin:/usr/bin:/bin",
        "OBSIDIAN_VAULT_PATH": "/absolute/path/to/your/vault"
      }
    }
  }
}
```

---

## Multiple Vaults Example

If you have multiple Obsidian vaults:

### ~/.obsidian-mcp.json
```json
{
  "vaults": [
    {
      "name": "personal",
      "type": "local",
      "path": "~/Documents/PersonalVault"
    },
    {
      "name": "work",
      "type": "local",
      "path": "~/Documents/WorkVault"
    }
  ]
}
```

### claude_desktop_config.json
```json
{
  "mcpServers": {
    "obsidian": {
      "command": "npx",
      "args": ["-y", "mcp-server-obsidian"]
    }
  }
}
```

Then in Claude, you can specify which vault:
```
"Search the 'work' vault for project notes"
"Create a note in the 'personal' vault"
```

---

## What You Can Do After Setup

Once connected, Claude will have access to these capabilities:

### 📝 Note Operations
- Read, create, update, delete notes
- Search by content, tags, folders
- Parse markdown and frontmatter

### 🔗 Knowledge Graph
- Analyze relationships between notes
- Find related notes
- Suggest potential links
- Identify orphan notes

### 📊 Analytics
- Vault statistics
- Tag usage analysis
- Link density

### 🎨 Canvas Support
- Read and create canvas files
- Add nodes and edges
- Visualize connections

### 📅 Periodic Notes
- Create daily/weekly/monthly/yearly notes
- Template support

### 🔍 Dataview-Style Queries
- SQL-like querying
- Filter by metadata
- Group and sort results

---

## Advanced: Global Installation

To install the command once instead of letting `npx` fetch it:

```bash
npm install -g mcp-server-obsidian
```

Then in Claude config:
```json
{
  "mcpServers": {
    "obsidian": {
      "command": "mcp-server-obsidian",
      "args": ["--config", "/absolute/path/to/obsidian-mcp.json"]
    }
  }
}
```

Update it with `npm install -g mcp-server-obsidian@latest`.

## Advanced: Running from Source

```bash
git clone https://github.com/bazylhorsey/mcp-server-obsidian.git
cd mcp-server-obsidian
npm install
npm run build
echo "$(pwd)/dist/index.js"
```

Use the path that the last command prints:

```json
{
  "mcpServers": {
    "obsidian": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server-obsidian/dist/index.js"]
    }
  }
}
```

Claude Desktop does not expand `~/` or `$HOME`, so the path has to be absolute. An `obsidian-mcp.json` in the project root, next to `dist/`, is found automatically.

---

## Need Help?

1. Check Claude Desktop developer console for errors
2. Test the server manually: `OBSIDIAN_VAULT_PATH=/path/to/your/vault npx -y mcp-server-obsidian` (it should print which vaults it opened and wait for input; Ctrl+C stops it)
3. Check file permissions on your vault folder
4. Make sure the paths in the Claude Desktop config are absolute, not relative
