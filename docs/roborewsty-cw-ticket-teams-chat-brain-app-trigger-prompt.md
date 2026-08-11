# RoboRewsty Prompt: CW Ticket Teams Chat Brain — Add an App-Callable Path

## Goal

The Acme "IT Troubleshooting" App Builder app needs to call the existing `CW Ticket Teams Chat Brain` workflow (`00000000-0000-0000-0000-000000000014`) directly — a technician types a question into the app, the same AI pipeline that already answers Teams messages runs, and the app displays the text answer. No Teams conversation is involved in this new path.

This is an **additive, non-breaking change**. Nothing about the existing Teams bot behavior should change.

---

## Hard constraint — existing functionality must keep working exactly as-is

- The existing `message` pipeline (parallel auth + query capture, typing indicator, ticket ID/client detection, routing, sanitization, embedding, semantic/exact search, context formatting, GPT-4.1 response, Bot Framework reply, audit logging) must continue to behave identically for real Teams messages. Do not alter its task order, conditions, or outputs.
- The existing `messageReaction` short-circuit path (log the reaction, terminate) must be left untouched.
- Do not rename, remove, or repurpose the existing webhook trigger, any existing task, or any existing workflow variable (`company_map`, `match_threshold`, `semantic_patterns`).
- Any new logic must be added as a **new, separate branch** off the `start` task's routing — not spliced into the existing `message`/`messageReaction` branches.
- If anything about this is ambiguous or risks touching the existing Teams path, stop and ask rather than guessing.

---

## Step 0 — check before building anything

The workflow's schema already declares three inputs — `query`, `user_id`, `conversation_id` — that the description notes are "available for external/programmatic invocation" but aren't read by the active task logic. That phrasing suggests a second trigger (manual / API-style) may already exist on this workflow, just not wired up.

**Check the workflow's configured triggers first.** If a trigger already exists that accepts these inputs and isn't the Teams webhook, reuse it — don't create a duplicate. Only add a new trigger if none suitable exists.

---

## New trigger (only if Step 0 finds none)

- Type: a manual/"Run Workflow" style trigger, callable from Rewst App Builder via `rewst.runWorkflowWithTrigger()`.
- Inputs: reuse the workflow's existing declared inputs as-is — `query` (string, required), `user_id` (string, optional), `conversation_id` (string, optional). Don't invent a new field name — the app already sends `query`.
- Must be deployed/enabled for Acme's org so an `orgInstances` entry exists for them.

---

## Routing change at `start`

Today `start` branches on the incoming Bot Framework activity's `type` (`message` vs `messageReaction`). Add a third branch for "invoked directly (not via the Teams webhook)" — detected however is most reliable in Rewst (e.g. absence of a Bot Framework `type`/`activity` shape in the payload, or checking which trigger fired if that's exposed in task context). Route this new branch to the steps below; leave the two existing branches exactly as they are.

---

## New "app-invoked" path — steps

1. **Use `query` directly** as the working query variable. Skip extracting text from a Teams payload — there isn't one on this path.
2. **Skip** sending the Teams "typing" indicator — there's no conversation to show it in.
3. **Skip** the Bot Framework OAuth2 authentication step — it exists only to authorize the Teams reply, which doesn't happen on this path.
4. **Reuse unchanged**: ticket ID regex detection, client short-code detection, the three-way routing (exact ticket ID / short clean query / long messy query needing sanitization), query sanitization, embedding generation, semantic search or exact-match search, and context formatting. None of this needs to change — a technician typing a question into the app should get the same detection and retrieval behavior as one typing into Teams. In particular, do **not** add a separate "ticket number" input field to the app trigger — the existing regex scan over `query` already covers that.
5. **Reuse unchanged**: the final GPT-4.1 AI response generation step, using the same system prompt, same redaction rules, same citation behavior.
6. **Skip** the "Reply to Teams" step — there's no conversation to reply into.
7. **Set `ai_output`** to the AI response text, same as today — just without also posting it to Teams.
8. **No-results handling**: today, if semantic search returns zero results, the workflow terminates silently — fine for Teams, since no reply is expected either way. On the app-invoked path this would leave `ai_output` empty with nothing for the app to show. Instead, on this path, set `ai_output` to a short, friendly message (e.g. *"I couldn't find anything relevant in the ticket history for that question. Try rephrasing or adding more detail."*) rather than terminating without output.
9. **Audit logging**: keep posting to the existing internal Teams log channel on this path too, for a consistent audit trail — just adapt the fields that don't exist here (no Teams message ID, no sender display name). Use something like `"App Builder"` as the source label and leave the message-ID field blank, rather than skipping logging.

---

## Output contract (should already hold — please confirm)

`ai_output` must be a **plain string**, not a JSON object, on every path including this new one. The App Builder page renders it as plain text with `white-space: pre-wrap`, so no wrapper object, no markdown-in-JSON — just the text.

---

## Out of scope

`match_threshold` and `semantic_patterns` are noted as legacy/unwired variables. Leave them alone — don't wire them into this change unless separately requested.

---

## When done, report back

- Confirm which trigger ID the app should call (reused existing one, or the new one you created) and confirm it has an enabled instance for Acme's org.
- Confirm the no-results case now returns a friendly `ai_output` string on the app-invoked path instead of terminating silently.
- Confirm nothing about the `message` or `messageReaction` branches changed.

That trigger ID gets pasted into `APP_TRIGGER_ID` in `pages/it-troubleshooting.js` (currently blank) to finish wiring up the app.
