# DSH Workspace

Personal workspace for [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) plugins and tooling.

## Contents

| Directory | Description |
|---|---|
| `dsh-plugins/dsh-auto-approve` | Auto-approve whitelisted tool approvals and Computer Use application-access prompts, with JSONL logging. |
| `dsh-plugins/dsh-prompt-enhancer` | Context-aware prompt enhancement for the DSH composer. |
| `dsh-plugins/dsh-screenshot` | Screenshot capture and annotation for the DSH composer. |
| `session-rewind` | Conversation rewind: forks the prefix before a user message into a `rewind` child session. |
| `tools/` | Small helper scripts used while developing against DSH. |
| `e-mcp-test/` | MCP client probing utilities. |
| `cscan/scan.ps1` | Read-only disk usage scanner. |

## Plugins

Each plugin under `dsh-plugins/` is a self-contained bundle:

```
dsh-plugins/<name>/
├── package.json        # bundle manifest (dsh.bundle.patch)
├── cordis.patch.yml    # Cordis insert entry
├── index.js            # host half
├── client.js           # optional web client half
└── docs/               # plugin detail page
```

Install a plugin into a DSH profile from this workspace:

```powershell
# from a DSH session, ask the agent to install the bundle, or:
dsh plugin install file:E:\path\to\workspace\dsh-plugins\dsh-auto-approve
```

> Note: installing with `file:` copies the package into the profile. After
> editing the workspace source, re-sync the copy or install with `link:` so
> changes take effect.

## License

MIT
