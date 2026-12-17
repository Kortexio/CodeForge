# Chat transcript flow

Branch: `feat/chat-transcript-flow`

Match the Codex / Cline / Cursor transcript. One turn paints as actions, then the answer. The control loop stays out of the chat.

The edit review card (file, diff, +/−) is a later change. This branch does not add it. Edits and shell commands stay as their own rows, outside the read/search group.

## What the user sees

The order is the same while the turn runs and after it settles. The live path is `patchLastMessage`, not only `renderMessages`.

1. One collapsed Thought row, when this turn has reasoning. Tool-round text already folds into that row through `visibleToolRoundText`. It stays closed. It is not a second answer.
2. Action rows. Consecutive successful reads and searches collapse (`Read (N completed)`, `Search (N completed)`). Edits and shell commands stay on their own lines. The row that is still running is the last action row, inside the action block.
3. A `Context compacted` divider, in the action block, above the answer. One per turn.
4. A checkpoint with `attention` (oracle red, model error, truncation stop, and Blocked), in the action block, above the answer.
5. The answer.

`Thinking` is one line, with no step counter and no `· Ns`. It shows only while a model request is in flight, no tool row is running, and the answer body is still empty. A finished tool does not bring it back. The next model request may show it again.

Absent from the chat:

- A paragraph of tool-round planning in the answer or in a `step-prose` block. That text lives only in the closed Thought row.
- A second status line beside a tool row, beside a non-empty answer, or between tools (`Planning next moves`, `Thinking… (step N/…)`, `Continue: …`, coach, retry, gateway).
- The `Harness · N steps` group.
- Plain checkpoints: finish refused, closed explore, turn summary, coach, verification recorded.
- Harness tails glued onto the answer: `Guardrail:`, `Experiment loop:`, `### Method coach`.

## Answer text

The bubble is `finalProse`: the last no-tool round (`trimmedSummary`). When that round is empty, the bubble is `proseSoFar` so the turn does not end blank. A non-empty `trimmedSummary` is not prefixed with earlier refused summaries.

`doneNote` and the method-coach section are not part of the string the chat paints. The coach still runs. Its summary, the guardrail line, and the experiment-loop line go to the transcript log only.

`submit_and_exit` still returns its summary. That summary is the answer.

## Where it changes

`toolTraces` restore tools only (`kind: 'tool'`). Thought, prose, and checkpoints live on the open turn's timeline. The webview filters that timeline. Stopping an emit is not enough for rows already pushed this turn.

| Piece | File | Change |
| --- | --- | --- |
| One paint order | `extensions/codeforge/src/views/chatViewHtml.ts` | `renderMessages` and `patchLastMessage` both paint actions (running row last), then the body. `keepLiveLast` must not move `.turn-live` below the body. A running row stays inside `.turn-tools`. |
| Hide the wait line once there is an answer or a running tool | same | `renderThinking` draws nothing when a tool is running or the answer body is non-empty. The 50 ms patch path uses the same rule. |
| Do not paint `prose` or harness rows | same | `groupTurnItems` skips `kind === 'prose'`. `turnToolsHtml` omits `t.harness` rows. No `harness-group`. `compact` and `attention` stay in the action block. |
| Clear the preamble even inside the throttle | `extensions/codeforge/src/views/chatView.ts` | `pushStreamingText('')` sets the pending body to empty immediately. Non-empty updates stay throttled to 50 ms. This function does not delete `liveStatus`. |
| Wait line is only the model request | same | Initial pending label is `Thinking`, not `Planning next moves`. `kind: 'thinking'` sets `liveStatus` to `Thinking` only when no tool on this turn is `running`. Tool events update the tool row and do not set `liveStatus`. On tool start, clear `liveStatus` so a finished tool is not followed by `Thinking`. `tickStallSuffix` does not append `· Ns`. Keep the source comment `never reset to generic Thinking`. |
| Loop status is not a chat line | same and `extensions/codeforge/src/agent/agentLoop.ts` | `onStatus` gains a visibility argument, `'chat'` or `'log'`. The observer still receives every call. `liveStatus` changes only for `'chat'` and for `''` (clear). The pre-request line at the `Thinking… (step` call is `'chat'`. Every other `onStatus` in the loop, including coach and subagent wrappers, is `'log'`. Default for a caller that omits the argument is `'log'`, so a missed call site cannot open a second line. |
| Blocked stays visible | `agentLoop.ts` | The finish checkpoint with label `Blocked` sets `attention: true`. `Turn summary` does not. |
| Answer without harness tails | `agentLoop.ts` | The return value painted by the chat is `finalProse` (or the submit summary). Append `doneNote` and `### Method coach` to the transcript log, not to that return value. |
| Dead prose emit | `agentLoop.ts` (~6316) | Remove the `kind: 'prose'` emit. `visibleToolRoundText` already clears `assistantContent` on a tool round, so the emit does not fire today. `onStreamingText('')` stays, and the host honors it inside the throttle. |

`isHarnessActivity` stays the flag the host sets. The webview stops drawing those rows. Compaction stays `kind: 'compact'` and is not harness.

Gates, the oracle, and tool schemas do not change.

## Tests

- `tests/unit/live-last.test.ts` — a `prose` item produces no row. Thought, then `Read (2 completed)`, stay in that order. The running-row case stays: the live row is only the running tool. Add a helper both paint paths call, and assert that a pending turn and a settled turn put the action block before the body.
- `tests/unit/harness-fold.test.ts` — the context row is absent, the read row and the `attention` checkpoint remain, and there is no `harness-group`. The compaction case no longer expects a harness group. It still expects `compact-divider` and `Context compacted` in the action block. `isHarnessActivity` assertions stay.
- `tests/unit/activity-ui.test.ts` — replace the ban on hiding the wait line when the body has text. The new contract: the wait line is omitted when a tool is running or the body is non-empty. `pushStreamingText` still must not delete `liveStatus`. Assert that an empty stream applies before the 50 ms throttle. Keep `never reset to generic Thinking`.
- `tests/unit/agent-loop/streaming-text.test.ts` — the no-tool reply still streams growing prefixes. Add a scripted tool round whose streamed preamble is followed by `''`, and expect the last streamed value to be empty.

Search the diff for `stub`, `TODO`, `TBD`, `Coming soon`, `NotImplemented`, and `placeholder` before finishing.

## Done when

- A tool round does not leave its planning text in the answer. The closed Thought row may hold it. After tools start, the bubble does not keep the streamed preamble, including when the clear arrives inside 50 ms of the last token.
- Between tools the transcript shows the last finished row. It does not show `Planning next moves`, `Continue:`, or `Thinking`.
- The next model request may show one `Thinking` line until a tool starts or the answer body gets text.
- Finishing the turn does not move the answer above or below the actions. The running row does not jump from below the body to above it.
- A turn with only harness checkpoints shows actions, the answer, and any `attention` line, including Blocked. No Harness group.
- The bubble does not contain `Guardrail:`, `Experiment loop:`, or `### Method coach`.
- `npm run test:unit` covers the four test files above.
