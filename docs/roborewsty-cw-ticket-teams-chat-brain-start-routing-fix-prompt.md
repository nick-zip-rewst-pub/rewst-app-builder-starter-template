# RoboRewsty Prompt: Fix `start` Routing Crash on the App-Invoked Path

## Context

This is a follow-up to `docs/roborewsty-cw-ticket-teams-chat-brain-app-trigger-prompt.md`, which added the new App Platform trigger and app-invoked branch to the `CW Ticket Teams Chat Brain` workflow. That change is otherwise working, but running the workflow via the new app trigger now throws:

```
JinjaEvaluationException: Unable to evaluate expression '{{ CTX.body.type == "message" }}'. UndefinedError: 'body' is undefined
JinjaEvaluationException: Unable to evaluate expression '{{ CTX.body.type == "messageReaction" }}'. UndefinedError: 'body' is undefined
```

Both errors come from task `019e1cd7ba837f6dbbb741da52d255f0` (the routing task at `start`), on transitions `019e1cd7ba837f6dbbb741dd586042b1__t0` (the `message` condition) and `9075bb8ad70d42b999eff626bffa04a0__t0` (the `messageReaction` condition).

## Root cause

The two original routing conditions on `start` assume `CTX.body` always exists, because on the Teams webhook path it always does (Bot Framework activity payload). The new app-invoked trigger populates `CTX.query` / `CTX.user_id` / `CTX.conversation_id` directly — there is no `CTX.body` at all on that path. When Jinja evaluates `CTX.body.type == "message"` against a context where `body` doesn't exist, it throws `UndefinedError` instead of just evaluating to false.

This is a gap in the original two conditions, not something wrong with the new app branch's own condition — `CTX.body` needs to be existence-checked before `.type` is accessed on it.

## Fix

Update the two existing transition conditions on task `019e1cd7ba837f6dbbb741da52d255f0` so they short-circuit safely when `body` isn't present, instead of throwing:

- Transition `019e1cd7ba837f6dbbb741dd586042b1__t0` (currently `{{ CTX.body.type == "message" }}`) →
  `{{ CTX.body is defined and CTX.body.type == "message" }}`
- Transition `9075bb8ad70d42b999eff626bffa04a0__t0` (currently `{{ CTX.body.type == "messageReaction" }}`) →
  `{{ CTX.body is defined and CTX.body.type == "messageReaction" }}`

(Use whatever the equivalent safe-navigation idiom is in Rewst's Jinja dialect if `is defined` isn't the preferred pattern there — the point is: don't dereference `.type` unless `body` exists first.)

Also double-check the app-invoked branch's own condition (the one that routes to `app_input_query`) doesn't have the same class of bug in reverse — e.g. if it's written as `{{ CTX.body is not defined }}` that's fine, but if it references any Teams-specific field without an existence check first, apply the same guard there.

While in there, please grep the rest of the graph for any other unguarded `CTX.body.*` references outside the three `start` transitions — anywhere a task on a path shared between Teams and app invocations (or the app-only tasks) touches `CTX.body` directly without checking it exists first would hit this same failure mode. `app_input_query`, `handle_no_results`, and `app_ping_teams_channel` were built new for the app path and should already be reading from `CTX.query`/`CTX.user_id` per the last build report, not `CTX.body` — just confirm none of them slipped in a `CTX.body` reference.

## Hard constraint — same as last time

- This must not change routing behavior for real Teams payloads. When `CTX.body` is present and has a `type`, the `is defined and ...` conditions must evaluate identically to the current bare conditions. This is purely a null/undefined guard, not a logic change.
- Don't touch anything else in the `message` or `messageReaction` branches.

## Verification before reporting back

1. Trigger the workflow via the new App Platform trigger with a sample `query` and confirm all three `start` transitions evaluate cleanly — no `UndefinedError` in the conductor errors — and execution proceeds down the app-invoked branch to `ai_output`.
2. Trigger (or replay) a real Teams `message` payload and confirm it still routes to the existing Teams pipeline exactly as before.
3. Trigger (or replay) a real Teams `messageReaction` payload and confirm it still routes to the existing short-circuit logging path exactly as before.

Report back once all three pass.
