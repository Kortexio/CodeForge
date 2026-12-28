# Privacy policy

CodeForge does not require an account. Kortexio does not operate a CodeForge cloud that stores your code, chats, or model keys.

This program transfers information to other networked systems only when you, or a tool you allowed, request that transfer, or when the product checks GitHub for a newer release.

## Data that stays on your machine

- Settings, sessions, traces, protocol counters, and model profiles live under `~/.CodeForge/` (or `CODEFORGE_HOME`).
- Workspace memory, rules, and canvas artifacts live under `.CodeForge/` in the open folder.
- API keys go to the editor SecretStorage on this machine.

Protocol telemetry (tool-call counts, repair events, and similar harness counters) is written locally. It is not sent to Kortexio.

## Network requests

| When | Where | What is sent |
|---|---|---|
| Startup, unless `codeforge.update.checkOnStartup` is off | GitHub Releases API (`api.github.com` by default) | A request for the latest release tag. User-Agent: `CodeForge`. |
| You configure a model server and run chat, Agent, tab completion, inline edit, or calibration | The endpoint you set (local llama.cpp, Ollama, LM Studio, vLLM, or a cloud API) | The prompt, selected context, and tool results needed for that request. The provider’s own privacy policy applies. |
| The agent uses `web_search` or `web_fetch` | DuckDuckGo, or the URL the tool opens | The search query or the requested URL. |
| You add an MCP server | That server | The MCP traffic for the tools you enable. |
| You grant the browser or desktop tools | The pages or apps those tools open | The actions of that turn. |
| You set an embeddings or image-generation endpoint | That endpoint | The text or prompt for that request. |
| Playwright Chromium is missing from the install | The Playwright download host | A browser download, if the product has to install Chromium. |

A local model on `localhost` keeps the prompt on this computer. A cloud model sends the prompt to that provider.

## What CodeForge does not do

- No Kortexio analytics account
- No sale of personal data
- No silent installer download; an available update only offers a link

## Third-party components

CodeForge is built on Code-OSS. Optional extensions you install have their own publishers and policies. Model providers, MCP servers, and websites you open have their own policies.

## Contact

Open an issue at [github.com/Kortexio/CodeForge/issues](https://github.com/Kortexio/CodeForge/issues) or write to `contact@kortexio.com`.
