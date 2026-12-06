# GameCraft Studio — Paste Bridge (`gamecraft-paste/v1`)

A copy/paste relay for chat-surface AIs (ChatGPT, Claude, Gemini, Grok, etc.) that have no API access or API key.

1. Studio emits a compact, lane-scoped **REQUEST** block (`handle`, `expect_seq`, state summary, lane-scoped `builder` actions).
2. You paste it into any chat AI.
3. The AI replies with **one fenced JSON block** of action calls.
4. You paste the reply back into Studio. The server validates every call atomically against the live `CommandRegistry` and `builder` RBAC, executes strictly as `builder`, and returns the next compact **RESULT** (or paste-able **ERROR**) block.

---

## Trust & Verdict Boundaries

- **Always `builder`:** Even if the human driving Studio is signed in as `admin`, pasted calls authenticate over loopback strictly with the `builder` role token. Never `gatekeeper`, never `admin`.
- **Verdict authority unchanged:** Only `QaGateSuite` writes QA verdicts (`PASS` / `FAIL` / `NOT_RUN` / `STALE` / `NOT_APPLICABLE`). Pasted `qa_run_gate` / `qa_run_lane_suite` / `qa_external_run` calls are rejected before execution (`FORBIDDEN_ACTION`); `workflow_update_step` accepts `pending`, `in_progress`, or `ready_for_qa` only (`403` on self-passing).
- **Atomic pre-execution validation:** If *any* call in a block is unknown or forbidden for `builder`, **zero** calls execute, `seq` is not consumed, and Studio returns a paste-able error block.
- **Replay-proof sessions:** Each session carries a handle (`pb_<12 hex>`) and a monotonically increasing `seq` (`1, 2, 3, ...`). Pasting the same block twice is always a no-op rejection (`409 REPLAYED_SEQUENCE`).

---

## Block Grammar (`gamecraft-paste/v1`)

### 1. Studio → AI (`REQUEST` block)

Emitted by `POST /api/agent/paste/session` (or `POST /api/agent/paste/block` / Brain panel → **Chat-AI Paste Bridge → New**):

```text
[GAMECRAFT-PASTE v1 | REQUEST]
handle: pb_a1b2c3d4e5f6
expect_seq: 1
role: builder (authoring only; cannot run QA verdicts or admin host-exec)
lane: web-db
goal: Build a compact bookmark tracker

STATE:
- workspace: web-db | viewport: web
- workflow: [spec:in_progress(NOT_RUN), schema:pending(NOT_RUN), ui:pending(NOT_RUN), qa:pending(NOT_RUN), ship:pending(NOT_RUN)]
- web_files(1): index.html

LANE ACTIONS (13 builder-permitted for web-db):
- webapp_list_files()
- webapp_write_file(path*, content*)
- db_query(sql*, params?)
...

REPLY FORMAT (exactly ONE ```json block, <= 12 calls, <= 48 KiB):
```json
{"protocol":"gamecraft-paste/v1","handle":"pb_a1b2c3d4e5f6","seq":1,"calls":[{"action":"webapp_list_files","params":{}}]}
```
```

- `*` marks required parameters, `?` marks optional parameters (derived from the live `CommandRegistry` schemas).
- Only `builder`-permitted actions relevant to the session's active lane (`game`, `web-db`, `fab-3d`, `print-pod`, `media`, `all-in-one`) are advertised — never the full 48+ action dump on every turn.

### 2. AI → Studio (Pasted Reply)

Surrounding prose is ignored. The reply must contain **exactly one** fenced block tagged ```` ```json ```` or ```` ```gamecraft-paste ```` (or a single unlabeled ```` ``` ```` block whose content begins with `{`):

```json
{
  "protocol": "gamecraft-paste/v1",
  "handle": "pb_a1b2c3d4e5f6",
  "seq": 1,
  "calls": [
    {
      "action": "db_query",
      "params": { "sql": "CREATE TABLE bookmarks (id INTEGER PRIMARY KEY, title TEXT NOT NULL)" }
    },
    {
      "action": "workflow_update_step",
      "params": { "id": "schema", "status": "ready_for_qa", "notes": "Created bookmarks schema" }
    }
  ]
}
```

| Field | Required | Rules |
|---|---|---|
| `protocol` | Optional | If present, must equal `"gamecraft-paste/v1"`. |
| `handle` | Required | Session handle matching `/^pb_[a-f0-9]{12}$/`. |
| `seq` | Required | Exact positive integer matching `expect_seq`. |
| `calls` | Required | Non-empty array (`1..12` items) of `{ "action": "<string>", "params": { ... } }`. |

### 3. Studio → AI (`RESULT` or `ERROR` block)

After execution (`POST /api/agent/paste/submit`), Studio returns a compact **RESULT** block with `completed_seq`, incremented `expect_seq`, per-call summaries, and current lane state (re-listing lane actions only if `workspace_set` switched lanes):

```text
[GAMECRAFT-PASTE v1 | RESULT]
handle: pb_a1b2c3d4e5f6
completed_seq: 1
expect_seq: 2
role: builder
lane: web-db
status: OK (2/2)

RESULTS:
1. db_query -> OK: {"ok":true,"changes":0,...}
2. workflow_update_step -> OK: {"lane":"web-db","steps":[...]}

STATE:
- workspace: web-db | viewport: web
- workflow: [spec:in_progress(NOT_RUN), schema:ready_for_qa(NOT_RUN), ...]

NEXT: Reply with ONE ```json block using handle "pb_a1b2c3d4e5f6" and seq 2.
```

If validation fails, Studio returns an **ERROR** block (`executed: false (0 calls ran)`) ready to paste directly back to the chat AI so it can self-correct.

---

## Limits & Error Codes

| Limit | Default |
|---|---|
| Max raw pasted text | `64 KiB` (`65,536` bytes) |
| Max extracted JSON block | `48 KiB` (`49,152` bytes) |
| Max HTTP submit envelope | `256 KiB` (`262,144` bytes) |
| Max calls per turn | `12` |
| Max JSON nesting depth | `16` |

| Code | HTTP | Executed? | Meaning |
|---|---|---|---|
| `OK` | `200` | Yes | All calls succeeded; `expect_seq` advanced. |
| `EXECUTION_ERROR` | `200` | Partial (fail-fast) | A `builder` call failed at runtime (e.g., `403` verdict self-pass or disallowed SQL); remaining calls in turn skipped. |
| `MALFORMED_BLOCK` | `400` | **No (0 calls)** | Missing/multiple fences, invalid JSON, bad schema, or forbidden key (`__proto__`/`constructor`/`prototype`). |
| `HANDLE_MISMATCH` | `400` | **No (0 calls)** | Block handle does not match the active session handle. |
| `UNKNOWN_ACTION` | `400` | **No (0 calls)** | One or more calls name an unregistered action. |
| `FORBIDDEN_ACTION` | `403` | **No (0 calls)** | One or more calls require `gatekeeper` or `admin` role. |
| `UNKNOWN_HANDLE` | `404` | **No (0 calls)** | Handle is unknown or closed. |
| `REPLAYED_SEQUENCE` | `409` | **No (0 calls)** | Sequence already executed — strict no-op replay rejection. |
| `SEQUENCE_MISMATCH` | `409` | **No (0 calls)** | Sequence skips ahead of `expect_seq`. |
| `OVERSIZED_BLOCK` | `413` | **No (0 calls)** | Raw input, JSON block, HTTP envelope, call count, or nesting depth exceeds limits. |

---

## HTTP Endpoints

All routes sit under `/api/agent/paste/*` and inherit Studio's strict authentication, `Content-Type: application/json`, same-origin, and `X-GameCraft-Csrf: 1` (for cookie sessions) guards:

- `GET /api/agent/paste/sessions` (`viewer` / `builder` / `gatekeeper` / `admin`) — list active session metadata.
- `POST /api/agent/paste/session` (`builder` / `admin`) — create a new session `{ lane?, goal? }` and emit initial `REQUEST` block.
- `POST /api/agent/paste/block` (`builder` / `admin`) — re-emit a block `{ handle, includeActions?, goal?, lane? }`.
- `POST /api/agent/paste/submit` (`builder` / `admin`) — validate and execute `{ text, handle? }` as `builder`.
- `POST /api/agent/paste/close` (`builder` / `admin`) — close `{ handle }`.
