#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { VeritasClient } from "./client.js";
import { registerPrivateTools } from "./tools-private.js";

/**
 * PRIVATE MCP server — parent/master/admin tools only.
 * Requires VERITAS_PARENT_TOKEN and/or VERITAS_MASTER_TOKEN.
 * Not part of the public MCP surface.
 */
const client = new VeritasClient();
const server = new McpServer({ name: "veritas50-mcp-private", version: "0.1.0" });
registerPrivateTools(server, client);

const transport = new StdioServerTransport();
await server.connect(transport);
