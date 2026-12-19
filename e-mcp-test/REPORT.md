# e_mcp MCP 接入与实测记录

- 时间：2026-12-16 20:26 – 21:09（Asia/Shanghai）
- DSH 版本：0.3.0-rc.2（Desktop profile：`C:\Users\Administrator\.dsh\profiles\desktop`）
- MCP 客户端 SDK：`@modelcontextprotocol/client` 2.2.0（与 DSH 的 `@deepseek-ai/dsh-mcp-client` 使用同一版本和参数）
- 服务端：AutoLinker Local MCP，网关 `http://127.0.0.1:19207/mcp`，后端 `http://127.0.0.1:19208/mcp`，进程 `e.exe` PID 10100
- 配置文件：`C:\Users\Administrator\.dsh\profiles\desktop\cordis.patch.yml`

## 1. 初始现象

用户删除 e_mcp 配置前，DSH 侧资源请求返回断线错误；删除配置后运行时的 MCP 服务器列表只剩 `EPL_Studio`。e 端 IDE 进程与 AutoLinker MCP 网关本身一直在线。

| 步骤 | 预期结果 | 实际结果 |
|---|---|---|
| 1. DSH 调用 `list_mcp_resources(server="e_mcp")` | 返回资源列表，或至少不报断线 | ❌ `Error: mcp-client(e_mcp): server is disconnected` |
| 2. DSH 调用 `list_mcp_resource_templates(server="e_mcp")` | 返回模板列表 | ❌ `Error: mcp-client(e_mcp): server is disconnected` |
| 3. 检查 DSH 工具列表是否有 `mcp__e_mcp__*` | 连接正常时应有 31 个 | ❌ 无 |
| 4. 检查 `127.0.0.1:19207` | 端口在监听 | ✅ TCP 可连接，`e.exe` PID 10100 监听 19207/19208 |
| 5. HTTP `GET http://127.0.0.1:19207/mcp` | 返回服务状态 | ✅ 200，`service: AutoLinker Local MCP`、`gateway_owner: true` |
| 6. HTTP POST `initialize`（`protocolVersion: 2025-06-18`） | 协商成功 | ✅ 200，`serverInfo.name: AutoLinker Local MCP`，响应协议版本 `2025-11-25` |
| 7. 使用 DSH 同款 SDK、同参数独立连接 | 连接成功并可列工具 | ✅ 连接成功，`capabilities.tools.listChanged=false`，服务说明 7534 字符，列出 **31** 个工具 |
| 8. 通过该独立连接实际调用 `get_current_eide_info` | 返回当前工程信息 | ✅ `ok: true`，`source_open: true`，工程 `E:\Desktop\挖宝\202551127\互通_挖宝.e`，当前页 `窗口_登录` |
| 9. 通过该独立连接实际调用 `list_resources({"resource_type":"all"})` | 返回资源列表 | ❌ 服务端返回 `isError: true`，错误见第 3.2 节 |

结论：初始故障点是 **DSH 进程内部的 e_mcp 客户端连接状态**，不是 e 端 MCP 服务不可用。DSH 的 MCP 客户端在连续失败达到默认上限（10 次，退避 0.5s→30s）后会永久停止重试，直到该行重载或 `mcpManager.restart`。

## 2. 重新配置与验证

在 `cordis.patch.yml` 中重新加入 e_mcp 服务器行（不重启 DSH 宿主）：

```yaml
- insert:
    - id: mcp-server-e_mcp
      name: "@deepseek-ai/dsh-mcp-manager/server"
      config:
        serverName: e_mcp
        transport: streamable-http
        url: http://127.0.0.1:19207/mcp
        headers: {}
```

保存后等待约 3 秒，DSH 配置热加载生效。验证结果：

| 验证项 | 预期结果 | 实际结果 |
|---|---|---|
| `Config.listConfigs` 是否加载该行 | 出现 `include:mcp-server-e_mcp` | ✅ 出现，与 `include:mcp-server-EPL_Studio` 并列 |
| DSH 运行时 MCP 服务器列表 | 包含 `e_mcp` | ✅ 包含 `EPL_Studio`、`e_mcp`，并注入 AutoLinker 服务说明 |
| DSH 工具注册表 `Tool.listTools` | 出现 31 个 `mcp__e_mcp__*` | ✅ 共 31 个（清单见第 4 节） |
| DSH 直接调用 `mcp__e_mcp__get_current_eide_info` | 返回当前 IDE/工程信息 | ✅ `ok: true`，`source_open: true`，`process_id: 10100`，工程与当前页同上 |
| DSH 调用 `list_mcp_resources(server="e_mcp")` | 不再断线；e_mcp 未声明 resources，应为空 | ✅ 返回 `MCP server: e_mcp {"resources":[]}` |

至此次配置完成，DSH 已直连 e_mcp，工具已注册，真实工具调用成功。

## 3. 错误详情与复现方式

### 3.1 DSH 断线错误（已通过重载配置消除）

复现方式：在 DSH 中调用

```
list_mcp_resources(server="e_mcp")
list_mcp_resource_templates(server="e_mcp")
```

完整错误信息：

```
Error: mcp-client(e_mcp): server is disconnected
```

同一错误在连接建立前也出现在 EPL_Studio（`http://127.0.0.1:47610/mcp`，该端口当时未监听）。

### 3.2 e_mcp 工具 `list_resources` 报错（服务端问题，仍存在）

复现方式：连接 `http://127.0.0.1:19207/mcp` 后调用工具 `list_resources`，参数：

```json
{"resource_type":"all"}
```

完整返回（`isError: true`）：

```json
{
  "content": [
    {
      "type": "text",
      "text": "{\"error\":\"invalid binary resource payload\",\"error_details\":{\"available_size_bytes\":20,\"declared_size_bytes\":16,\"flags\":4,\"name\":\"EVM结束\",\"record_size_bytes\":35,\"resource_id\":671377512,\"resource_type\":\"picture\"},\"ok\":false,\"saved_to_disk\":false,\"stage\":\"read_resources\"}"
    }
  ],
  "structuredContent": {
    "error": "invalid binary resource payload",
    "error_details": {
      "available_size_bytes": 20,
      "declared_size_bytes": 16,
      "flags": 4,
      "name": "EVM结束",
      "record_size_bytes": 35,
      "resource_id": 671377512,
      "resource_type": "picture"
    },
    "ok": false,
    "saved_to_disk": false,
    "stage": "read_resources"
  },
  "isError": true
}
```

这是当前工程 `互通_挖宝.e` 的图片资源 `EVM结束` 二进制记录长度不一致导致的，与 DSH 接入无关；`get_current_eide_info` 等其它工具正常。

### 3.3 辅助发现

- DSH 宿主启动时间：2026-12-16 20:11:34；e.exe 在 20:34:25 重启并更换 PID。推断连接状态是在期间失败并耗尽重连预算的。
- EPL_Studio 端口 `127.0.0.1:47610` 当时拒绝连接，与 e_mcp 无关。

## 4. 已注册的 31 个工具

```
mcp__e_mcp__list_resources
mcp__e_mcp__add_resource
mcp__e_mcp__delete_resource
mcp__e_mcp__refresh_workspace_mirror
mcp__e_mcp__e_packager
mcp__e_mcp__list_files
mcp__e_mcp__search_code
mcp__e_mcp__read_file
mcp__e_mcp__read_files
mcp__e_mcp__read_code_item
mcp__e_mcp__read_real_file
mcp__e_mcp__edit_file
mcp__e_mcp__multi_edit_file
mcp__e_mcp__write_file
mcp__e_mcp__write_window
mcp__e_mcp__diff_file
mcp__e_mcp__restore_file_snapshot
mcp__e_mcp__add_new_file
mcp__e_mcp__delete_file
mcp__e_mcp__get_current_page_info
mcp__e_mcp__get_current_eide_info
mcp__e_mcp__list_imported_modules
mcp__e_mcp__add_module_to_project
mcp__e_mcp__remove_module_from_project
mcp__e_mcp__save_project
mcp__e_mcp__compile_with_output_path
mcp__e_mcp__search_web
mcp__e_mcp__fetch_url
mcp__e_mcp__extract_web_document
mcp__e_mcp__list_instances
mcp__e_mcp__select_instance
```

## 5. 测试脚本

- `probe-dsh-client.cjs`：使用 DSH 同款 SDK/参数连接并列出工具。
- `invoke-tools.cjs`：使用 DSH 同款 SDK/参数实际调用 `get_current_eide_info` 与 `list_resources`。
