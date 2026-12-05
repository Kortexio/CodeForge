# Looped model adapters para Qwen3.8 — pesquisa de 2026-12-02

## O que é
"Adapter de loop no modelo" = **recurrent-depth retrofit**: mantemos o modelo base 100% congelado e adicionamos um overlay (LoRA/adapter) que faz as camadas do meio rodarem T=2, 3 ou 4 passes por token, com "loop bridges" (gates zero-inicializados + mixer cross-pass) para o modelo não driftar. Diferente dos harness adapters (pi/hermes/opencode, que treinam o formato de tool-calling), aqui o ganho é no raciocínio latente: menos tokens `<think>` e mais acerto em benchmarks de código/matemática.

## Linha do tempo
- **Inkling-2-Mini** — modelo já treinado com blocos do meio looping 2–3×; motivou a ideia.
- **Looped Qwen3.8-27B** (Jason Titus, 27/nov) — retrofit de 240 MB (0,23%) nas camadas 24–39 de Qwen3.8-27B congelado; MTP head calibrado; LoopCD (arXiv 2610.02185, "Decoding Looped Transformers Better for (Almost) Free") como decodificação grátis extra.
- **alesha-pro/Looped-Qwen3.8-Flash-Next** (HF, MIT) — o mais novo: **primeiro adapter recorrente treinado para Qwen3.8-Flash-Next (125B-A6B MoE + 51.2B PLE)**. Overlay FP32 de 268 MB (70,2M parâmetros = 0,056% do base), core [16..31] com T=2/3, coda LoRA em [32..39], treinado com GSPO RLVR. Roda via fork Strata CUDA (`--loop-adapter`) ou vLLM 0.34+.
- **Vnswz/Qwen3.8-9B-Loop6-Adapter** — versão llama.cpp para 9B denso: LoopLoRA de 45 MB, core de 24 camadas roda K=1..6 (152 camadas virtuais), roda em 8 GB VRAM.

## Números do adapter Flash-Next (alesha-pro)
| Benchmark (64k cap) | Stock T=1 | Looped T=2 |
|---|---|---|
| LiveCodeBench v6 | 77,71% | 85,71% (+8,0 pp) |
| GPQA-Diamond | 91,41% | 91,41% (−37% tokens) |
| AIME 2025 | 96,67% | 93,33% (−33% tokens) |
| Total 731 itens | 84,68% | 85,64% (−34,2% tokens) |

Com budget apertado (24k) o ganho é maior: LCB v6 57,5% → 77,5% (T=2) → 82,5% (T=3+LoopCD).

## Relevância para o CodeForge
- Nosso modelo de produção é **qwen3.8-flash-next-iq3_s** — o adapter alesha-pro é exatamente para Flash-Next, e o pack recomendado deles usa quant **IQ3_S** (alesha-pro/Qwen3.8-Flash-Next-abliterated-GSQ-RCO-Strata-GGUF).
- O runtime precisa suportar o overlay: Strata fork (`--loop-adapter --loop-passes 2`) ou vLLM 0.34+ com `VLLM_LOOPED_CKPT`. Nosso servidor de inferência atual precisaria ser verificado/patched para isso.
- Custo: +1 passe nas 16 camadas do core ≈ +33% FLOPs por token; na prática −2 a −23% wall-clock porque gera menos tokens.

## Links
- HF: huggingface.co/alesha-pro/Looped-Qwen3.8-Flash-Next
- HF: huggingface.co/Vnswz/Qwen3.8-9B-Loop6-Adapter
- GitHub: github.com/jasontitus/loopedqwen
- Blog: blog.tiltastech.com/projects/looped-qwen38-recurrent-depth/
