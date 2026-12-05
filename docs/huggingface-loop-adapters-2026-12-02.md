# Adapter de loop para Qwen3.8 — varredura Hugging Face (2026-12-02)

Pergunta: existe um novo "adapter de loop" para Qwen3.8 na Hugging Face?
Duas famílias distintas respondem a nomes parecidos — separar.

## 1. Harness adapters — coleção `harness-hub` (base: Qwen3.8-27B)

LoRAs treinados com RL (GRPO) dentro de harnesses reais de agente (proxy entre harness e vLLM grava os tokens exatos).

| Repo | Data | Notas |
|---|---|---|
| `harness-hub/Qwen3.8-27B-pi-adapted` | 2026-11-16 | 833 likes; harness pi; rank-32 |
| `harness-hub/Qwen3.8-27B-opencode-adapted` | 2026-11-16 | 159 likes; harness OpenCode |
| Hermes Agent specialist | 2026-11-16 | harness Hermes v0.22.6 |
| `harness-hub/Qwen3.8-27B-super-adapter` | 2026-11-16 | concatenação dos 3 specialists em rank-96; merge sem treino (cosine ~0.01–0.02) |
| `harness-hub/Qwen3.8-27B-super-adapter-GGUF` | 2026-11-16 | GGUF llama.cpp |
| `harness-hub/Qwen3.8-27B-think-pi-adapted` | 2026-11-23 | variante com thinking |
| `harness-hub/Inkling-2-Mini-pi-adapted` | 2026-11-30 | base Inkling-2-Mini (não-Qwen) |
| `harness-hub/Inkling-2-Mini-hermes-adapted` | 2026-12-02 | novo hoje; base Inkling-2-Mini |

Resultados reportados (post HF 2026-11-20): thinking-on média 55.5% → 63.5% em 6 pares harness×benchmark (SWE-bench Pro hard-51, Terminal-Bench 2.1); thinking-off 39.5% → 49.0% com 53–73% menos tool calls. Licença Apache-2.0.

## 2. Adapters "looped" (recurrent-depth) — para Flash-Next, publicados 2026-12-02

- `WaveCut/Looped-Qwen3.8-Flash-Next-Adapter-NInfer-v3` (MIT)
- `sliderforthewin/Looped-Qwen3.8-Flash-Next` (MLX/vLLM, arXiv 2610.02185)
- `AtomicChat/Qwen3.8-Flash-Next-Looped-L24`

Não são adapters de agente/harness — são looped transformers (recurrent depth).

## Veredito para o CodeForge

- Nosso modelo atual: `qwen3.8-flash-next-iq3_s`. **Nenhum adapter de harness existe para Flash-Next.**
- Os `harness-hub/*` são para `Qwen/Qwen3.8-27B` — não aplicável diretamente.
- Incompatibilidade de formato: o chat template do pi usa `<tool_call><function=…><parameter=…>` (XML); o harness do CodeForge usa JSON (`{"name": …, "arguments": {…}}`). Aplicar o adapter exigiria calibrar o parser de tool calls.

## Próximo passo sugerido

Rodar `harness-hub/Qwen3.8-27B-super-adapter` (ou `pi-adapted`) sobre `benchmarks/bench.mjs` com a suíte calibrate para medir ganho real antes de considerar suporte a formato XML no parser.
