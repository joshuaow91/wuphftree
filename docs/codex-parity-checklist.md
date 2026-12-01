# Codex chat parity implementation map

This file is the implementation map for the 55-item audit in
`WUPHFtree-Codex-Chat-Parity-Audit.md`. It records the durable source of truth for each
capability so later UI work does not regress the App Server integration back into a
Claude-shaped transcript.

## Protocol and composer

1. Native thread items are paginated and persisted as `codex_item`; replay is handled by `nativeItemToInputs` in `src/chat/ChatPane.tsx`.
2. `collabAgentToolCall` and `subAgentActivity` retain agent identity, parentage, prompt, model, effort, and state in `CodexChatSession` and `ToolRow`.
3. Command, file, patch, guardian, permission-grant, MCP elicitation, and user-question approvals have distinct cards and decision scopes in `ChatPermissionPrompt`.
4. Codex sessions use native thread queue add/list/update/delete/reorder/start; the WUPHFtree queue is only the renderer for that state.
5. `review/start` supports uncommitted changes, branch, commit, linked/manual PR, and custom review through `CodexReviewChip`.
6. Microphone dictation is intentionally not exposed: Codex realtime audio requires API-key authentication and separately billed API usage, while WUPHFtree's supported Codex sign-in uses ChatGPT plan authentication.
7. Continuous voice conversation is intentionally not exposed for the same billing and authentication reason; no realtime-audio controls or App Server feature flags are enabled by WUPHFtree.
8. Appshot captures the current display/window, produces an image attachment, and preserves it with the turn.
9. Goal get/set/clear and goal notifications are exposed from the composer/control surface.
10. Record-a-skill launches the installed `skill-creator` workflow with preview, validation, and scope instructions.
11. Personality is discoverable and persisted with native thread settings.
12. Reasoning summary is independent of effort and is sent with turn settings.
13. Named permission profiles are loaded from `permissionProfile/list` and selectable with their descriptions.
14. Every Codex thread/turn receives its bound runtime workspace root; environment status/add/info controls expose remote environments.
15. Skills, app mentions, and local images are sent as typed `UserInput`, not flattened prompt text.
16. Model labels, effort support, service tiers, modalities, availability, specialties, and guidance come from `model/list` metadata.

## Timeline and structured activity

17. Completed turns retain elapsed duration and tool-call counts in the turn summary.
18. Reasoning summary parts, summary deltas, content deltas, and replayed reasoning are handled independently.
19. Commands retain parsed actions, cwd, PID, source, plugin/script provenance, duration, output, and exit status.
20. File output and patch-update notifications update live file-change cards and the per-turn diff.
21. MCP calls retain progress, app/plugin context, resource identity, duration, auth state, and structured results.
22. Structured arrays, records, and tables render with copy/raw controls in `StructuredValue`.
23. Native image generation has live state plus generated-image artifacts and identical replay after restart.
24. Sleep/wait is a first-class Waiting activity; the normal stop action interrupts the wait.
25. Hook prompts, hook execution, output, and failure are separate activity types.
26. Message memory citations and failed delivery state are preserved live and during replay.
27. Copy, thumbs-up, and thumbs-down are real actions; feedback posts through `feedback/upload` and rolls back on failure.
28. Selecting assistant text exposes in-place refinement and drafts a selection-scoped follow-up.

## Thread lifecycle

29. Native thread revert inspects exact item IDs before calling `thread/revert`; rollback is also available.
30. The assistant response footer forks from that response and opens the resulting thread as another WUPHFtree session.
31. Find-in-thread uses native search occurrences and is available from slash command, controls, and Command-F.
32. Native sections can be listed, created, updated, deleted, and assigned without replacing WUPHFtree status buckets.
33. Long threads use native item pagination rather than loading one reduced transcript blob.
34. Codex-owned background terminals can be listed, cleaned, and terminated.
35. Thread-scoped shell commands are available without fabricating a model prompt.

## Skills, apps, account, and remote operation

36. Plugin search/read/install/uninstall/skills/share/checkout/delete operations are exposed in the Codex controls.
37. Skill details, enablement config, extra roots, change notifications, invocation, and creation are supported.
38. MCP status, OAuth, reload, resource read, direct tool calls, elicitation, and recovery are exposed.
39. Disabled or unauthenticated apps stay visible in autocomplete and route to connection recovery rather than disappearing.
40. Marketplace add/remove/upgrade and plugin update/install state are exposed.
41. Account usage, rate limits, reset credit, nudges, and workspace messages are available independently of context usage.
42. Account login/logout/refresh, MCP OAuth, provider auth, and Bedrock setup are available from recovery surfaces.
43. App Server diagnostics surface version, processes, gauges, failures, and startup/config warnings.
44. Experimental features are listed with support and enablement state.
45. Organization configuration requirements can be read and inspected.
46. Remote control supports status, enable/disable, pairing, client listing, and revocation.
47. Remote environments support add/info/status and remain visibly distinct from the local bound workspace.

## Interaction and accessibility

48. Assistant actions match Codex's quiet footer: copy/feedback/fork, circular hover, and hover-only time.
49. User, work summary, expandable activity, final response, and result actions retain clear turn boundaries.
50. Commands, edits, MCP, hooks, agents, waits, web work, images, reviews, and compaction use semantic labels rather than one generic row.
51. Tool rows use a concise header, state/duration, keyboard disclosure, structured body, and result actions.
52. Tables and structured deliverables support copy, raw inspection, artifact previews, and provenance.
53. The add menu contains files/folders, appshot, goal, review/controls, record skill, and images; skills/apps remain available through native `$`/`@` completion.
54. Focused-chat shortcuts cover find, fork, stop, activity, approval focus, diff, new chat, and waiting-thread navigation.
55. The timeline is an ARIA live log; approvals move focus in and restore it afterward, tool disclosures are keyboard accessible, controls are labelled, and reduced motion disables nonessential animation and smooth scrolling.

## Verification

- `npm run typecheck`
- `npm run build`
- `git diff --check`
- Signed-in App Server smoke: initialize with experimental API, model list, permission profiles, diagnostics, account read, plugin installed state, and MCP server status.
- Native fork smoke: create a disposable persisted thread and completed turn, fork through the exact native turn id, verify a distinct thread, then delete both threads.
