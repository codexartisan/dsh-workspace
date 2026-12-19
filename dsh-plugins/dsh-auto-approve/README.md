# @local/dsh-auto-approve

自动批准白名单内的工具授权请求（含 Computer Use 操作），其余请求保持原有人工确认流程。每次决策写入日志。

## 工作原理

DSH 的所有工具授权都会经过宿主端 `approval/request` 事件（waterfall）。插件在该事件上注册监听：

- 请求的工具命中白名单 → 立即返回 `allowed-once`，不弹窗、不等超时；
- 未命中（或插件停用、会话在拒绝名单里）→ 调用 `next()`，走原有确认流程。

配置文件每次决策时都重新读取（按 mtime 缓存），改完 `config.json` 保存即生效，无需重启 DSH。

## 目录结构

```
dsh-auto-approve/
├── package.json        # 插件清单（bundle patch 声明）
├── cordis.patch.yml    # Cordis 插入项
├── index.js            # 宿主端逻辑（事件监听 + 白名单 + 日志）
├── config.json         # 运行时配置（可随时改）
├── README.md
└── logs/               # 运行后自动生成
    └── auto-approve.log  # JSON Lines，5MB 自动轮转 .1
```

## 安装与启用

在 DSH 的插件管理里安装本地目录 `dsh-plugins/dsh-auto-approve`（或由会话内执行安装），启用后生效。可用 `plugin_manager` 工具的 `set_plugin` 开关启停。

## 配置（config.json）

```jsonc
{
  "enabled": true,          // 总开关
  "mode": "all",            // "all" 用 tools/toolPrefixes 白名单；"custom" 用 modeRules
  "tools": ["cua_run_code"],        // 精确工具名
  "toolPrefixes": [],               // 前缀匹配，如 ["cua_"]
  "modeRules": [                    // mode=custom 时逐条匹配
    {
      "toolName": "cua_run_code",   // 或 "toolPrefix": "cua_"
      "reasonRegExp": "screenshot", // 可选：reason 需匹配该正则
      "note": "截图放行"             // 可选：写进日志的备注
    }
  ],
  "sessionDenyPrefixes": [],        // 这些前缀开头的会话永不自动批准
  "logDecision": "all"              // all=全记 / approved=只记批准 / none=不记
}
```

安全默认：白名单外、无法识别的请求一律不自动批准；配置文件损坏时回落到默认（只放行 `cua_run_code`），绝不放宽；`reasonRegExp` 非法视为不匹配。

## 日志

`logs/auto-approve.log` 每行一个 JSON：

```json
{"time":"2026-12-19T10:00:00.000Z","event":"auto-approve","decision":"approved","tool":"cua_run_code","sessionId":"...","reason":"...","rule":"tools"}
{"time":"...","event":"passthrough","decision":"manual","tool":"write","note":"no rule matched"}
```

## 与 Computer Use 流程的对接

Computer Use 的每次操作（`cua_run_code` 等）在提交前都会发出授权请求；默认配置已把 `cua_run_code` 加入白名单，操作会在请求出现的瞬间被放行。若还想放行其他工具（如 `pwsh`、`write`），把工具名加进 `tools` 或用 `toolPrefixes` 即可。
