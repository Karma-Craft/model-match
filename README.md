# model-match

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Karma-Craft/model-match/badge)](https://scorecard.dev/viewer/?uri=github.com/Karma-Craft/model-match)

An OpenCode plugin that routes each session to an LLM model that suits the task. You pick one model, "Model Match", and its first prompt decides which model the session runs on.

**Status: early, with no release.** The [spec](docs/specs/cross-backend-routing.md) describes v1. Terms are in [`GLOSSARY.md`](GLOSSARY.md).

| Works today | Planned for v1, not built |
| --- | --- |
| Server plugin with the Router alias | Local Backends, and Admission by free memory |
| Routing across cloud Backends by difficulty Band and Tier | Failover, Divert and Recovery |
| Effort per Band, or the one you pick on the alias | Decision log, TUI plugin and `modelmatch` CLI |
| `bias`: `balanced` and `best` | Home Manager module, flake package and presets |
| Prose Families for document tasks | |
| Fallback when the Classifier can't answer | |
| Strict config validation | |

`prefer-local` is accepted, but [matches `balanced`](#bias-and-prose-families) until local Backends exist.

## Home Manager quick start

**Not available yet.** The flake exports `homeModules.default`, but it is an empty placeholder with no `programs.model-match` options, and there is no flake package. The [spec](docs/specs/cross-backend-routing.md#nix-module) shows the planned module. Until then, install the plugin by hand.

## Manual quick start

You need Nix with flakes, OpenCode 2.6.7 with a cloud provider already set up, and a Classifier service (see below). model-match is not published to npm.

1. Build the plugin from a checkout:

   ```sh
   git clone https://github.com/Karma-Craft/model-match
   cd model-match
   nix develop .#ci -c bun ci/scripts/install.ts
   nix develop .#ci -c bun -e 'await (await import("./packages/opencode/build.ts")).buildPlugin("dist")'
   ```

2. Copy it into OpenCode's plugins directory:

   ```sh
   mkdir -p ~/.config/opencode/plugins
   cp dist/model-match.js ~/.config/opencode/plugins/
   ```

3. Write `~/.config/model-match/config.json`. Set `providers` to your OpenCode provider ID, and each `match` to model IDs that provider lists (`opencode models`):

   ```json
   {
     "backends": {
       "claude": {
         "location": "cloud",
         "families": {
           "haiku": { "tier": 2, "match": "claude-haiku-.*", "efforts": ["low", "high"] },
           "sonnet": { "tier": 4, "match": "claude-sonnet-.*", "efforts": ["low", "medium", "high"] },
           "opus": { "tier": 5, "match": "claude-opus-.*", "efforts": ["high", "max"] }
         }
       }
     },
     "adapters": {
       "opencode": { "enable": true, "providers": { "claude": "anthropic" } }
     }
   }
   ```

4. Restart OpenCode and pick "Model Match".

### Classifier

The Classifier is a local decision service that model-match does not ship or start. The plugin sends `POST /v1/systemone` to it with a bearer key, by default at `http://127.0.0.1:18791`, reading the key from `~/.local/state/model-match/classifier-key`. The [wire protocol](docs/specs/cross-backend-routing.md#wire-protocol) is in the spec. Without it, a session that needs classifying falls back to the Backing model.

## Compatibility

| Component | Supported | Notes |
| --- | --- | --- |
| OpenCode | 2.6.7 | The version the plugin is built and tested against. |
| Effect | 4.1.0 | Supplied by OpenCode to the plugin. |
| Linux (x86_64) | Yes | CI runs the plugin in a real OpenCode. |
| macOS (Apple silicon) | Partly tested | CI runs the tests, but skips those that need OpenCode. |
| Other agents | No | OpenCode is the only Agent adapter that routes. |

## Config reference

The file is `$XDG_CONFIG_HOME/model-match/config.json` (default `~/.config/model-match/config.json`), or the path in `MODELMATCH_CONFIG`. An unknown key is an error, except a section for an adapter that is not installed, which is a warning. An invalid config turns routing off.

| Field | Default | Meaning |
| --- | --- | --- |
| `$schema` | none | Editor hint. The router never reads it. |
| `routing.bias` | `"balanced"` | `prefer-local`, `balanced` or `best`. See [Bias and Prose Families](#bias-and-prose-families). |
| `routing.bands` | `{ "routine": 2, "ordinary": 4, "hard": 5 }` | Target Tier of each Band. |
| `routing.disabledEfforts` | `[]` | Efforts never used. |
| `classifier.url` | `"http://127.0.0.1:18791"` | Loopback origin, without a path. |
| `classifier.model` | `"vllm-sr/d3.1-nano"` | Model name the service must answer with. |
| `classifier.key` | `{ "file": "$XDG_STATE_HOME/model-match/classifier-key" }` | `{ "env": "NAME" }` or `{ "file": "/abs/path" }`, never the key itself. The default is resolved to an absolute path; variables in your own `file` are not expanded. |
| `classifier.budgetMs` | `5000` | Deadline for the whole classification. |
| `backends.<name>.location` | required | Only `"cloud"` today. |
| `backends.<name>.families.<family>.tier` | required | 1 to 5, 5 most capable. |
| `….families.<family>.match` | required | Regular expression matching a whole model ID. The newest match is used. |
| `….families.<family>.efforts` | `["none"]` | Any of `none`, `low`, `medium`, `high`, `max`. Each except `none` must match a variant OpenCode lists for the model. |
| `….families.<family>.prose` | `false` | Marks a Prose Family. See [Bias and Prose Families](#bias-and-prose-families). |
| `….families.<family>.enable` | `true` | `false` removes the Family. |
| `adapters.opencode.enable` | required in the section | Turns the plugin on. |
| `adapters.opencode.providers` | Backend name | OpenCode provider ID of each Backend. |
| `adapters.opencode.efforts` | Effort name | OpenCode variant name of an Effort, by Backend. |
| `adapters.opencode.alias.hosts` | `[]` | Backends tried first as the Alias host, then the rest in declaration order. |
| `adapters.opencode.decisionLog.enable` | `true` | Accepted, but no log is written yet. |
| `adapters.opencode.decisionLog.promptText` | `false` | Accepted, but no log is written yet. |

### Bias and Prose Families

The [Selection rule](docs/specs/cross-backend-routing.md#selection-rule) picks a model for the Tier that `routing.bands` gives the task's Band:

- `balanced` picks the lowest Tier at or above that target, or else the highest Tier below it.
- `best` picks the highest Tier, whatever the Band. The Band still sets the Effort.
- `prefer-local` picks the same as `balanced` for now, because there are no local Backends yet.

A Prose Family serves only document tasks: those whose result is a document written for people, such as a README or guide. `bias` applies among the Prose Families as it does elsewhere. Other tasks skip them, and with no Prose Family available, documents route like other tasks. If the Classifier gives a Band but can't say whether the task is a document, the session routes like other tasks. The Backing model is never a Prose Family, and is always the `balanced` pick.

The spec also defines `reserve`, local Backend fields (`api`, `baseURL`, `probe`), `requires` and `failureKinds`. They are planned, and today they make the config invalid.

## Contributing and security

Questions, bugs and ideas go to [GitHub Discussions](https://github.com/Karma-Craft/model-match/discussions). See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [SECURITY.md](SECURITY.md).

## License

MIT. See [`LICENSE`](LICENSE).
