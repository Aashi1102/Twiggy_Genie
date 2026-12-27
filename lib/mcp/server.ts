import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Db } from "../db/client";
import type { McpAuth } from "./auth";
import { registerTwiggyTools } from "./tools";

export type McpContext = McpAuth & { db: Db };

export const MCP_SERVER_INFO = { name: "twiggy-genie", version: "0.1.0" } as const;

/** Build one MCP server bound to one authenticated user. Stateless: a new one per request. */
export function buildMcpServer(context: McpContext): McpServer {
  const server = new McpServer({ ...MCP_SERVER_INFO });
  registerTwiggyTools(server, context);
  return server;
}
