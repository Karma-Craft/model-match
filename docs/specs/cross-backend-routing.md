# Cross-backend routing (spec)

Status: Draft skeleton. Source of decisions: the Linear wayfinder map (MIT-109), which is private.

## Destination

A generic, open-source **model-match** plugin for OpenCode. A single **Router alias** routes across local and cloud **Backends** declared in config, and admits a local **Backend** only when the machine can currently run the model.

## Scope (v1)

- OpenCode plugin adapter only. No proxy.
- Backends declared in a config file the plugin reads; Nix generates it for nix-config.
- The router routes only. It never starts, loads or unloads model servers.

## Open questions

- What the **Classifier** needs to know to judge local models.
- Renaming "provider" to **Backend** throughout the code and READMEs.
- Implementation ticket order and the ADR for each.

## Out of scope

- Making LLM requests itself, or **Backends** OpenCode cannot talk to.
- Managing local server lifecycle (start, load, unload models).
