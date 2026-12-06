/** Spawns the Latent MCP server over stdio and calls its tools the way an agent would. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "latent-smoke", version: "0.1.0" });
await client.connect(new StdioClientTransport({ command: "npx", args: ["tsx", "src/mcp.ts"], env: { ...process.env } as Record<string, string> }));
const { tools } = await client.listTools();
console.log("tools:", tools.map((t) => t.name).join(", "));
for (const [name, args] of [["latent_book", { size: "5" }], ["latent_plan_buy", { amount: "4", maxPrice: "3100" }]] as const) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text: string }[])[0].text;
  console.log(`${name} ->`, JSON.stringify(JSON.parse(text)).slice(0, 400));
}
await client.close();
