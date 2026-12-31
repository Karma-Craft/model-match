# Presets

A Preset is a ready-made Backend: the value of one `backends.<name>` key in [config.json](https://github.com/Karma-Craft/model-match/blob/main/docs/specs/cross-backend-routing.md#config-mit-116). Copy the file's content under `backends` with the name you want, and change what differs on your machine. No Preset is applied by default.

| Preset | Backend | Server recipe |
| --- | --- | --- |
| [`claude.json`](claude.json) | Cloud. Haiku, Sonnet, Opus and the Prose Family Fable | None: OpenCode has the models once you sign in |
| [`mlx.json`](mlx.json) | Local [MLX LM](https://github.com/ml-explore/mlx-lm) with Qwen4-35B-A3B, which needs 35 GiB of `unified` memory at 32k context | [MLX LM](https://github.com/Karma-Craft/model-match/blob/main/docs/recipes/mlx-lm.md) |

The Backend name is also the OpenCode provider ID, unless `adapters.opencode.providers` says otherwise. For `claude`, set it to the provider you use, such as `anthropic` or `claude-agent`.

Each `claude` pattern ignores a date stamp when it compares versions, so `claude-sonnet-4-20250514` does not count as newer than `claude-sonnet-4-5`. It does not match suffixes such as `-fast` or `[1m]`.

With only dated IDs and no undated one, two snapshots of a release tie, and the lower ID, which is the older one, wins. The patterns also match versioned IDs only, so check which your provider lists: some list the newest release only under an alias such as `sonnet`.

The `mlx` pattern matches 4-bit releases only, which its memory need assumes.
