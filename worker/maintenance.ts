import { cleanup, dueCount } from "./transfers.ts";

// The scheduled task can only act on expired records. It never receives a
// filename, an invite, or a way to choose individual files for removal.
const tools = [
  {name: "remove_expired_transfers", description: "Delete a batch of expired Parcel files and report counts."},
  {name: "count_expired_transfers", description: "Count expired Parcel transfers awaiting removal."},
].map(tool => ({ ...tool, inputSchema: {type: "object", properties: {}, additionalProperties: false} }));

export async function maintenance(request: Request, env: Cloudflare.Env) {
  if (request.method !== "POST") return new Response(null, {status: 405});
  const message = await request.json<{id: string | number, method: string, params?: {name?: string}}>();
  const response = {jsonrpc: "2.0", id: message.id};
  function result(value: unknown) {
    return Response.json({...response, result: value});
  }
  if (message.method === "server/discover") {
    return result({supportedVersions: ["2026-07-28"], capabilities: {tools: {}}});
  }
  if (message.method === "initialize") {
    return result({protocolVersion: "2025-06-18", capabilities: {tools: {}}, serverInfo: {name: "Parcel", version: "1.0.0"}});
  }
  if (message.method.startsWith("notifications/")) return new Response(null, {status: 202});
  if (message.method === "tools/list") return result({tools});
  if (message.method === "tools/call" && tools.some(t => t.name === message.params?.name)) {
    try {
      const counts = message.params?.name === "remove_expired_transfers"
        ? await cleanup(env) : {remaining: await dueCount(env)};
      return result({content: [{type: "text", text: JSON.stringify(counts)}]});
    } catch {
      return result({isError: true, content: [{type: "text", text: "Unable to check overdue transfers."}]});
    }
  }
  return Response.json({...response, error: {code: -32601, message: "Unknown method"}});
}
