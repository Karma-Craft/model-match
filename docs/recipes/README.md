# Local server recipes

model-match routes only over models that OpenCode already lists. It adds no provider or model and starts no server.

OpenCode discovers [Ollama](https://opencode.ai/docs/providers#ollama), [LM Studio and vLLM](https://opencode.ai/docs/providers#runtimes) itself, so they need no recipe. OpenCode's docs say that discovered vLLM models start with tools disabled.

For other servers, declare the provider and its model IDs in OpenCode's own config (`~/.config/opencode/opencode.json`):

- [MLX LM](mlx-lm.md)
- [Unsloth Studio](unsloth-studio.md)
