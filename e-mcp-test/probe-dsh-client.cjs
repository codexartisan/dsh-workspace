// Probe the e_mcp server using the exact MCP client SDK version and options DSH uses.
const { createRequire } = require('node:module');

const DSH_MCP_CLIENT_PKG =
  'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-mcp-client\\package.json';
const requireDsh = createRequire(DSH_MCP_CLIENT_PKG);
const { Client, StreamableHTTPClientTransport } = requireDsh('@modelcontextprotocol/client');

const url = process.argv[2] || 'http://127.0.0.1:19207/mcp';
const sdkPkgPath = requireDsh.resolve('@modelcontextprotocol/client');
const sdkPkg = require('node:fs').readFileSync(sdkPkgPath.replace(/dist[\\/]index\.cjs$/, 'package.json'), 'utf8');

async function main() {
  console.log(`[probe] SDK=${JSON.parse(sdkPkg).version} url=${url}`);
  const client = new Client(
    { name: 'dsh-mcp-client', version: '0.0.1' },
    {
      capabilities: {},
      versionNegotiation: { mode: 'auto' },
      listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: () => {} } },
    },
  );
  client.onerror = (error) => console.error('[client.onerror]', error);
  client.onclose = () => console.error('[client.onclose]');
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: {} } });
  transport.onerror = (error) => console.error('[transport.onerror]', error);
  transport.onclose = () => console.error('[transport.onclose]');

  try {
    await client.connect(transport, { timeout: 30000 });
    console.log('[probe] CONNECTED');
    console.log('[probe] serverVersion=' + JSON.stringify(client.getServerVersion()));
    console.log('[probe] capabilities=' + JSON.stringify(client.getServerCapabilities()));
    console.log('[probe] instructionsLength=' + (client.getInstructions()?.length ?? 0));
    console.log('[probe] instructionsHead=' + JSON.stringify((client.getInstructions() ?? '').slice(0, 200)));
    const tools = await client.listTools(undefined, { timeout: 15000 });
    console.log('[probe] TOOLS ' + JSON.stringify(tools, null, 2).slice(0, 12000));
    try {
      const resources = await client.listResources(undefined, { timeout: 15000 });
      console.log('[probe] RESOURCES ' + JSON.stringify(resources).slice(0, 4000));
    } catch (error) {
      console.log('[probe] listResources error: ' + (error?.stack || error));
    }
  } catch (error) {
    console.log('[probe] CONNECT_FAILED');
    console.log('[probe] name=' + (error?.name ?? ''));
    console.log('[probe] message=' + (error?.message ?? String(error)));
    console.log('[probe] stack=' + (error?.stack ?? ''));
    let cause = error?.cause;
    let depth = 1;
    while (cause) {
      console.log(`[probe] cause${depth}.name=${cause?.name ?? ''}`);
      console.log(`[probe] cause${depth}.message=${cause?.message ?? String(cause)}`);
      console.log(`[probe] cause${depth}.stack=${cause?.stack ?? ''}`);
      cause = cause?.cause;
      depth += 1;
    }
    process.exitCode = 1;
  } finally {
    try {
      await client.close();
      console.log('[probe] closed');
    } catch (error) {
      console.log('[probe] close failed: ' + (error?.stack || error));
    }
  }
}

main().then(() => process.exit(process.exitCode ?? 0), (error) => {
  console.error('[probe] FATAL', error);
  process.exit(2);
});
