/** The agent SDK reports Whale's own tools under its MCP server name. */
const WHALE_TOOL_PREFIX = 'mcp__whale__'

export function displayToolName(name: string): string {
  return name.startsWith(WHALE_TOOL_PREFIX) ? name.slice(WHALE_TOOL_PREFIX.length) : name
}

/**
 * The arguments to show on an approval card. Core's summary starts with the tool name, which
 * the card already shows as its title, so it is not repeated here.
 */
export function approvalBody(toolName: string, summary: string): string {
  const prefix = `${toolName}: `
  return summary.startsWith(prefix) ? summary.slice(prefix.length) : summary
}
