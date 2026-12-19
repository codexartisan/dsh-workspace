// Invoke benign read-only e_mcp tools using the exact MCP client SDK and options DSH uses.
const { createRequire } = require('node:module');

const DSH_MCP_CLIENT_PKG =
  'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-mcp-client\\package.json';
const requireDsh = createRequire(DSH_MCP_CLIENT_PKG);
const { Client, StreamableHTTPClientTransport } = requireDsh('@modelcontextprotocol/client');

const url = process.argv[2] || 'http://127.0.0.1:19207/mcp';

async function main() {
  console.log(`[invoke] url=${url}`);
  const client = new Client(
    { name: 'dsh-mcp-client', version: '0.0.1' },
    {
      capabilities: {},
      versionNegotiation: { mode: 'auto' },
      listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: () => {} } },
    },
  );
  client.onerror = (error) => console.error('[client.onerror]', error?.message ?? error);
  client.onclose = () => console.error('[client.onclose]');
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: {} } });
  transport.onerror = (error) => console.error('[transport.onerror]', error?.message ?? error);
  transport.onclose = () => console.error('[transport.onclose]');

  try {
    await client.connect(transport, { timeout: 30000 });
    console.log('[invoke] CONNECTED server=' + JSON.stringify(client.getServerVersion()));

    const toolList = await client.listTools(undefined, { timeout: 15000 });
    console.log('[invoke] toolCount=' + toolList.tools.length);
    console.log('[invoke] toolNames=' + toolList.tools.map((t) => t.name).join(','));

    for (const [name, args] of [
      ['get_current_eide_info', {}],
      ['list_resources', { resource_type: 'all' }],
    ]) {
      console.log(`[invoke] CALL ${name} args=${JSON.stringify(args)}`);
      try {
        const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 20000 });
        console.log(`[invoke] RESULT ${name} isError=${result.isError === true}`);
        console.log(JSON.stringify(result, null, 2).slice(0, 8000));
      } catch (error) {
        console.log(`[invoke] TOOL_ERROR ${name}`);
        console.log(error?.stack ?? String(error));
        let cause = error?.cause;
        let depth = 1;
        while (cause) {
          console.log(`[invoke] cause${depth}=` + (cause?.stack ?? String(cause)));
          cause = cause?.cause;
          depth += 1;
        }
      }
    }
  } catch (error) {
    console.log('[invoke] CONNECT_FAILED');
    console.log(error?.stack ?? String(error));
    process.exitCode = 1;
  } finally {
    try { await client.close(); console.log('[invoke] closed'); } catch (error) { console.log('[invoke] close failed: ' + (error?.stack || error)); }
  }
}

main().then(() => process.exit(process.exitCode ?? 0), (error) => { console.error('[invoke] FATAL', error); process.exit(2); });
