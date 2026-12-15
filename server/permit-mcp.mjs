// Minimal stdio MCP server exposing one tool, `approve`, used as Claude Code's --permission-prompt-tool.
// Each permission request is forwarded to the Helm server and held until a person answers it in the UI.
import readline from 'node:readline';
const API = process.env.HELM_API, SID = process.env.HELM_SESSION;
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const tool = { name: 'approve', description: 'Ask the Helm user to allow or deny a tool call.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } };

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'helm', version: '0.2' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [tool] } });
  if (m.method === 'tools/call') {
    const a = m.params?.arguments || {};
    let out;
    try {
      const r = await fetch(`${API}/api/permits`, { method: 'POST', body: JSON.stringify({ sid: SID, tool: a.tool_name, input: a.input, toolUseId: a.tool_use_id }) });
      const d = await r.json();
      out = d.allow ? { behavior: 'allow', updatedInput: a.input } : { behavior: 'deny', message: d.message || 'Denied by the user in Helm.' };
    } catch (e) { out = { behavior: 'deny', message: `Helm could not be reached for approval: ${e.message}` }; }
    return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } });
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} });
});
