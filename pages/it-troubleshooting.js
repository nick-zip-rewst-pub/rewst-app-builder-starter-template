// ============================================================
// IT TROUBLESHOOTING — "Ask a Question" PAGE
//
// Single input -> triggers the CW Ticket Teams Chat Brain workflow
// -> displays the answer.
//
// TRIGGER STATUS (as of the RoboRewsty build reported 2026-07-08):
// ------------------------------------------------------------
// RoboRewsty added a new App Platform trigger, "App Builder - IT
// Troubleshooting" (00000000-0000-0000-0000-000000000015), on the
// same workflow — the existing Teams webhook trigger and the
// `message`/`messageReaction` branches were left untouched. See
// docs/roborewsty-cw-ticket-teams-chat-brain-app-trigger-prompt.md
// for the full spec.
//
// The new trigger is DISABLED by design until go-live — enable it
// in Rewst when ready to ship. Until then, askBrain() below will
// throw a clear "trigger exists but is disabled" error rather than
// failing silently.
//
// The workflow already declared `query` (string), `user_id`, and
// `conversation_id` as input parameters — QUESTION_FIELD_NAME below
// is set to `query` to reuse that existing field rather than adding
// a duplicate. Only `query` is sent from this page; `user_id` and
// `conversation_id` are left blank (they're Teams-specific and don't
// apply to an app-triggered call — the audit log on the app path
// will show a blank sender for now).
// ============================================================

registerPage('troubleshoot', async function(container) {

  // ─────────────────────────────────────────────────────────
  //  CONFIG
  // ─────────────────────────────────────────────────────────
  const WORKFLOW_ID = '00000000-0000-0000-0000-000000000014';
  const APP_TRIGGER_ID = '00000000-0000-0000-0000-000000000015';
  const QUESTION_FIELD_NAME = 'query'; // reuses the workflow's existing `query` input — don't rename without checking the workflow schema

  // Shown when the workflow completes but returns no answer (e.g. the
  // brain's semantic search found no matching tickets and the pipeline
  // short-circuits without generating text). See the roborewsty prompt —
  // ideally the workflow itself returns a friendly message in this case,
  // but this is a client-side safety net either way.
  const NO_ANSWER_FALLBACK = "I couldn't find anything relevant in the ticket history for that question. Try rephrasing or adding more detail.";

  // Rotating status lines shown while the brain is thinking — purely
  // cosmetic, just to keep the person watching engaged during what can
  // be a real wait for an LLM-backed workflow.
  const THINKING_MESSAGES = [
    'Reading your question…',
    'Consulting the troubleshooting brain…',
    'Working through the details…',
    'Still thinking — almost there…',
  ];

  let isLoading = false;
  let thinkingInterval = null;
  let elapsedInterval = null;

  // ─────────────────────────────────────────────────────────
  //  UTILITIES
  // ─────────────────────────────────────────────────────────
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
    );
  }

  function fmtElapsed(ms) {
    const totalSec = Math.floor(ms / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  // ─────────────────────────────────────────────────────────
  //  RENDER
  // ─────────────────────────────────────────────────────────
  function render() {
    container.innerHTML = `
      <div class="max-w-2xl mx-auto">

        <div class="card p-6 mb-6">
          <label for="troubleshoot-question" class="block text-sm font-medium text-rewst-dark-gray dark:text-gray-200 mb-2">
            What's going on?
          </label>
          <textarea
            id="troubleshoot-question"
            rows="4"
            placeholder="e.g. A user's Outlook keeps prompting for a password every few minutes — what should I check first?"
            class="w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-rewst-black dark:text-gray-100 px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-rewst-teal"
          ></textarea>
          <div class="flex items-center justify-between mt-4">
            <p class="text-xs text-rewst-gray dark:text-gray-400">Press Enter to ask &middot; Shift+Enter for a new line. Answers can take up to a minute or two.</p>
            <button id="troubleshoot-ask-btn" class="btn-primary flex items-center gap-2">
              <span class="material-icons text-lg">send</span>
              <span>Ask</span>
            </button>
          </div>
        </div>

        <div id="troubleshoot-result-slot"></div>

      </div>
    `;

    document.getElementById('troubleshoot-ask-btn').addEventListener('click', handleAsk);

    // Enter submits; Shift+Enter (or Cmd/Ctrl+Enter) inserts a newline instead
    document.getElementById('troubleshoot-question').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (e.shiftKey || e.metaKey || e.ctrlKey) return; // let these insert a newline
      e.preventDefault();
      handleAsk();
    });
  }

  function renderLoadingPanel() {
    const slot = document.getElementById('troubleshoot-result-slot');
    if (!slot) return;
    slot.innerHTML = `
      <div class="card p-8 flex flex-col items-center text-center">
        <div class="spinner mb-4"></div>
        <p id="troubleshoot-thinking-text" class="text-sm font-medium text-rewst-dark-gray dark:text-gray-200 mb-1">${esc(THINKING_MESSAGES[0])}</p>
        <p id="troubleshoot-elapsed-text" class="text-xs text-rewst-gray dark:text-gray-400">0:00 elapsed</p>
      </div>
    `;
  }

  function startLoadingAnimation() {
    let msgIndex = 0;
    const startTime = Date.now();

    thinkingInterval = setInterval(() => {
      msgIndex = (msgIndex + 1) % THINKING_MESSAGES.length;
      const el = document.getElementById('troubleshoot-thinking-text');
      if (el) el.textContent = THINKING_MESSAGES[msgIndex];
    }, 3000);

    elapsedInterval = setInterval(() => {
      const el = document.getElementById('troubleshoot-elapsed-text');
      if (el) el.textContent = `${fmtElapsed(Date.now() - startTime)} elapsed`;
    }, 1000);
  }

  function stopLoadingAnimation() {
    clearInterval(thinkingInterval);
    clearInterval(elapsedInterval);
    thinkingInterval = null;
    elapsedInterval = null;
  }

  // Called from onProgress while the workflow runs — overrides the
  // rotating message with real step-count info when we have it, which
  // is more reassuring than generic copy once it kicks in.
  function updateProgress(status, numSuccessfulTasks) {
    const el = document.getElementById('troubleshoot-thinking-text');
    if (!el) return;
    if (typeof numSuccessfulTasks === 'number' && numSuccessfulTasks > 0) {
      el.textContent = `Working through it — ${numSuccessfulTasks} step${numSuccessfulTasks === 1 ? '' : 's'} completed…`;
    }
  }

  function renderAnswer(answerText) {
    const slot = document.getElementById('troubleshoot-result-slot');
    if (!slot) return;
    slot.innerHTML = `
      <div class="card p-6">
        <div class="flex items-center gap-2 mb-3">
          <span class="material-icons text-rewst-teal">psychology</span>
          <h3 class="text-sm font-semibold text-rewst-black dark:text-gray-100">Answer</h3>
        </div>
        <p class="text-sm text-rewst-dark-gray dark:text-gray-200" style="white-space: pre-wrap;">${esc(answerText)}</p>
      </div>
    `;
  }

  function renderError(message) {
    const slot = document.getElementById('troubleshoot-result-slot');
    if (!slot) return;
    slot.innerHTML = `
      <div class="card card-error p-6">
        <div class="flex items-center gap-2 mb-2">
          <span class="material-icons text-rewst-error">error_outline</span>
          <h3 class="text-sm font-semibold text-rewst-black dark:text-gray-100">Couldn't get an answer</h3>
        </div>
        <p class="text-sm text-rewst-dark-gray dark:text-gray-200">${esc(message)}</p>
      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────
  //  WORKFLOW CALL
  // ─────────────────────────────────────────────────────────
  async function askBrain(question) {
    if (!APP_TRIGGER_ID) {
      throw new Error(
        `This page isn't wired up to a trigger yet. Add an app-facing trigger to the ` +
        `workflow in Rewst, then paste its ID into APP_TRIGGER_ID in it-troubleshooting.js.`
      );
    }

    const triggers = await rewst.getWorkflowTriggers(WORKFLOW_ID);
    const trigger = (triggers || []).find(t => t.id === APP_TRIGGER_ID);
    if (!trigger) {
      throw new Error(`Trigger ${APP_TRIGGER_ID} was not found on this workflow. Double-check APP_TRIGGER_ID.`);
    }
    if (!trigger.enabled) {
      throw new Error(`The app trigger exists but is disabled in Rewst — enable it and try again.`);
    }

    const instance = (trigger.orgInstances || []).find(inst => inst.orgId === rewst.orgId);
    if (!instance) {
      throw new Error(`No active trigger instance found for this organization. Make sure the trigger is deployed to this org.`);
    }

    const result = await rewst.runWorkflowWithTrigger(
      instance.id,
      trigger.id,
      { [QUESTION_FIELD_NAME]: question },
      { onProgress: updateProgress }
    );

    return extractAnswerText(result?.output);
  }

  // The workflow's declared output variable is named `ai_output`. In
  // practice `result.output` comes back as an object keyed by output
  // variable name (e.g. `{ ai_output: "..." }`), not a bare string —
  // confirmed from a live response. Unwrap that shape first; fall back
  // to a bare string if the lib ever returns one directly; last resort,
  // dump whatever came back so it's at least visible instead of blank.
  function extractAnswerText(output) {
    if (output && typeof output === 'object' && typeof output.ai_output === 'string') {
      return output.ai_output || NO_ANSWER_FALLBACK;
    }
    if (typeof output === 'string') {
      return output || NO_ANSWER_FALLBACK;
    }
    if (output === null || output === undefined || output === '') {
      return NO_ANSWER_FALLBACK;
    }
    return JSON.stringify(output, null, 2);
  }

  async function handleAsk() {
    if (isLoading) return;

    const textarea = document.getElementById('troubleshoot-question');
    const question = (textarea.value || '').trim();

    if (!question) {
      RewstDOM.showWarning('Type a question first.');
      textarea.focus();
      return;
    }

    isLoading = true;
    const askBtn = document.getElementById('troubleshoot-ask-btn');
    askBtn.disabled = true;
    askBtn.classList.add('opacity-60', 'cursor-not-allowed');

    // Clear the box as soon as the question is submitted — the question
    // text itself is already captured above, so this is purely visual.
    textarea.value = '';

    renderLoadingPanel();
    startLoadingAnimation();

    try {
      const answer = await askBrain(question);
      stopLoadingAnimation();
      renderAnswer(answer);
    } catch (error) {
      stopLoadingAnimation();
      console.error('[ITTroubleshooting] brain call failed:', error);
      renderError(error.message || 'Something went wrong running the workflow.');
      RewstDOM.showError('Something went wrong getting an answer.');
      // Restore the question on failure so the user doesn't have to retype it.
      textarea.value = question;
    } finally {
      isLoading = false;
      askBtn.disabled = false;
      askBtn.classList.remove('opacity-60', 'cursor-not-allowed');
    }
  }

  render();
});
