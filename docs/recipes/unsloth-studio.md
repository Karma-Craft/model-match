# Unsloth Studio

[Unsloth Studio](https://unsloth.ai/docs/integrations/opencode) serves models through an OpenAI-compatible API, here at `http://127.0.0.1:8888/v1`. Its port can differ, so check the address it prints. Its API needs a key.

**Not tested against a running server.** The OpenCode config below is tested in OpenCode 2.6.7 against a stub.

`unsloth start opencode --app` writes an OpenCode provider and key for you. To route to it with model-match, check the provider ID and model ID it wrote. The steps below do it by hand.

## 1. Load a model and create a key

Load a model in Unsloth Studio, then create an "Inference only" key under **Settings** → **API & Deploy**. The model ID is the `id` that `GET /v1/models` lists:

```sh
curl http://127.0.0.1:8888/v1/models -H "Authorization: Bearer $UNSLOTH_API_KEY"
```

## 2. Declare the provider in OpenCode

Add this to `opencode.json`, with your model ID:

```json
{
  "providers": {
    "unsloth": {
      "name": "Unsloth Studio",
      "env": ["UNSLOTH_API_KEY"],
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:8888/v1" },
      "models": {
        "unsloth/Qwen4-35B-A3B-GGUF": {
          "name": "Qwen4 35B A3B (Unsloth)",
          "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
          "limit": { "context": 32768, "output": 8192 }
        }
      }
    }
  }
}
```

OpenCode's background service reads `UNSLOTH_API_KEY` from its own environment. Unsloth's guide sets it with `opencode service set env UNSLOTH_API_KEY <key>` and then `opencode service restart`.

## 3. Add the Backend

model-match [probes](../../README.md#probes) `GET /v1/models` before it routes to a local Backend, so the Probe needs the key too. Without it, the Backend is taken Down. Put the key alone in a file that only you can read, and point `probe.bearer` at it:

```json
{
  "backends": {
    "unsloth": {
      "location": "local",
      "baseURL": "http://127.0.0.1:8888/v1",
      "probe": {
        "url": "http://127.0.0.1:8888/v1/models",
        "bearer": { "file": "/absolute/path/to/unsloth-key" }
      },
      "families": {
        "qwen": { "tier": 3, "match": "unsloth/Qwen4-35B-A3B-GGUF" }
      }
    }
  }
}
```

Set `match` to your exact model ID. A wider pattern such as `.*` can pick a larger quantization, because its digits count as part of the version.

To have local models picked only when they fit, add [`requires`](../../README.md#admission) for your quantization: `vram` on Linux with an AMD GPU, `unified` on Apple silicon.
