# Issue tracker: Linear

Issues for this repo live in Linear: the **Model Router** project (`P-MIT-18`) of the **Mitra Mejia** team (key `MIT`). The repository is private, so GitHub Issues is not used. Wayfinder planning (maps, grilling, research) lives in the same project.

Use the Linear MCP tools:

- **List issues:** `ListIssues` with a Project view of Model Router. Add a filter for status, label or milestone; results are paginated.
- **Read an issue:** `RetrieveEntities` with `{ "type": "Issue", "id": "MIT-123" }`. Ask for `description`, `comments` and `relations` as needed.
- **Create an issue:** `CreateIssue` with `team: { key: "MIT" }`, the Model Router project, a `title` and a `description`. Implementation tickets go in the `v1.0.0` milestone, with `blocked by` relations to the tickets they depend on.
- **Update an issue:** `UpdateIssue` with `issue: { id }`. The status field is `state` (for example `state: { name: "In Progress" }`); `status` is silently ignored, so read the issue back after a write.

Before creating an issue, search for one that already exists. Labels: `ready-for-agent` for work an agent can pick up, `ready-for-human` for decisions or manual steps.

The implementation tickets T1–T25c were first filed as GitHub issues #5–#31. Each GitHub issue was closed with a link to its Linear issue; the descriptions say "Moved from Karma-Craft/model-match#N".
