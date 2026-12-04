import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { executePgaDocumentation } from "./src/tools/pgaDocumentationTools";

const dataDirectory = process.env.PGA_DOCS_DATA_DIR;
if (!dataDirectory || !path.isAbsolute(dataDirectory)) {
  throw new Error("PGA_DOCS_DATA_DIR must identify an absolute private deployment directory.");
}
const port = Number(process.env.PGA_DOCS_MCP_PORT ?? 3073);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PGA_DOCS_MCP_PORT.");
const configPath = path.join(dataDirectory, "pga-documentation.json");
process.env.PGA_DOCS_SETTINGS = configPath;
const { organizationId } = JSON.parse(readFileSync(configPath, "utf8"));
const token = readFileSync(path.join(dataDirectory, "mcp-token"), "utf8").trim();
if (!token) throw new Error("The MCP deployment token is empty.");
const tools = JSON.parse(readFileSync(path.join(dataDirectory, "workspace.json"), "utf8")).tools;
const byKind = new Map<string, any>(tools.map((tool:any) => [tool.configuration.kind,tool]));
const server = createServer(async (req, res) => {
  const send = (status:number, data?:unknown) => {
    res.writeHead(status,{"Content-Type":"application/json"});
    res.end(data === undefined ? undefined : JSON.stringify(data));
  };
  if (req.url !== "/mcp" || req.method !== "POST") return send(404);
  const authorization = Buffer.from(req.headers.authorization ?? "");
  const expected = Buffer.from("Bearer " + token);
  if (!token || authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) return send(401);
  let id:unknown;
  const abort = new AbortController();
  res.on("close",()=>{ if(!res.writableEnded) abort.abort(); });
  try {
    let length=0;
    const pieces:Buffer[]=[];
    for await(const piece of req) {
      length+=piece.length;
      if(length>480_000) return send(413);
      pieces.push(piece);
    }
    const message = JSON.parse(Buffer.concat(pieces).toString("utf8"));
    id=message.id;
    if (message.method==="initialize") return send(200,{jsonrpc:"2.0",id,result:{protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"local-documentation",version:"1"}}});
    if (message.method==="notifications/initialized") return send(202);
    if (message.method==="tools/list") return send(200,{jsonrpc:"2.0",id,result:{tools:[...byKind].map(([name,tool])=>({name,description:tool.description,inputSchema:tool.inputSchema}))}});
    if (message.method!=="tools/call") return send(200,{jsonrpc:"2.0",id,error:{code:-32601,message:"Method not supported."}});
    const params=message.params;
    const resource=byKind.get(params?.name);
    const context=params?._meta?.["studio.dev/run"];
    if(!resource || context?.tenantId!==organizationId || context?.toolId!==resource.id ||
       typeof context.runId!=="string" || !/^run-[a-z0-9-]+$/.test(context.runId)) return send(403);
    const result=await executePgaDocumentation({tool:resource,input:params.arguments,signal:abort.signal,runId:context.runId,
      credentialPrincipal:{tenantId:organizationId},agentId:context.agentId,idempotencyKey:context.idempotencyKey,approvalGranted:true});
    send(200,{jsonrpc:"2.0",id,result:{content:[],structuredContent:result}});
  } catch(error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : "Tool execution failed.";
    console.error(message);
    if (!res.headersSent) send(200,{jsonrpc:"2.0",id,result:{content:[{type:"text",text:message}],isError:true}});
  }
});
server.listen(port,"127.0.0.1",()=>console.log("Private MCP adapter ready on loopback."));
