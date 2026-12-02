This loopback MCP service provides the operations used by PGA Documentation
Reconciliation. The application stores agent settings in Studio. Keep this
service's deployment data in a separate private, backed-up directory.

Set `PGA_DOCS_DATA_DIR` to the absolute deployment data directory before running
`pnpm --filter server pga-docs:mcp`. The directory contains the existing
`pga-documentation.json`, `workspace.json` (tool registry), and `mcp-token`.
Preserve `documentation-audit/` when moving an existing deployment. Keep the
token and deployment data outside Git. Repository roots, the embedding index,
and the documentation destination in the configuration must remain available.
The retrieval adapter is shipped beside the service code.

The server binds to loopback on port `3073` by default. Set
`PGA_DOCS_MCP_PORT` to stage a second instance, and verify authenticated
`initialize` and `tools/list` requests before switching the execution
server's MCP endpoint. Start the new service under the deployment's normal
process supervisor. Configure the agents through the Studio Backend tab and
provision the selected provider's credentials on the execution server.
