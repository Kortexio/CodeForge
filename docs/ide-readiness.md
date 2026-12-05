# CodeForge — estamos numa "IDE de ponta"?

Autoavaliação em 2026-12-02, após os commits `1cb74d7` (product agent package + live streaming), `004a43e` (live agent progress rows) e `17d73ef` (thrash/retrieve polish, hide Copilot, Explorer drop fix).

Revisada na mesma data após o cross-check do Cursor: três dos quatro gaps originais descreviam código que já existe. Versão atual corrigida contra o repositório.

## Resposta curta

**Ainda não.** O harness está forte — provavelmente a melhor parte do produto — mas "IDE de ponta" exige que o *resultado* do agente seja medido e demonstrado, e isso ainda não existe de forma automatizada. O que temos hoje é um agente bem protegido contra maus comportamentos, não um agente *provadamente* melhor que a concorrência.

## O que já é de ponta (e por quê)

- **Harness estrutural para modelos fracos:** retrieve-first obrigatório, `exploreCap` (streaks escalate/refuse), `toolFailureKind` com kinds estruturados, thrash badges no composer. Isso é raro em IDEs comerciais.
- **Paridade de recursos de produto:** browser Playwright único com After-state, computer use Windows com grant por turn, streaming ~20fps, timeline com linhas upsert, modes (explore/plan/general).
- **Distribuição:** empacotamento offline do Code na extensão (`6d9591f`), patches no VS Code upstream com testes (`hide-copilot-chat.test.ts`).

## O que falta para "de ponta" (versão corrigida)

1. **Métricas faltantes no bench, não um harness inexistente.** `benchmarks/bench.mjs` + `benchmarks/headlessAgent.mjs` já gravam a sessão headless (`toolLog`, `loopExit`, `steps`, `refusals`, `protocol`, `falseDone`, score 0–100), com `calibrate` e suite externo contra Aider/OpenHands. O que falta: (a) métrica *edit-first* / tempo até a primeira mutação; (b) gate de regressão no CI (os results JSON já permitem diffar scores entre runs).
2. **Fan-out de subagentes com merge.** `read`/`search`/`list` já rodam em paralelo no mesmo passo. `delegate_task` é serial e para em `depth >= 1` (`agentLoop.ts`). O orchestrator de planos (`orchestratorRun.ts` → `runPlan`) roda um item por vez, serial, aceito pelo oracle — o buraco real é fan-out paralelo com merge/verificação, não a ausência total de paralelismo.
3. **Embeddings prontos.** O índice híbrido já existe (`workspaceIndex.ts`: `hasSemanticEmbeddings`, `semanticRetrieve`, chunker + `vectors.f32`, watcher com `semanticIndex: auto`). "lexical-only (embeddings not ready)" é o texto quando `vectorDim` é 0 — ou seja, o código está pronto e falta o embedding model rodando na máquina.
4. **E2E de UI e de loop (gap real confirmado).** `tests/e2e/smoke.spec.ts` só abre o workbench; timeline e streaming não têm suíte. Os selftests de tool são bons, mas não cobrem o fluxo visual.

## O que estava errado na versão anterior

- "Não há harness offline" — incorreto: `bench.mjs` existe desde v0.2.0 e é o runner de calibrate.
- "Índice lexical, embeddings não prontos" como ausência de arquitetura — incorreto: o caminho híbrido está implementado; falta o modelo de embeddings ativo.
- "Sem paralelismo" — incorreto: tool calls de leitura já são paralelos no mesmo passo.

## Próximo passo concreto sugerido

No bench: adicionar *edit-first* (índice da primeira ferramenta de mutação no `toolLog`) e um gate de regressão no CI que compare scores/`falseDone`/thrash com a baseline gravada. O A/B contra Cursor (`docs/ab-codeforge-vs-cursor.md`) continua manual e — ver critério abaixo — só vale com o mesmo modelo.

## Critério de "de ponta" (corrigido)

Duas réguas separadas, para não misturar:

- **Absoluta (a que fecha o gap real):** um benchmark offline reproduzível mostra que o agente resolve tarefas reais em menos passos e com menos thrash que a *sua própria baseline* ao longo do tempo (gate de regressão no CI).
- **Relativa (A/B contra Cursor/Copilot):** só comparável com o *mesmo modelo* nos dois lados. O A/B de 2/dez (explore: 4 chamadas CodeForge vs 2 Cursor) usou modelos diferentes e não fecha a conta.
