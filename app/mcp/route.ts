import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { DbNotConfiguredError, getDb } from "../../lib/db/client";
import { authenticateBearer, extractBearerToken } from "../../lib/mcp/auth";
import { buildMcpServer } from "../../lib/mcp/server";

/**
 * PLAN §5: remote MCP endpoint at POST /mcp (stateless Streamable HTTP).
 * Auth: Authorization: Bearer <token> → SHA-256 → api_tokens (not expired) → user + profile.
 * GET and DELETE return 405 because there are no sessions or server-push streams.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonResponse(
  body: unknown,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function unauthorized(): Response {
  return jsonResponse(
    { error: "unauthorized", message: "A valid bearer token is required." },
    401,
    { "www-authenticate": "Bearer" },
  );
}

function methodNotAllowed(): Response {
  return jsonResponse(
    { error: "method_not_allowed", message: "Use POST for MCP requests." },
    405,
    { allow: "POST" },
  );
}

export async function POST(request: Request): Promise<Response> {
  const header = request.headers.get("authorization");
  if (!extractBearerToken(header)) return unauthorized();

  try {
    const db = getDb();
    const auth = await authenticateBearer(db, header);
    if (!auth) return unauthorized();

    const server = buildMcpServer({ db, ...auth });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);
    return await transport.handleRequest(request);
  } catch (error) {
    if (error instanceof DbNotConfiguredError) {
      return jsonResponse(
        { error: "database_not_configured", message: "The database is not configured." },
        503,
      );
    }
    console.error("MCP request failed:", error);
    return jsonResponse({ error: "internal_error", message: "Something went wrong." }, 500);
  }
}

export function GET(): Response {
  return methodNotAllowed();
}

export function DELETE(): Response {
  return methodNotAllowed();
}
