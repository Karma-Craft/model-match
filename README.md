# model-match

An OpenCode plugin that routes each session across local and cloud LLM backends. Admitting a local model only when the host has the memory to run it is planned, not built.

Status: early. The design is in `docs/specs/cross-backend-routing.md`. Terms are in `GLOSSARY.md`.

## Development

Nix provides every tool:

```sh
nix develop
bun install
bun test
nix fmt
nix flake check
```

CI runs the scripts in `ci/scripts/`.

## License

MIT. See `LICENSE`.
