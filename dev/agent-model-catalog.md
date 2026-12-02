# Agent model and reasoning choices

The Android editor uses the runtime discovery API supplied by Multica OSS at `0c5ee1f07d87dc62cc9c6138cef7f7f44a74eb9f`. The server implementation lives in `server/internal/handler/runtime_models.go`. The desktop selection rules live in `packages/views/agents/components/inspector/thinking-prop-row.tsx`, `model-capability.ts` and `model-change-cleanup.ts`.

- The app requests the selected device's catalog with authenticated `POST /api/runtimes/{runtimeId}/models`. A pending or running request is read using `GET /api/runtimes/{runtimeId}/models/{requestId}`. Both the runtime and request IDs must match.
- Selectable model IDs come from `models`. The selected model's `thinking.supported_levels` supplies the literal reasoning values. `supported: false`, unavailable entries, and missing catalogs offer no new overrides. Existing values stay visible. Unrelated edits preserve those values.
- Codex and omp require a pinned model for a new reasoning override. Claude context-window aliases inherit the underlying model's capabilities. For a reasoning-capable zcode model the advertised default level is selected when needed. A model switch can reset incompatible effort and tier settings together.
- Creation and editing use the ordinary `/api/agents` endpoints. Before submitting a new explicit model or effort, Android checks the device catalog again. It reads back the stored model and reasoning level after the write. Qoder Cloud continues to use its own model binding.

## Isolated verification

The loopback fixture uses a non-executing synthetic runtime registered to its own test user. The helper reports synthetic model choices to the actual OSS daemon endpoint and keeps that runtime online. Run the second command from another shell after the catalog has been verified.

```powershell
node dev/agent-model-catalog-oss.cjs --watch <synthetic-settings-config>
node dev/agent-settings-oss.cjs <synthetic-settings-config> dev/agent-settings-evidence.json
```

The evidence covers creation and editing with two different model/effort pairs, refusal of unavailable choices, and server readback. The fixture does not invoke an external model.
