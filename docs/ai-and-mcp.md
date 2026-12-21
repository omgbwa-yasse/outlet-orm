# AI and MCP

The AI layer covers two areas: general LLM integration and ORM-oriented automation.

### Public AI exports

- `AIManager` and its alias `Ai`
- `AIFacade`
- `TextBuilder`
- contracts: `ChatProviderContract`, `EmbeddingsProviderContract`, `ImageProviderContract`, `AudioProviderContract`, `ModelsProviderContract`, `ToolContract`
- providers: `OpenAIProvider`, `OllamaProvider`, `OllamaTurboProvider`, `ClaudeProvider`, `GeminiProvider`, `GrokProvider`, `MistralProvider`, `OnnProvider`, `CustomOpenAIProvider`
- support: `StreamChunk`, `Message`, `Document`, `ProviderError`, `ToolRegistry`, `ToolChatRunner`, `SystemInfoTool`
- domain components: `AIQueryBuilder`, `AISeeder`, `AIQueryOptimizer`, `AIPromptEnhancer`
- historical / utility components: `MCPServer`, `AISafetyGuardrails`, `PromptGenerator`

### What the AI layer can do

- chat and text generation across multiple providers
- normalization for chat / embeddings / images / audio
- tool calling
- JSON schema validation
- protection for AI-related files and payloads
- NL->SQL through `AIQueryBuilder`
- SQL optimization suggestions through `AIQueryOptimizer`
- realistic data generation through `AISeeder`
- schema / model / migration generation through `AIPromptEnhancer`
- initial project / blueprint generation through `PromptGenerator`

Reference suites:

- [tests/AI.test.js](../tests/AI.test.js)
- [tests/AiBridge.test.js](../tests/AiBridge.test.js)

### MCP Server

`outlet-mcp` starts the MCP server on stdio.

Options:

- `--project`, `-p <path>`
- `--no-safety`

Tools exposed by default in [src/AI/MCPServer.js](../src/AI/MCPServer.js):

- `migrate_status`
- `migrate_run`
- `migrate_rollback`
- `migrate_reset`
- `migrate_make`
- `seed_run`
- `schema_introspect`
- `query_execute`
- `model_list`
- `backup_create`
- `backup_restore`
- `ai_query`
- `query_optimize`

Destructive actions are protected by consent guardrails when safety is enabled.

Security: destructive MCP tools require `OUTLET_AI_CONSENT_TOKEN` or the exact confirmation phrase. Do not disable `safetyGuardrails` against production.

---

[← Documentation index](README.md)
