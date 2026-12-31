# OpenCode adapter

The Agent adapter that binds the Router core to OpenCode 2.6. Terms are in [`GLOSSARY.md`](../../GLOSSARY.md), and every config field is in the [spec](../../docs/specs/cross-backend-routing.md#config-mit-116).

The server plugin adds one model to OpenCode's picker: the Router alias, "Model Match". A session on it is routed on its first prompt. The Classifier says how difficult the task is (its Band), and the plugin pins the session to a Family of the right Tier, in any declared Backend.

## Config

The plugin reads `~/.config/model-match/config.json`:

```json
{
  "backends": {
    "claude": {
      "location": "cloud",
      "families": {
        "haiku": { "tier": 2, "match": "claude-haiku-(?<version>\\d{1,2}(?:-\\d{1,2})?)(?:-\\d{8})?", "efforts": ["low", "high"] },
        "sonnet": { "tier": 4, "match": "claude-sonnet-(?<version>\\d{1,2}(?:-\\d{1,2})?)(?:-\\d{8})?", "efforts": ["low", "medium", "high"] }
      }
    }
  },
  "adapters": {
    "opencode": {
      "enable": true,
      "providers": { "claude": "claude-agent" },
      "efforts": { "claude": { "max": "xhigh" } },
      "alias": { "hosts": ["claude"] }
    }
  }
}
```

- `enable` turns the plugin on. Without an `adapters.opencode` section it does nothing.
- `providers` maps a Backend to OpenCode's provider ID. A Backend that is left out has its own name as the ID.
- `efforts` maps an Effort to OpenCode's variant name, by Backend. An Effort that is left out is sent as the variant of the same name, and `none` sends no variant. A Family's `efforts` must be variants that OpenCode lists for its models: a request with an unknown variant fails.
- `decisionLog.enable` and `decisionLog.promptText` are accepted but not used yet. The plugin writes no decision log.
- `alias.hosts` says which Backends are tried first as the Alias host, whose provider holds the Router alias. The other Backends follow in declaration order.

## Alias host

The Alias host is the first Backend in that order that is connected and has a Backing model. It is chosen again each time OpenCode builds its models, so the Router alias moves when a provider signs out and moves back when it signs in. Its ID changes with it, for example from `claude-agent/auto` to `openai/auto`. A session that was already routed keeps its Route.

**Connected** means that OpenCode lists the provider's models. It does that while the provider has a login (a stored credential or its environment variable) or needs none. A login that needs signing in again (`needs_auth`) still counts, so disconnect the provider in OpenCode to move the alias. Two things don't count:

- **A provider declared in `opencode.json` is always listed,** signed in or not, so the alias doesn't move away from it. This includes a local server that is stopped.
- **A Down Backend** (see [Probes](../../README.md#probes)) can still be the Alias host, because being Down says nothing about its login. Requests that skip routing, such as titles, then go to it.

## When it doesn't route

- **The Classifier fails or is too slow:** the session gets a Fallback to the Backing model, a model of the Alias host for ordinary tasks. The reason is in OpenCode's log.
- **The first prompt has no text,** such as one of only images: the session is pinned to the Backing model, and the Classifier isn't asked.
- **The session already had prompts:** it stays on the Router alias, which is a copy of the Backing model.
- **No Backend can be the Alias host:** there is no Router alias, and one Notice says so, once until the alias is back. OpenCode runs the plugin once per directory it has open, so each shows its own.
- **The config is invalid or missing:** there is no Router alias, and one Notice names the file and the field. OpenCode works as it does without the plugin.

A server plugin can't show a Notice itself. It sends the event `rpc.model-match.notice`, and logs it.

## Development

`build.ts` bundles `src/plugin.ts` into one file for OpenCode's `plugins` directory. The bundle must keep importing `effect`, because OpenCode gives its plugins its own copy.

The tests run that bundle in a real OpenCode, with its own home directory, a stub cloud provider and a fake Classifier. `MODELMATCH_TEST_OPENCODE` is the binary to use. The Linux dev shells set it. Where it is not set, those tests are skipped.
