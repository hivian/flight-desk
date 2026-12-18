import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { expect } from 'vitest';
import { z } from 'zod';

// The desk's tools for Hermes, called in the tests as the MCP server would: each argument parsed by the tool's own
// schema (its defaults applied), against a desk that is a few arrays and spies. Nothing here opens a listener.
type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
type Registered = { config: { inputSchema?: Record<string, z.ZodType> }; handler: Handler };

export function fakeServer() {
  const tools = new Map<string, Registered>();
  const server = { registerTool: (name: string, config: Registered['config'], handler: Handler) => tools.set(name, { config, handler }) } as unknown as McpServer;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const tool = tools.get(name)!;
    const parsed = tool.config.inputSchema ? z.object(tool.config.inputSchema).parse(args) : {};
    const result = await tool.handler(parsed);
    const body = JSON.parse(result.content[0]!.text) as Record<string, unknown>;
    return result.isError ? { error: body.error as string } : body;
  };
  // What the schema itself refuses, before the handler runs.
  const rejects = (name: string, args: Record<string, unknown>) => expect(() => z.object(tools.get(name)!.config.inputSchema!).parse(args)).toThrow();
  return { server, tools, call, rejects };
}
