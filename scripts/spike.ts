/**
 * Step 0 spike: check that the pinned SDK versions fit together before building on them.
 *  - MCP server + client in memory (zod v4 schemas, registerTool, callTool)
 *  - AI SDK tool() with a zod input schema
 *  - Web Standard MCP transport class is available for app/mcp/route.ts
 *  - Optional live LLM call when GOOGLE_GENERATIVE_AI_API_KEY is set
 *
 *   npm run spike
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { generateText, stepCountIs, tool } from "ai";
import { google } from "@ai-sdk/google";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

const PACKAGES = [
  "next",
  "react",
  "ai",
  "@ai-sdk/google",
  "@ai-sdk/groq",
  "@modelcontextprotocol/sdk",
  "zod",
  "drizzle-orm",
  "drizzle-kit",
  "typescript",
];

function versionOf(name: string): string {
  try {
    const file = path.join(process.cwd(), "node_modules", name, "package.json");
    return (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version;
  } catch {
    return "not installed";
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function main(): Promise<void> {
  console.log("Node", process.version);
  for (const name of PACKAGES) console.log(`  ${name.padEnd(32)} ${versionOf(name)}`);

  assert(Number(process.versions.node.split(".")[0]) >= 22, "Node 22 or newer is required.");

  // 1. AI SDK tool definition with zod v4.
  const echoTool = tool({
    description: "Echo text back.",
    inputSchema: z.object({ text: z.string() }),
    execute: async ({ text }) => ({ echoed: text }),
  });
  assert("inputSchema" in echoTool, "AI SDK tool() did not accept a zod inputSchema.");
  assert(typeof stepCountIs === "function", "stepCountIs export is missing from the ai package.");
  assert(typeof stepCountIs(6) === "function", "stepCountIs(6) did not return a stop condition.");
  console.log("AI SDK tool() + zod v4: OK");

  // 2. Web Standard Streamable HTTP transport exists for the Next route handler.
  assert(
    typeof WebStandardStreamableHTTPServerTransport === "function",
    "WebStandardStreamableHTTPServerTransport is missing.",
  );
  console.log("MCP web-standard transport: OK");

  // 3. MCP server + client over the in-memory transport.
  const server = new McpServer({ name: "twiggy-spike", version: "0.0.1" });
  server.registerTool(
    "echo",
    { description: "Echo text.", inputSchema: { text: z.string() } },
    async ({ text }) => ({ content: [{ type: "text", text: `echo:${text}` }] }),
  );

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "twiggy-spike-client", version: "0.0.1" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const listed = await client.listTools();
  assert(
    listed.tools.some((t) => t.name === "echo"),
    "MCP tools/list did not include the echo tool.",
  );
  const result = await client.callTool({ name: "echo", arguments: { text: "hello" } });
  const content = result.content as Array<{ type: string; text?: string }>;
  assert(
    content[0]?.type === "text" && content[0]?.text === "echo:hello",
    "MCP tools/call returned an unexpected result.",
  );
  await client.close();
  console.log("MCP server + client (zod v4, in memory): OK");

  // 4. Optional live LLM check. Skipped when no key is present.
  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    const modelId = process.env.LLM_MODEL ?? "gemini-2.5-flash";
    const { text } = await generateText({
      model: google(modelId),
      prompt: "Reply with the single word: ok",
    });
    console.log(`LLM call (${modelId}): OK -> ${JSON.stringify(text.trim().slice(0, 40))}`);
  } else {
    console.log("LLM call: skipped (GOOGLE_GENERATIVE_AI_API_KEY is not set)");
  }
  console.log(
    `Groq fallback key: ${process.env.GROQ_API_KEY ? "set" : "not set"}. Spike passed.`,
  );
}

main().catch((error) => {
  console.error("Spike failed:", error);
  process.exit(1);
});
