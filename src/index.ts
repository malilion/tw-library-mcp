#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readPreferredBranches } from "./catalog.js";
import { createBackends, createServer } from "./server.js";

const server = createServer(createBackends(), {
  ntpcBranches: readPreferredBranches(process.env.NTPC_PREFERRED_BRANCHES),
  nlpiBranches: readPreferredBranches(process.env.NLPI_PREFERRED_BRANCHES),
});

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
});
