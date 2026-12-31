# MLX LM

[MLX LM](https://github.com/ml-explore/mlx-lm) serves models on Apple silicon through an OpenAI-compatible API, by default at `http://127.0.0.1:8080/v1` and without an API key.

**Not tested against a running server.** The OpenCode config below is tested in OpenCode 2.6.7 against a stub.

## 1. Start the server

```sh
mlx_lm.server --model mlx-community/Qwen4-35B-A3B-4bit
```

As of mlx-lm 0.32.2, no release can load Qwen4-35B-A3B. The [model card](https://huggingface.co/mlx-community/Qwen4-35B-A3B-4bit) says how to install the unmerged change it needs ([ml-explore/mlx-lm#2141](https://github.com/ml-explore/mlx-lm/pull/2141)). Tool calling with this model, which OpenCode relies on, is not verified.

## 2. Declare the provider in OpenCode

Add this to `opencode.json`:

```json
{
  "providers": {
    "mlx": {
      "name": "MLX LM",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:8080/v1" },
      "models": {
        "mlx-community/Qwen4-35B-A3B-4bit": {
          "name": "Qwen4 35B A3B (MLX)",
          "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
          "limit": { "context": 32768, "output": 8192 }
        }
      }
    }
  }
}
```

The model ID must be the one you pass to `--model`: MLX LM loads whatever model a request names. The context limit is the one the Preset's memory need assumes.

## 3. Add the Backend

Copy [`presets/mlx.json`](../../presets/mlx.json) into `backends.mlx` of model-match's config.
