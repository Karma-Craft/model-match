# model-match

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Karma-Craft/model-match/badge)](https://scorecard.dev/viewer/?uri=github.com/Karma-Craft/model-match) [![OpenSSF Best Practices](https://www.bestpractices.dev/projects/19144/badge)](https://www.bestpractices.dev/projects/19144)

An OpenCode plugin that routes each session to an LLM model that suits the task. You pick one model, "Model Match", and its first prompt decides which model the session runs on.

**Status: early, with no release.** The [spec](https://github.com/Karma-Craft/model-match/blob/main/docs/specs/cross-backend-routing.md) describes v0.1.0. Terms are in [`GLOSSARY.md`](https://github.com/Karma-Craft/model-match/blob/main/GLOSSARY.md). The [docs site](https://karma-craft.github.io/model-match/) has the config, Home Manager and CLI references.

| Works today |
| --- |
| Server plugin with the Router alias |
| Routing across local and cloud Backends by difficulty Band and Tier |
| Effort per Band, or the one you pick on the alias |
| `bias`: `prefer-local`, `balanced` and `best` |
| Prose Families for document tasks |
| Fallback to the Backing model when there is no answer to route on |
| Failover, Divert and Recovery |
| The Router alias moving to another Backend when its [provider signs out](https://github.com/Karma-Craft/model-match/blob/main/packages/opencode/README.md#alias-host) |
| [Probes](#probes) of local servers in the plugin and the CLI |
| Strict validation of the whole config schema |
| [TUI plugin](https://github.com/Karma-Craft/model-match/blob/main/packages/opencode/README.md#tui-plugin) with Notices and the Route |
| Read-only [`modelmatch` CLI](#cli) |
| [Admission](#admission) of local models by free Resources |
| [Presets](presets/README.md) and [local server recipes](https://github.com/Karma-Craft/model-match/blob/main/docs/recipes/README.md) |
| Local [decision log](#decision-log) |
| Flake package and [Home Manager module](#home-manager-quick-start) |

## Home Manager quick start

You need what [Manual quick start](#manual-quick-start) lists, with OpenCode and its providers already set up.

1. Add the flake input. `home-manager` is used only by this repository's checks, so pointing it at your own keeps one copy in your lock file:

   ```nix
   inputs.model-match = {
     url = "github:Karma-Craft/model-match";
     inputs.nixpkgs.follows = "nixpkgs";
     inputs.home-manager.follows = "home-manager";
   };
   ```

2. Import the module and write your config. `settings` is [config.json](#config-reference), and `lib.presets` has the [Presets](presets/README.md):

   ```nix
   { inputs, lib, ... }:
   {
     imports = [ inputs.model-match.homeModules.default ];

     programs.model-match = {
       enable = true;
       settings = {
         backends.claude = lib.recursiveUpdate inputs.model-match.lib.presets.claude {
           families.opus.enable = false;
         };
         adapters.opencode.enable = true;
       };
     };
   }
   ```

3. For the [TUI plugin](https://github.com/Karma-Craft/model-match/blob/main/packages/opencode/README.md#tui-plugin), add `config.programs.model-match.tuiPluginPath` to `plugins` in OpenCode's `cli.json`, wherever you manage that file.

4. Switch, restart OpenCode and pick "Model Match". If `opencode.json` still lists model-match in `plugins`, as in the manual quick start, remove that entry: the module's file is what loads, and OpenCode reports the entry as `Duplicate plugin ID: model-match`.

The module writes `~/.config/model-match/config.json`, puts `modelmatch` on your PATH and, with `adapters.opencode.enable`, links the server plugin into `~/.config/opencode/plugins/`. The config is checked when it is built, so a bad one fails `switch`. A SecretRef `file` must be a string with an absolute path outside the Nix store; anything else fails the build. Never write `"${./key}"`: Nix copies the file into the store, which every user can read, as soon as it evaluates the string, before the module can refuse it.

**Ties are alphabetical.** Where routing breaks a tie by [declaration order](#config-reference), Nix has already sorted your attribute names, so a generated config uses alphabetical order. Set `adapters.opencode.alias.hosts` to choose the Alias host order.

## Manual quick start

You need Nix with flakes, OpenCode 2.6.7 with at least one provider already set up, and a Classifier service (see below). model-match is not published to npm.

1. Build the package:

   ```sh
   nix build --out-link ~/.local/share/model-match/package github:Karma-Craft/model-match
   ```

2. List that folder, as an absolute path, in `~/.config/opencode/opencode.json`. The entry is `"plugins": ["/absolute/path/to/.local/share/model-match/package"]`. It loads the server plugin and the [TUI plugin](https://github.com/Karma-Craft/model-match/blob/main/packages/opencode/README.md#tui-plugin). A TUI on another machine than its server needs the folder in its own `cli.json` too.
   If you copied `model-match.js` into OpenCode's plugins directory before, remove it.

3. Write `~/.config/model-match/config.json`. Set `providers` to your OpenCode provider ID, and each `match` to model IDs that provider lists (`opencode models`):

   ```json
   {
     "backends": {
       "claude": {
         "location": "cloud",
         "families": {
           "haiku": { "tier": 2, "match": "claude-haiku-(?<version>\\d{1,2}(?:-\\d{1,2})?)(?:-\\d{8})?", "efforts": ["low", "high"] },
           "sonnet": { "tier": 4, "match": "claude-sonnet-(?<version>\\d{1,2}(?:-\\d{1,2})?)(?:-\\d{8})?", "efforts": ["low", "medium", "high"] },
           "opus": { "tier": 5, "match": "claude-opus-(?<version>\\d{1,2}(?:-\\d{1,2})?)(?:-\\d{8})?", "efforts": ["high", "max"] }
         }
       }
     },
     "adapters": {
       "opencode": { "enable": true, "providers": { "claude": "anthropic" } }
     }
   }
   ```

4. Restart OpenCode and pick "Model Match".

To add a local Backend, first declare its provider and model IDs in OpenCode, because model-match does not register models or start servers. Then add it under `backends`, and to `providers` if the provider ID differs from the Backend name. There are [Presets](presets/README.md) to copy and [recipes](https://github.com/Karma-Craft/model-match/blob/main/docs/recipes/README.md) for the OpenCode side:

```json
"mlx": {
  "location": "local",
  "baseURL": "http://127.0.0.1:8080/v1",
  "families": { "qwen": { "tier": 3, "match": "(?:[^/]+/)?Qwen4-35B-A3B(?:-MLX)?-4bit(?:-text)?" } }
}
```

### Classifier

The Classifier is a local decision service that model-match does not ship or start. The plugin sends `POST /v1/systemone` to it with a bearer key, by default at `http://127.0.0.1:18791`, reading the key from `~/.local/state/model-match/classifier-key`. The [wire protocol](https://github.com/Karma-Craft/model-match/blob/main/docs/specs/cross-backend-routing.md#wire-protocol) is in the spec. Without it, a session that needs classifying falls back to the Backing model.

## CLI

`modelmatch` shows what routing would do, without asking an LLM or changing a session. The package has it:

```sh
~/.local/share/model-match/package/bin/modelmatch resolve --band hard
```

The commands are `resolve`, `backends`, `doctor`, `schema` and `config validate`, and `--help` lists their flags and exit codes. It prints JSON for agents, in CI and when piped; `--output text` or `--output json` decides. It reads models from `opencode models --standalone`, or from `--models <file>`. So that a cloned repository can't run its code, OpenCode lists them in an empty directory with project config off: a provider declared only in a project is not listed, and `--models` covers it. It checks [Admission](#admission) and runs each [Probe](#probes) on the machine it runs on. It sees none of the plugin's requests, so it never shows a Down Backend, a resident model or a Failover.

`modelmatch doctor` checks this machine against the config. For each local Family it shows need, free, Reserve and verdict. It exits 1 if a check fails, and 0 with warnings only:

| Fails | Only warns |
| --- | --- |
| A Probe that didn't pass | A required Resource with no Reserve |
| A SecretRef file that is missing or can't be read | A SecretRef file under `/nix/store` |
| A required Resource that can't be read | A Resource id with no reader |
| | A `match` that finds no model (`match-nothing`), or only under another provider (`not-in-agent-catalog`) |
| | A Family that never fits this machine: its total less `reserve` is below the need |

## Admission

A local Family that sets `requires` is picked only while, for each Resource it names, what is free less `reserve` covers the need. A Family that doesn't fit is reported by `modelmatch resolve` and `backends` as `insufficient-resource`, and one that names a Resource the machine can't read as `resource-unreadable`. It is checked at a session's first prompt and at each Failover or Divert, so a running session keeps its model.

A loaded model already counts against free memory, so the plugin skips this check for a model that served a request of the agent in the last 10 minutes. The CLI always checks.

| Resource | Unit | Read on |
| --- | --- | --- |
| `unified` | GiB | macOS, capped at what the GPU may wire |
| `vram` | GiB | Linux with amdgpu: the card with the most VRAM |
| `ram` | GiB | Linux, held to the cgroup v2 memory limit |
| `cpu` | logical cores | Linux and macOS: usable cores less the 1-minute load |

`disk`, and `vram` on other GPUs, have no reader.

The cgroup limit is read from the router's own process, which runs inside OpenCode or the CLI, not from the local model server. A memory limit set on OpenCode alone doesn't bind the server's memory, so it can wrongly reject local models.

## Decision log

The plugin appends one JSON line for each routing decision to `$XDG_STATE_HOME/model-match/decisions.jsonl` (default `~/.local/state/model-match/decisions.jsonl`), readable only by you. It says which model was chosen and why, what the Classifier answered and how long it took. The prompt is stored as a fingerprint salted with `fingerprint-salt`, beside the log, and as its length. Its text is stored only with `decisionLog.promptText`. Failovers are not logged. The [line format](https://github.com/Karma-Craft/model-match/blob/main/docs/specs/cross-backend-routing.md#line-format) is in the spec.

The log never leaves the machine and is never trimmed. `MODELMATCH_DECISION_LOG=<file>` moves it, and its salt to `<file>.salt`. [`outcome_join.py`](https://github.com/Karma-Craft/model-match/blob/main/tools/README.md#outcome-join) joins it to what happened in each session.

## Compatibility

| Component | Supported | Notes |
| --- | --- | --- |
| OpenCode | 2.6.7 | The version the plugin is built and tested against. |
| Effect | 4.1.0 | Supplied by OpenCode to the plugin. |
| Linux (x86_64) | Yes | CI runs the plugin in a real OpenCode. |
| macOS (Apple silicon) | Yes | CI runs the plugin in a real OpenCode. |
| Other agents | No | OpenCode is the only Agent adapter that routes. |

## Probes

Before it routes to a local Backend, the plugin asks its server for `GET <baseURL>/models`, unless a result from the last 5 seconds stands. A reply that is not a 2xx within 2000 ms takes the Backend Down as `unreachable`, for 30 seconds by default, and a new session is diverted from it. A Probe that passes ends such a Down early. There are no timers, so an idle plugin sends nothing.

`modelmatch` runs the same Probe on each command that looks at models: `resolve` rejects the Families of a server that fails it as `probe-failed`, `backends` shows each result, and `doctor` fails on it. `doctor` skips a Backend with no enabled Family.

`probe` replaces the URL, the timeout or adds a bearer, and `"probe": false` turns it off. A Probe goes straight to the server, never through a proxy. A bearer that can't be read is left out with a warning.

## Config reference

The file is `$XDG_CONFIG_HOME/model-match/config.json` (default `~/.config/model-match/config.json`), or the path in `MODELMATCH_CONFIG`. An unknown key is an error, except a section for an adapter that is not installed, which is a warning. An invalid config turns routing off.

Fields marked _unused_ are validated, but nothing reads them yet.

| Field | Default | Meaning |
| --- | --- | --- |
| `$schema` | none | Editor hint, such as `https://karma-craft.github.io/model-match/schema/config.json`, which follows `main`. The Home Manager module sets it. The router never reads it. |
| `routing.bias` | `"balanced"` | `prefer-local`, `balanced` or `best`. See [Bias and Prose Families](#bias-and-prose-families). |
| `routing.bands.routine`, `.ordinary`, `.hard` | `2`, `4`, `5` | Target Tier of each Band, 1 to 5. |
| `routing.disabledEfforts` | `[]` | Efforts never used. |
| `reserve` | `{}` | Amount of each Resource, by id, to keep free: numbers of 0 or more. See [Admission](#admission). |
| `classifier.url` | `"http://127.0.0.1:18791"` | Loopback origin, without a path. |
| `classifier.model` | `"vllm-sr/d3.1-nano"` | Model name the service must answer with. |
| `classifier.key` | `{ "file": "$XDG_STATE_HOME/model-match/classifier-key" }` | `{ "env": "NAME" }` or `{ "file": "/abs/path" }`, never the key itself. `$XDG_STATE_HOME` defaults to `~/.local/state`. Variables in your own `file` are not expanded. |
| `classifier.budgetMs` | `5000` | Deadline for the whole classification. |
| `backends` | required | Backends by name. A name can't be all digits, here or for a Family or Failure kind. |
| `backends.<name>.location` | required | `"local"` or `"cloud"`. |
| `backends.<name>.families` | required | Families by name. Declaration order breaks ties. |
| `….families.<family>.tier` | required | 1 to 5, 5 most capable. |
| `….families.<family>.match` | required | Regular expression matching a whole model ID. The newest match is used, by the digits in a `version` named group if the expression has one, else by all digits in the ID. |
| `….families.<family>.efforts` | `["none"]` | Any of `none`, `low`, `medium`, `high`, `max`. Each except `none` should have a variant that OpenCode lists for the model. This is not checked. |
| `….families.<family>.prose` | `false` | Marks a Prose Family. See [Bias and Prose Families](#bias-and-prose-families). |
| `….families.<family>.enable` | `true` | `false` removes the Family. |
| `….families.<family>.requires` | none | Local only. Amount of each Resource the Family needs, by id. See [Admission](#admission). An id other than `ram`, `vram`, `unified` or `cpu` logs a warning. |
| `backends.<name>.api` | `"openai-compatible"` | _Unused._ Local only. No other value is accepted. |
| `backends.<name>.baseURL` | required if local | Local only. HTTP(S) URL without a username, password, query, fragment or space. |
| `backends.<name>.probe` | derived from `baseURL` | Local only. See [Probes](#probes). `false`, or an object with `url`, and optionally `timeoutMs` and `bearer`. |
| `….probe.url` | required in the object | HTTP(S) URL without a username or password. |
| `….probe.timeoutMs` | `2000` | Whole number from 1 to 5000. |
| `….probe.bearer` | none | `{ "env": "NAME" }` or `{ "file": "/abs/path" }`. |
| `backends.<name>.failureKinds` | none | Changes to the kinds `auth`, `quota`, `rate-limit`, `overloaded`, `unreachable` and `other`, and new kinds, by name. |
| `….failureKinds.<kind>.match` | required in a new kind | At least one of `status` (list of integers), `message` (regular expression) and `connection` (`["refused"]`). Lists can't be empty. `other` takes no `match`. |
| `….failureKinds.<kind>.down` | required in a new kind | `"none"`, `"untilRecovered"` or `{ "cooldownSeconds": <whole number above 0> }`. |
| `….failureKinds.<kind>.failover` | required in a new kind | `true`, `false` or `"once"`. |
| `adapters.opencode.enable` | required in the section | Turns the plugin on. Without the section, the plugin is off. |
| `adapters.opencode.providers` | Backend name | OpenCode provider ID of each Backend. |
| `adapters.opencode.efforts` | Effort name | OpenCode variant name of an Effort, by Backend. |
| `adapters.opencode.alias.hosts` | `[]` | Declared Backends tried first as the Alias host, then the rest in declaration order. |
| `adapters.opencode.decisionLog.enable` | `true` | `false` writes no [decision log](#decision-log). |
| `adapters.opencode.decisionLog.promptText` | `false` | `true` also stores the text of each prompt in the log. |

### Bias and Prose Families

The [Selection rule](https://github.com/Karma-Craft/model-match/blob/main/docs/specs/cross-backend-routing.md#selection-rule) picks a model for the Tier that `routing.bands` gives the task's Band:

- `balanced` picks the lowest Tier at or above that target, or else the highest Tier below it.
- `best` picks the highest Tier, whatever the Band. The Band still sets the Effort.
- `prefer-local` picks a local model from one Tier below the target up to the Tier `balanced` would pick, taking the lowest. With none in that range, it picks the same as `balanced`.

At the same Tier a local model wins over a cloud one, then declaration order decides.

A Prose Family serves only document tasks: those whose result is a document written for people, such as a README or guide. `bias` applies among the Prose Families as it does elsewhere. Other tasks skip them, and with no Prose Family available, documents route like other tasks. If the Classifier gives a Band but can't say whether the task is a document, the session routes like other tasks. The Backing model is never a Prose Family: it is the `balanced` pick for an ordinary task among the Alias host's models, whatever `bias` is.

## Using it securely

- Give a secret only as a SecretRef, `{ "env": "NAME" }` or `{ "file": "/abs/path" }`. Only `classifier.key` and `probe.bearer` take one, and a secret written into the config itself is a config error. Don't put one in a URL either: `baseURL` and a Probe `url` with a username or password are rejected.
- Keep a SecretRef file out of the Nix store, which every user can read. The [Home Manager module](#home-manager-quick-start) refuses such a path, and `modelmatch doctor` warns about one.
- The [Classifier](#classifier) receives the text of each session's first prompt, cut to its head and tail. `classifier.url` must be a loopback origin, so run only a Classifier you trust on that port. The Classifier key is never logged: an error names where the key comes from, not the key.
- Backend credentials stay with OpenCode. model-match makes no LLM requests itself. The one secret it sends is a Probe `bearer`, which goes to the Probe `url`: use `https` for a server that isn't on this machine.
- The [decision log](#decision-log) stores a salted fingerprint of each prompt, and its text only with `decisionLog.promptText`. Leave that off for prompts you wouldn't keep in a plain file, and don't share the log or `fingerprint-salt`: with the salt, a guess at a prompt can be checked against its fingerprint.
- The log and the salt are created readable only by you, in a directory that is created the same way. A directory that already exists keeps its mode, so check that `~/.local/state/model-match`, or the directory you point `MODELMATCH_DECISION_LOG` at, is one that others can't read.
- Report a vulnerability privately, as [SECURITY.md](https://github.com/Karma-Craft/model-match/blob/main/SECURITY.md) says, and remove real keys and prompts from the report.

## Contributing and security

Questions, bugs and ideas go to [GitHub Discussions](https://github.com/Karma-Craft/model-match/discussions). See [CONTRIBUTING.md](https://github.com/Karma-Craft/model-match/blob/main/CONTRIBUTING.md), [CODE_OF_CONDUCT.md](https://github.com/Karma-Craft/model-match/blob/main/CODE_OF_CONDUCT.md) and [SECURITY.md](https://github.com/Karma-Craft/model-match/blob/main/SECURITY.md).

## License

MIT. See [`LICENSE`](LICENSE).
