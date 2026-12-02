# CodeForge — IDE de ponta? (readiness assessment)

Date: 2026-12-02 · Branch: master @ 17d73ef

## Veredito

Melhoramos o harness de forma significativa (gates estruturais para modelos fracos),
mas **ainda não podemos dizer que temos uma "IDE de ponta"**. A arquitetura está certa
(fork do VS Code + harness próprio); faltam os pilares que separam um harness bom de
uma IDE de ponta.

## O que já é nível "ponta"

- Gates estruturais no agent loop: explore cap (`exploreCap.ts`), retrieve-first,
  tool failure kinds (`toolFailureKind.ts`) — raro até no Cursor/Copilot.
- Context packet adaptativo por perfil de modelo; oracle de verificação por workspace.
- Browser (Playwright único, headed) e computer use Windows no CORE, com grant por turn.
- Streaming no chat (~20fps) e timeline com linhas de progresso ao vivo (activityUi).
- Disciplina de engenharia: testes unitários por feature, selftests, patches rastreados.

## Lacunas para "de ponta"

1. **Avaliação de qualidade do agente (prioridade nº 1.**
   Hoje os testes provam que o harness funciona, não que o agente resolve tarefas bem.
   Falta um harness de avaliação offline: suíte de tarefas reais (bugfix, refactor,
   feature) em repos-sintéticos, medindo steps-to-green, taxa de edição-first,
   custo/tokens. `benchmarks/` existe, mas não é um scorecard comparável.
   Sem isso, "melhoramos o harness" não é mensurável.

2. **Paralelismo e sub-agentes concorrentes.** O loop é sequencial; concorrentes
   estão rodando múltiplos agentes (exploração + edição, worktrees).

3. **Indexação semântica real.** Índice atual é lexical-only (embeddings não prontos).
   Retrieve de qualidade é a fundação do agente.

4. **Testes E2E da extensão no VS Code real.** Há playwright.config.ts e testes de
   browser, mas não há suíte E2E da extensão rodando na instância real.

5. **Polimento de produto:** telemetria de sessões, replay/diff review,
   checkpoints/rollback de multi-file edits, continuidade de contexto entre sessões.

## Próximo passo sugerido

Harness de avaliação offline: sessões de agente gravadas + métricas (steps-to-green,
edit-first, tokens por tarefa), para que cada mudança de harness possa ser comparada.
