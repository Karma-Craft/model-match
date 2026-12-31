# 0004: The Router alias is shown as "Model Match"

Status: Accepted

## Context

[ADR 0003](0003-router-alias-placement.md) names the Router alias's picker entry "Model Router". The project is **model-match**, and its Linear project is "Model Match".

## Decision

The Router alias's display name is "Model Match" (decided 2026-12-31). Its ID stays `<provider>/auto`.

This supersedes only the name in ADR 0003. The rest of that decision stands.

## Consequences

- Sessions and configs that name the alias by its ID need no change.
