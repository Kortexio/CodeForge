# Chat transcript flow

Branch: `feat/chat-transcript-flow`

Match the Codex / Cline / Cursor transcript. One turn paints as a tool group, then the answer. The control loop stays out of the chat.

The edit review card (file, diff, +/−) is a later change. This branch does not add it. Edits and shell commands stay as their own rows, outside the read/search group.

## What the user sees

While the turn runs and after it settles, the order is the same:

1. Collapsed reads and searches (`Read (N completed)`, `Search (N completed)`).
2. Edit and shell rows, each on its own line. The row that is still running is the last of these.
3. The answer, only from a model round that has no tool calls.
4. One `Context compacted` divider when a compact finishes.
5. A checkpoint marked `attention` (oracle red, model error, truncation stop).

Absent from the chat:

- Planning text from a round that also called tools (`kind: 'prose'` / `step-prose`).
- A second status line (`Planning next moves`, `Thinking… · 12s`) next to a tool row, or between tools.
- The `Harness · N steps` group.
- Plain checkpoints: finish refused, closed explore, turn summary, coach, verification recorded.

`Thinking` is allowed only while the model request is in flight and no tool row is running. It is one line. It does not return between tools.

## Where it changes

The renderer drops rows. The loop keeps emitting them for telemetry and the output channel. Old sessions restore `toolTraces` into the timeline, so hiding has to happen in the webview, not only at emit time.

| Piece | File | Change |
| --- | --- | --- |
| Do not paint `prose` | `extensions/codeforge/src/views/chatViewHtml.ts` | `groupTurnItems` skips `kind === 'prose'`. Remove the `step-prose` branch. |
| Do not paint harness rows | same | `turnToolsHtml` omits `t.harness` rows. No `harness-group`. `compact` and `attention` stay. |
| Stable order | same, `renderMessages` | Pending and settled both render tools (running row last), then the body. The body is not inserted above the running row. |
| One wait line | `extensions/codeforge/src/views/chatView.ts` | `setPendingLiveStatus` sets `Thinking` only when no tool on this turn is `running` and the label is a model wait. Tool labels update the tool row only. `tickStallSuffix` does not append `· Ns` onto a planning line. |
| Ignore prose events | same, `pushActivity` | `kind === 'prose'` returns without a timeline row. |
| Stop the duplicate emit | `extensions/codeforge/src/agent/agentLoop.ts` (~6316) | Remove the `onActivity({ kind: 'prose' })` after a tool batch. `visibleToolRoundText` already keeps that text out of the answer. Streaming still retracts the preview when tool calls arrive (`retractPreviewForTools`). |

`isHarnessActivity` stays as the flag the host sets. The webview stops drawing those rows. Compaction stays `kind: 'compact'` and is not harness.

The answer string is unchanged: the loop still returns the last round that had no tool calls (`finalProse`). This branch does not change gates, the oracle, or tool schemas.

## Tests

Update the webview tests that lock the old paint:

- `tests/unit/live-last.test.ts` — the case “interleaves … and a user-facing line” expects `step-prose` and `Baseline is green.` After the change, a `prose` item produces no row. Thought, then `Read (2 completed)`, still in that order. The running-row case stays: the live row is only the running tool.
- `tests/unit/harness-fold.test.ts` — “folds harness steps into a closed group” expects `Harness · 1 step`. After the change, the context row is absent, the read row and the `attention` checkpoint remain, and there is no `harness-group`. The compaction divider test stays. `isHarnessActivity` assertions stay (the flag is still set; it is just not drawn).

Add one assertion that a pending render and a settled render of the same items put the tool block before the body in both.

Search the diff for `stub`, `TODO`, `TBD`, `Coming soon`, `NotImplemented`, and `placeholder` before finishing.

## Done when

- A tool round does not leave a paragraph in the step list, and the bubble does not keep the streamed preamble after tools start.
- Between tools the transcript shows the last finished row, not `Planning next moves`.
- Finishing the turn does not move the answer above or below the tools.
- A turn with only harness checkpoints shows tools, the answer, and any `attention` line. No Harness group.
- `npm run test:unit` covers `live-last.test.ts` and `harness-fold.test.ts`.
