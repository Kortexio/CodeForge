/**
 * Webview HTML/CSS/JS for the Agent chat panel (Llama-UI inspired).
 * All user-facing strings are English.
 */

import { stripOperationalFooter } from './assistantContent';
import { stripCheckpointForChat } from '../agent/structuredCompaction';

export interface ChatViewAssets {
	cspSource: string;
	cspNonce: string;
	markedJs: string;
	hljsJs: string;
	dompurifyJs: string;
	hljsCss: string;
	katexJs: string;
	katexCss: string;
	katexAutoRenderJs: string;
	mermaidJs: string;
}

export function getChatViewHtml(assets: ChatViewAssets): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${assets.cspSource} https: data:; style-src ${assets.cspSource} 'unsafe-inline'; script-src ${assets.cspSource} 'nonce-${assets.cspNonce}'; font-src ${assets.cspSource} data:;">
<title>CodeForge AI</title>
<link rel="stylesheet" href="${assets.hljsCss}" />
<style>
  :root { --gap: 8px; --radius: 8px; }
  * { box-sizing: border-box; }
  html, body {
    height: 100%; margin: 0;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
  }
  body { display: flex; flex-direction: column; padding: 0; }
  .tab-strip {
    flex-shrink: 0; display: flex; align-items: stretch; gap: 2px;
    padding: 4px 6px 0; border-bottom: 1px solid var(--vscode-panel-border);
    overflow-x: auto; background: var(--vscode-sideBar-background);
  }
  .tab {
    display: inline-flex; align-items: center; gap: 4px; max-width: 140px;
    padding: 5px 8px; border: 1px solid transparent; border-bottom: 0;
    border-radius: 6px 6px 0 0; background: transparent; color: var(--vscode-descriptionForeground);
    font: inherit; font-size: 0.78em; cursor: pointer; white-space: nowrap;
  }
  .tab.active {
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background, var(--vscode-input-background));
    border-color: var(--vscode-panel-border);
  }
  .tab .title { overflow: hidden; text-overflow: ellipsis; }
  .tab .close {
    border: 0; background: transparent; color: inherit; cursor: pointer;
    padding: 0 2px; line-height: 1; opacity: 0.6; font: inherit;
  }
  .tab .close:hover { opacity: 1; color: var(--vscode-errorForeground, #f48771); }
  .tab-add {
    border: 0; background: transparent; color: var(--vscode-descriptionForeground);
    cursor: pointer; padding: 4px 8px; font: inherit; font-size: 1em;
  }
  .tab-add:hover { color: var(--vscode-foreground); }
  .messages {
    flex: 1; overflow-y: auto; padding: 12px 10px 8px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .messages.hidden { display: none; }
  .empty {
    margin: auto; text-align: center; color: var(--vscode-descriptionForeground);
    max-width: 300px; line-height: 1.45;
  }
  .empty h1 { font-size: 1.15rem; font-weight: 600; color: var(--vscode-foreground); margin: 0 0 8px; }
  .empty .sparkle { font-size: 1.6rem; margin-bottom: 6px; opacity: 0.9; }
  .empty .cta-row { display: flex; flex-direction: column; gap: 8px; margin-top: 14px; }
  .empty .cta {
    border: 0; border-radius: 6px; padding: 8px 12px; font: inherit; cursor: pointer;
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
  }
  .empty .cta.secondary {
    background: transparent; color: var(--vscode-textLink-foreground);
    border: 1px solid var(--vscode-panel-border);
  }
  .empty .disclaimer { font-size: 0.78em; margin-top: 10px; opacity: 0.85; }
  .empty kbd {
    font-family: var(--vscode-editor-font-family); font-size: 0.85em;
    border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 1px 5px;
    background: var(--vscode-input-background);
  }
  .msg { padding: 0; line-height: 1.45; max-width: 100%; }
  .msg.user {
    align-self: stretch; max-width: 100%; margin: 2px 0 8px;
    position: relative;
  }
  .msg.user .bubble {
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 14px; padding: 10px 14px;
  }
  .msg.user .restore-row {
    display: flex; justify-content: flex-end; margin-top: 4px;
  }
  .msg.user .restore-btn {
    border: 0; background: transparent; color: var(--vscode-descriptionForeground);
    font: inherit; font-size: 0.72em; cursor: pointer; padding: 0 2px;
  }
  .msg.user .restore-btn:hover { color: var(--vscode-textLink-foreground); text-decoration: underline; }
  .msg.assistant {
    align-self: stretch; background: transparent; border: 0;
    padding: 4px 2px 8px; max-width: 100%;
  }
  .msg.pending { opacity: 1; }
  .role {
    font-size: 0.72em; color: var(--vscode-descriptionForeground);
    margin-bottom: 4px; letter-spacing: 0.02em;
  }
  .msg.user .role { display: none; }
  .msg-meta { display: none; }
  .msg-meta .model { font-weight: 600; color: var(--vscode-foreground); margin-right: 6px; }
  .msg-body { word-wrap: break-word; overflow-wrap: anywhere; }
  /* Live model prose while the turn runs: no layout jump when the final reply lands. */
  .msg-body.streaming { opacity: 0.98; }
  .msg-body.streaming::after {
    content: '▍';
    margin-left: 1px;
    opacity: 0.55;
    animation: blink 1s steps(1) infinite;
  }
  @keyframes blink { 50% { opacity: 0; } }
  .msg.user .msg-body { white-space: pre-wrap; }
  .steer-note {
    margin: 6px 0 8px;
    background: var(--vscode-input-background);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 14px;
    padding: 8px 12px;
  }
  .steer-note .steer-label {
    display: block;
    font-size: 0.72em;
    color: var(--vscode-descriptionForeground);
    margin-bottom: 4px;
  }
  .steer-note .msg-body { white-space: pre-wrap; }
  .md > :first-child { margin-top: 0; }
  .md > :last-child { margin-bottom: 0; }
  .md p { margin: 0.55em 0; }
  .md h1, .md h2, .md h3, .md h4 {
    margin: 0.85em 0 0.35em; font-weight: 600; line-height: 1.3;
  }
  .md h1 { font-size: 1.2em; }
  .md h2 { font-size: 1.1em; }
  .md h3, .md h4 { font-size: 1em; }
  .md ul, .md ol { margin: 0.4em 0; padding-left: 1.35em; }
  .md li { margin: 0.15em 0; }
  .md li::marker { color: var(--vscode-descriptionForeground); }
  .md blockquote {
    margin: 0.5em 0; padding: 0.15em 0 0.15em 0.75em;
    border-left: 3px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground);
  }
  .md hr { border: 0; border-top: 1px solid var(--vscode-panel-border); margin: 0.75em 0; }
  .md a { color: var(--vscode-textLink-foreground); text-decoration: none; }
  .md a:hover { text-decoration: underline; }
  .md code {
    font-family: var(--vscode-editor-font-family); font-size: 0.9em;
    background: var(--vscode-textCodeBlock-background, var(--vscode-input-background));
    border: 1px solid var(--vscode-panel-border);
    border-radius: 4px; padding: 0.05em 0.35em;
  }
  .md strong { font-weight: 600; }
  .md table { border-collapse: collapse; width: 100%; font-size: 0.9em; }
  .md th, .md td { border: 1px solid var(--vscode-panel-border); padding: 4px 8px; }
  .md .table-wrap { overflow-x: auto; margin: 0.55em 0; }
  .code-block {
    margin: 0.55em 0; border: 1px solid var(--vscode-panel-border); border-radius: 6px;
    background: var(--vscode-textCodeBlock-background, var(--vscode-input-background));
    overflow: hidden;
  }
  .code-toolbar {
    display: flex; align-items: center; gap: 6px; padding: 4px 8px;
    border-bottom: 1px solid var(--vscode-panel-border); font-size: 0.72em;
    color: var(--vscode-descriptionForeground);
  }
  .code-toolbar .lang { flex: 1; text-transform: lowercase; }
  .code-toolbar button {
    border: 0; background: transparent; color: inherit; cursor: pointer;
    font: inherit; padding: 2px 6px; border-radius: 4px;
  }
  .code-toolbar button:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-foreground); }
  .code-block pre {
    margin: 0; padding: 8px 10px; overflow: auto; max-height: 320px;
  }
  .code-block pre code { border: 0; background: transparent; padding: 0; font-size: 0.85em; white-space: pre; }
  .mermaid-wrap {
    margin: 0.55em 0; padding: 8px; overflow: auto;
    border: 1px solid var(--vscode-panel-border); border-radius: 6px;
    background: var(--vscode-editor-background, var(--vscode-input-background));
  }
  .thinking {
    margin: 0 0 8px; border-radius: 8px; overflow: hidden;
  }
  .thinking > summary {
    list-style: none; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
    padding: 6px 10px; border-radius: 8px; font-size: 0.85em;
    background: var(--vscode-input-background); border: 1px solid var(--vscode-panel-border);
    color: var(--vscode-foreground);
  }
  .thinking > summary::-webkit-details-marker { display: none; }
  .thinking .spin { display: inline-block; animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .thinking .body {
    margin: 6px 0 4px; padding: 2px 0 2px 12px;
    border-left: 2px solid color-mix(in srgb, var(--vscode-foreground) 20%, transparent);
    color: var(--vscode-descriptionForeground); font-size: 0.9em;
  }
  /* Cursor-style: muted Now line when no tool is running. */
  .thinking-live {
    margin: 2px 0 8px;
    padding: 0;
    color: var(--vscode-descriptionForeground);
    font-size: 0.92em;
    line-height: 1.4;
    opacity: 0.9;
  }
  .thinking-live .spin-arc {
    display: inline-block; width: 0.75em; height: 0.75em; margin-right: 6px;
    border: 1.5px solid var(--vscode-descriptionForeground);
    border-right-color: transparent; border-radius: 50%;
    vertical-align: -0.05em; animation: spin 0.8s linear infinite;
  }
  .continue-row { margin: 8px 0 4px; }
  .continue-btn {
    font: inherit; font-size: 12px; font-weight: 600;
    padding: 6px 14px; border-radius: 6px; cursor: pointer;
    border: 1px solid var(--vscode-button-border, transparent);
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }
  .continue-btn:hover { background: var(--vscode-button-hoverBackground); }
  .msg-actions {
    display: flex; align-items: center; gap: 2px; margin-top: 4px; opacity: 0.55;
  }
  .msg.assistant:hover .msg-actions, .msg-actions:focus-within { opacity: 1; }
  .msg-actions button {
    border: 0; background: transparent; color: var(--vscode-descriptionForeground);
    cursor: pointer; width: 26px; height: 26px; border-radius: 4px;
    display: grid; place-items: center; font: inherit; font-size: 0.85em; padding: 0;
    position: relative;
  }
  .msg-actions button:hover {
    background: var(--vscode-list-hoverBackground); color: var(--vscode-foreground);
  }
  .gauge-pop {
    display: none; position: absolute; bottom: 110%; left: 0; z-index: 8;
    min-width: 160px; padding: 8px 10px; text-align: left;
    background: var(--vscode-editorWidget-background, var(--vscode-input-background));
    border: 1px solid var(--vscode-panel-border); border-radius: 8px;
    box-shadow: 0 4px 16px rgba(0,0,0,0.3); font-size: 0.78em; color: var(--vscode-foreground);
    white-space: normal;
  }
  .msg-actions button:hover .gauge-pop, .msg-actions button:focus .gauge-pop { display: block; }
  .gauge-pop b { display: block; margin-bottom: 2px; }
  .gauge-pop ul { margin: 0 0 6px; padding-left: 1.1em; color: var(--vscode-descriptionForeground); }

  .turn-tools { display: flex; flex-direction: column; gap: 1px; margin: 2px 0 8px; align-self: stretch; }
  .step-prose {
    margin: 8px 0 10px; font-size: 0.95em; line-height: 1.55;
    color: var(--vscode-foreground);
  }
  .step-row.thought { opacity: 0.88; }
  .step-row.thought .step-target {
    color: var(--vscode-descriptionForeground); cursor: default;
  }
  .step-row.thought .step-target:hover { text-decoration: none; }
  .step-row {
    font-size: 0.8em; color: var(--vscode-descriptionForeground);
    padding: 2px 2px; line-height: 1.45;
  }
  .step-row summary, .step-row > .step-line {
    list-style: none; cursor: default; display: flex; align-items: baseline; gap: 6px;
  }
  .step-row summary { cursor: pointer; }
  .step-row summary::-webkit-details-marker { display: none; }
  .harness-group, .done-group { margin: 2px 0; }
  .harness-group > summary, .done-group > summary {
    cursor: pointer; list-style: none; font-size: 0.8em; padding: 2px 2px;
    color: var(--vscode-descriptionForeground); opacity: 0.8;
  }
  .harness-group > summary::-webkit-details-marker, .done-group > summary::-webkit-details-marker { display: none; }
  .harness-group > summary::before, .done-group > summary::before { content: '▸ '; }
  .harness-group[open] > summary::before, .done-group[open] > summary::before { content: '▾ '; }
  .compact-divider {
    display: flex; align-items: center; gap: 8px; margin: 6px 0 8px;
    font-size: 0.8em; color: var(--vscode-descriptionForeground); opacity: 0.9;
    user-select: none;
  }
  .compact-divider::before, .compact-divider::after {
    content: ''; flex: 1; height: 1px; background: var(--vscode-widget-border, rgba(127,127,127,0.35));
  }
  .compact-divider.running { color: var(--vscode-textLink-foreground); }
  .step-row .chev {
    opacity: 0.55; flex-shrink: 0; width: 0.9em; text-align: center;
    display: inline-flex; align-items: center; justify-content: center;
  }
  .step-row .verb { color: var(--vscode-descriptionForeground); }
  .step-row .step-target {
    color: var(--vscode-textLink-foreground); cursor: pointer; text-decoration: none;
  }
  .step-row .step-target:hover { text-decoration: underline; }
  .step-row .body {
    margin: 2px 0 4px 1.4em; white-space: pre-wrap; max-height: 120px; overflow: auto;
    font-size: 0.95em; opacity: 0.9;
  }
  .step-row:not([open]) > .body { display: none; }
  .step-row.running { color: var(--vscode-foreground); }
  .step-row.running .chev {
    opacity: 1; width: 0.75em; height: 0.75em; border-radius: 50%;
    border: 1.5px solid var(--vscode-charts-blue, #3794ff);
    border-right-color: transparent; animation: spin 0.8s linear infinite;
    color: transparent; font-size: 0;
  }
  .step-row.running .verb { color: var(--vscode-foreground); }
  .shell-card {
    margin: 6px 0; border: 1px solid var(--vscode-panel-border);
    border-radius: 10px; background: var(--vscode-editor-background);
    overflow: hidden;
  }
  .shell-card > summary {
    list-style: none; cursor: pointer; display: flex; align-items: baseline; gap: 8px;
    padding: 8px 10px; font-size: 0.86em;
  }
  .shell-card > summary::-webkit-details-marker { display: none; }
  .shell-card .shell-desc { color: var(--vscode-foreground); }
  .shell-card .shell-cmd {
    color: var(--vscode-descriptionForeground); font-family: var(--vscode-editor-font-family);
    font-size: 0.92em; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .shell-card .shell-output {
    margin: 0 10px 10px; padding: 8px 10px; border-radius: 8px;
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-sideBar-background);
    color: var(--vscode-descriptionForeground);
    font-family: var(--vscode-editor-font-family); font-size: 0.78em;
    white-space: pre-wrap; max-height: 160px; overflow: auto;
  }
  .explore-line {
    margin: 8px 2px; font-size: 0.86em; color: var(--vscode-descriptionForeground);
  }
  .explore-line > summary {
    list-style: none; cursor: pointer; display: flex; align-items: baseline; gap: 6px;
  }
  .explore-line > summary::-webkit-details-marker { display: none; }
  .explore-line .body {
    margin: 2px 0 4px 1.4em; white-space: pre-wrap; max-height: 120px; overflow: auto;
    font-size: 0.95em; opacity: 0.9;
  }

  .canvas-panel {
    display: none; flex: 1; flex-direction: column; min-height: 0;
    padding: 8px 10px; gap: 8px;
  }
  .canvas-panel.visible { display: flex; }
  .canvas-head {
    display: flex; align-items: center; gap: 6px; flex-shrink: 0;
  }
  .canvas-head strong { flex: 1; font-size: 0.9em; }
  .canvas-head button {
    border: 1px solid var(--vscode-panel-border); background: var(--vscode-input-background);
    color: var(--vscode-foreground); border-radius: 6px; padding: 3px 10px;
    font: inherit; font-size: 0.8em; cursor: pointer;
  }
  .canvas-code, .canvas-out {
    width: 100%; border: 1px solid var(--vscode-panel-border); border-radius: 6px;
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    font-family: var(--vscode-editor-font-family); font-size: 0.85em; padding: 8px;
    resize: vertical;
  }
  .canvas-code { flex: 1; min-height: 120px; }
  .canvas-out { flex: 1; min-height: 80px; white-space: pre-wrap; overflow: auto; }

  .changes-bar-wrap {
    display: none;
    flex-direction: column;
    gap: 4px;
    padding: 6px 10px;
    border-top: 1px solid var(--vscode-panel-border);
    background: var(--vscode-sideBar-background);
  }
  .changes-bar-wrap.visible { display: flex; }
  .changes-file-list { display: none; flex-direction: column; gap: 2px; max-height: 140px; overflow: auto; }
  .changes-file-list.open { display: flex; }
  #changesSummary { cursor: pointer; }
  .changes-file {
    display: flex; align-items: center; gap: 6px;
    font-size: 12px; color: var(--vscode-foreground);
  }
  .changes-file .path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .changes-file button {
    font-size: 11px; padding: 1px 6px; cursor: pointer;
    background: transparent; border: 1px solid var(--vscode-button-secondaryBackground);
    color: var(--vscode-foreground); border-radius: 3px;
  }
  .changes-file button.accept { border-color: var(--vscode-testing-iconPassed, #73c991); }
  .changes-file button.reject { border-color: var(--vscode-testing-iconFailed, #f14c4c); }
  .changes-bar {
    display: none; flex-shrink: 0; align-items: center; gap: 8px;
    margin: 0 10px 6px; padding: 6px 10px;
    border: 1px solid var(--vscode-panel-border); border-radius: 8px;
    background: var(--vscode-input-background); font-size: 0.8em;
  }
  .changes-bar.visible { display: flex; }
  .changes-bar .summary { flex: 1; color: var(--vscode-descriptionForeground); }
  .changes-bar .plus { color: var(--vscode-testing-iconPassed, #73c991); }
  .changes-bar .minus { color: var(--vscode-testing-iconFailed, #f14c4c); }
  .changes-bar button {
    border: 1px solid var(--vscode-panel-border); background: transparent;
    color: var(--vscode-foreground); border-radius: 6px; padding: 3px 10px;
    font: inherit; font-size: 0.95em; cursor: pointer;
  }
  .changes-bar button.primary {
    background: var(--vscode-button-secondaryBackground, var(--vscode-input-background));
  }

  .composer {
    flex-shrink: 0; border-top: 1px solid var(--vscode-panel-border);
    padding: 10px; display: flex; flex-direction: column; gap: 8px;
    background: var(--vscode-sideBar-background);
  }
  .composer-box {
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    background: var(--vscode-input-background); border-radius: 10px; padding: 8px 10px 6px;
    position: relative;
  }
  .drop-overlay {
    display: none; position: fixed; inset: 0; z-index: 50;
    background: color-mix(in srgb, var(--vscode-focusBorder) 14%, transparent);
    align-items: center; justify-content: center; font-size: 0.95em;
    color: var(--vscode-foreground); pointer-events: none;
  }
  .drop-overlay .drop-overlay-box {
    border: 2px dashed var(--vscode-focusBorder); border-radius: 10px;
    background: var(--vscode-sideBar-background); padding: 18px 24px;
  }
  .drop-overlay.show { display: flex; }
  textarea#messageInput {
    width: 100%; min-height: 56px; max-height: 160px; resize: vertical; border: 0;
    outline: none; background: transparent; color: var(--vscode-input-foreground);
    font: inherit; line-height: 1.4;
  }
  .attach-row { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 4px; }
  .attach-chip {
    font-size: 0.72em; border: 1px solid var(--vscode-panel-border);
    border-radius: 999px; padding: 2px 8px; color: var(--vscode-descriptionForeground);
    display: inline-flex; align-items: center; gap: 4px; max-width: 100%;
  }
  .attach-chip .kind { opacity: 0.7; }
  .msg-chips { margin: 4px 0 0; }
  .msg-chip.clickable { cursor: pointer; }
  .msg-chip.clickable:hover { color: var(--vscode-textLink-foreground); }
  .attach-chip button {
    border: 0; background: transparent; color: inherit; cursor: pointer;
    padding: 0 2px; font: inherit; line-height: 1;
  }
  /* Cursor-like: left chips shrink/scroll; send stays pinned on the right. */
  .composer-actions {
    display: flex; align-items: center; gap: 8px; margin-top: 2px;
    flex-wrap: nowrap; min-width: 0; min-height: 28px;
  }
  .composer-actions-main {
    display: flex; align-items: center; gap: 2px; flex: 1 1 auto; min-width: 0;
    overflow-x: auto; scrollbar-width: none;
  }
  .composer-actions-main::-webkit-scrollbar { display: none; }
  .composer-actions-end {
    display: flex; align-items: center; gap: 0; flex: 0 0 auto; margin-left: auto;
  }
  .composer-actions .icon-btn,
  .composer-actions .perm-chip {
    border: 0; background: transparent;
  }
  .chip, .icon-btn, .perm-chip, .mode-chip, .model-chip {
    border: 1px solid var(--vscode-panel-border); background: var(--vscode-input-background);
    color: var(--vscode-foreground); border-radius: 999px; padding: 3px 10px;
    font: inherit; font-size: 0.78em; cursor: pointer; max-width: 160px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex-shrink: 0;
  }
  .model-chip {
    flex: 0 1 auto; min-width: 0; max-width: 220px;
    border: 0; background: transparent; padding: 0 8px;
    height: 28px; font-size: 13px; font-weight: 500;
  }
  .mode-chip {
    border: 0; height: 28px; padding: 0 10px; font-size: 13px; font-weight: 500;
    background: color-mix(in srgb, var(--vscode-foreground) 8%, transparent);
  }
  .perm-chip {
    height: 28px; padding: 0 8px; font-size: 12px; font-weight: 500;
    color: var(--vscode-descriptionForeground);
  }
  .chat-pop {
    display: none; position: fixed; z-index: 40; width: 260px; padding: 4px 0;
    background: var(--vscode-editorWidget-background, var(--vscode-input-background));
    border: 1px solid var(--vscode-panel-border); border-radius: 10px;
    box-shadow: 0 8px 28px rgba(0,0,0,0.35);
  }
  .chat-pop.open { display: block; }
  .model-menu-row {
    position: relative; display: flex; align-items: center; justify-content: space-between;
    gap: 12px; padding: 10px 14px; cursor: pointer; font-size: 0.84em;
  }
  .model-menu-row:hover, .model-menu-row.open { background: var(--vscode-list-hoverBackground); }
  .model-menu-row .val {
    color: var(--vscode-descriptionForeground);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 150px;
  }
  .model-menu-sep { height: 1px; background: var(--vscode-panel-border); margin: 4px 0; }
  .model-flyout {
    display: none; position: fixed; z-index: 41;
    width: 220px; max-height: 280px; overflow: auto; padding: 4px 0;
    background: var(--vscode-editorWidget-background, var(--vscode-input-background));
    border: 1px solid var(--vscode-panel-border); border-radius: 10px;
    box-shadow: 0 8px 28px rgba(0,0,0,0.35);
  }
  .model-menu-row:hover > .model-flyout,
  .model-menu-row.open > .model-flyout { display: block; }
  .model-flyout button {
    display: flex; width: 100%; align-items: center; justify-content: flex-start;
    gap: 8px; border: 0; background: transparent; color: inherit; font: inherit;
    font-size: 0.95em; text-align: left; padding: 10px 12px; cursor: pointer;
  }
  .model-flyout button span:last-child {
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .model-flyout button:hover { background: var(--vscode-list-hoverBackground); }
  .model-flyout button .mark { width: 1em; }
  .icon-btn.active {
    outline: 1px solid var(--vscode-focusBorder);
    background: var(--vscode-toolbar-hoverBackground);
  }
  .icon-btn {
    width: 28px; height: 28px; padding: 0; display: grid; place-items: center; border-radius: 6px;
  }
  .composer-actions .icon-btn {
    width: 28px; height: 28px; border-radius: 8px;
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
  }
  .composer-actions .icon-btn svg {
    width: 20px; height: 20px; display: block;
  }
  .send svg, .stop svg {
    width: 14px; height: 14px; display: block;
  }
  .composer-actions .icon-btn:hover {
    background: color-mix(in srgb, var(--vscode-foreground) 8%, transparent);
  }
  .send, .stop, .ctx-ring { flex-shrink: 0; }
  .mode-item {
    display: flex; width: 100%; align-items: center; gap: 8px;
    border: 0; background: transparent; color: inherit; font: inherit;
    font-size: 0.84em; text-align: left; padding: 10px 12px; cursor: pointer;
  }
  .mode-item:hover, .mode-item.active { background: var(--vscode-list-hoverBackground); }
  .mode-item .mark { width: 1em; flex: 0 0 auto; }
  .mode-item .name { font-weight: 600; }
  .mode-item .val {
    margin-left: auto; color: var(--vscode-descriptionForeground);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px;
  }
  .slash-menu {
    display: none; position: absolute; left: 8px; right: 8px; bottom: 100%;
    margin-bottom: 4px; max-height: 180px; overflow: auto; z-index: 5;
    background: var(--vscode-editorWidget-background, var(--vscode-input-background));
    border: 1px solid var(--vscode-panel-border); border-radius: 8px;
    box-shadow: 0 4px 16px rgba(0,0,0,0.25);
  }
  .slash-menu.open { display: block; }
  .slash-item {
    display: flex; gap: 8px; padding: 7px 10px; cursor: pointer; font-size: 0.85em;
  }
  .slash-item:hover, .slash-item.active { background: var(--vscode-list-hoverBackground); }
  .slash-item .name { font-weight: 600; min-width: 100px; }
  .slash-item .desc { color: var(--vscode-descriptionForeground); }
  .spacer { flex: 1; min-width: 4px; }
  .ctx-ring {
    width: 28px; height: 28px; border-radius: 50%; position: relative;
    display: none; align-items: center; justify-content: center;
    color: var(--vscode-descriptionForeground); cursor: default; flex-shrink: 0;
  }
  .ctx-ring.visible { display: inline-flex; }
  .ctx-ring svg { width: 18px; height: 18px; display: block; }
  .ctx-ring #ctxPct {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); border: 0;
  }
  .index-badge {
    display: none; align-items: center; font-size: 0.7em;
    color: var(--vscode-descriptionForeground); white-space: nowrap;
    max-width: 9.5em; overflow: hidden; text-overflow: ellipsis;
  }
  .index-badge.visible { display: inline-flex; }
  .thrash-badge {
    display: none; align-items: center; font-size: 0.68em;
    color: var(--vscode-descriptionForeground); white-space: nowrap;
    max-width: 11em; overflow: hidden; text-overflow: ellipsis;
  }
  .thrash-badge.visible { display: inline-flex; }
  .send, .stop {
    border: 0; border-radius: 50%; width: 26px; height: 26px; font: inherit; cursor: pointer;
    display: grid; place-items: center; padding: 0; margin-left: 2px;
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
  }
  .stop {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
  }
  .send:disabled { opacity: 0.5; cursor: default; }
  .queue-panel {
    display: none; flex-direction: column; gap: 6px;
    border: 1px solid var(--vscode-panel-border); border-radius: 8px;
    padding: 8px; background: var(--vscode-input-background);
  }
  .queue-panel.visible { display: flex; }
  .queue-head {
    display: flex; align-items: center; gap: 8px;
    font-size: 0.78em; color: var(--vscode-descriptionForeground);
  }
  .queue-head strong { color: var(--vscode-foreground); font-weight: 600; }
  .queue-head .spacer { flex: 1; }
  .queue-head button {
    border: 0; background: transparent; color: var(--vscode-textLink-foreground);
    cursor: pointer; font: inherit; font-size: 0.95em; padding: 0;
  }
  .queue-item {
    display: flex; align-items: flex-start; gap: 8px;
    padding: 6px 8px; border-radius: 6px;
    background: color-mix(in srgb, var(--vscode-sideBar-background) 70%, transparent);
    border: 1px solid var(--vscode-panel-border);
    font-size: 0.82em; line-height: 1.35;
  }
  .queue-item .idx { color: var(--vscode-descriptionForeground); min-width: 1.2em; flex-shrink: 0; }
  .queue-item .qtext {
    flex: 1; white-space: pre-wrap; word-break: break-word;
    max-height: 3.6em; overflow: hidden;
  }
  .queue-item button {
    border: 0; background: transparent; color: var(--vscode-descriptionForeground);
    cursor: pointer; font: inherit; line-height: 1; padding: 0 2px; flex-shrink: 0;
  }
  .queue-item button:hover { color: var(--vscode-errorForeground, #f48771); }
  .toast-busy {
    display: none; margin: 4px 10px 0; padding: 4px 8px; font-size: 0.75em;
    color: var(--vscode-descriptionForeground);
  }
  .toast-busy.visible { display: block; }
  .ask-user {
    display: none; margin: 0 10px 8px; padding: 10px 12px;
    border: 1px solid var(--vscode-panel-border); border-radius: 8px;
    background: var(--vscode-editor-background, var(--vscode-input-background));
  }
  .ask-user.visible { display: block; }
  .ask-user-q { font-size: 0.92em; margin-bottom: 8px; white-space: pre-wrap; }
  .ask-user-options { display: flex; flex-direction: column; gap: 6px; }
  .ask-user-options button {
    text-align: left; border: 1px solid var(--vscode-panel-border); border-radius: 6px;
    background: var(--vscode-input-background); color: var(--vscode-foreground);
    padding: 6px 8px; cursor: pointer; font: inherit;
  }
  .ask-user-options button:hover, .ask-user-options button.selected {
    background: var(--vscode-list-hoverBackground);
  }
  .ask-user-free { display: none; gap: 6px; margin-top: 8px; }
  .ask-user-free.visible { display: flex; }
  .ask-user-free input {
    flex: 1; border: 1px solid var(--vscode-panel-border); border-radius: 6px;
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    padding: 6px 8px; font: inherit;
  }
  .ask-user-actions { display: flex; gap: 8px; margin-top: 8px; }
  .ask-user-actions button {
    border: 0; background: transparent; color: var(--vscode-textLink-foreground);
    cursor: pointer; font: inherit; padding: 2px 0;
  }
</style>
</head>
<body>
  <div class="drop-overlay" id="dropOverlay"><div class="drop-overlay-box">Drop files or images anywhere to attach</div></div>
  <div class="tab-strip" id="tabStrip" role="tablist"></div>
  <div class="toast-busy" id="busyToast">Agent is running — stop it before switching or branching.</div>

  <div class="messages" id="messages">
    <div class="empty" id="emptyState">
      <div class="sparkle">✦</div>
      <h1>Build with Agent</h1>
      <p>Plan, edit, and verify across your workspace.</p>
      <div class="cta-row">
        <button type="button" class="cta" id="ctaStart">Start building</button>
        <button type="button" class="cta secondary" id="ctaInstructions">Generate Agent Instructions</button>
      </div>
      <p class="disclaimer">AI responses may be inaccurate. <kbd>Ctrl</kbd>+<kbd>L</kbd> focus chat · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd> inline edit · <kbd>Tab</kbd> accept completion.</p>
    </div>
  </div>

  <div class="canvas-panel" id="canvasPanel">
    <div class="canvas-head">
      <strong>Python</strong>
      <button type="button" id="canvasRunBtn">Run</button>
      <button type="button" id="canvasStopBtn">Stop</button>
      <button type="button" id="canvasCloseBtn">Close</button>
    </div>
    <textarea class="canvas-code" id="canvasCode" spellcheck="false"></textarea>
    <pre class="canvas-out" id="canvasOut"></pre>
  </div>

  <div class="changes-bar-wrap" id="changesBarWrap" title="Tracks write/edit/delete tools only — shell edits are not recorded">
    <div class="changes-bar" id="changesBar">
      <span class="summary" id="changesSummary">0 files changed</span>
      <button type="button" id="undoAllBtn">Undo All</button>
      <button type="button" class="primary" id="reviewBtn">Review</button>
    </div>
    <div class="changes-file-list" id="changesFileList"></div>
  </div>

  <div class="ask-user" id="askUserCard" hidden>
    <div class="ask-user-q" id="askUserQuestion"></div>
    <div class="ask-user-options" id="askUserOptions"></div>
    <div class="ask-user-free" id="askUserFree">
      <input id="askUserInput" type="text" autocomplete="off" />
      <button type="button" id="askUserSend">Send</button>
    </div>
    <div class="ask-user-actions">
      <button type="button" id="askUserSubmit" hidden>Submit</button>
      <button type="button" id="askUserDismiss">Dismiss</button>
    </div>
  </div>

  <div class="composer">
    <div class="queue-panel" id="queuePanel" aria-live="polite">
      <div class="queue-head">
        <strong>Queue</strong>
        <span id="queueCount">0</span>
        <span class="spacer"></span>
        <button type="button" id="clearQueueBtn">Clear</button>
      </div>
      <div id="queueList"></div>
    </div>
    <div class="composer-box" id="composerBox">
      <div class="slash-menu" id="slashMenu"></div>
      <div class="slash-menu" id="atMenu"></div>
      <div class="attach-row" id="attachRow"></div>
      <textarea id="messageInput" placeholder="Plan, @ for context, / for commands"></textarea>
      <div class="composer-actions">
        <div class="composer-actions-main">
          <button type="button" class="mode-chip" id="modeChip" title="Switch mode (Shift+Tab)">Agent ▾</button>
          <button type="button" class="model-chip" id="modelChip" title="Model, effort, and context">model</button>
          <button type="button" class="perm-chip" id="permChip" title="Permissions">Default</button>
          <button type="button" class="icon-btn" id="attachBtn" title="Attach files · or drag & drop / paste images and files anywhere here" aria-label="Attach files"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.1 8.4 10.2 4.3a2.15 2.15 0 0 1 3.05 3.05L7.4 13.2a3.15 3.15 0 0 1-4.45-4.45l5.7-5.7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <button type="button" class="icon-btn" id="settingsBtn" title="Settings" aria-label="Settings">⚙</button>
        </div>
        <div class="composer-actions-end">
          <span class="index-badge" id="indexBadge" title="Workspace index"></span>
          <span class="thrash-badge" id="thrashBadge" title="Explore thrash"></span>
          <span class="ctx-ring" id="ctxRing" title="Context usage">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.4" opacity="0.35"/>
              <circle id="ctxArc" cx="8" cy="8" r="6.25" fill="none"
                stroke="currentColor" stroke-width="1.4"
                stroke-linecap="round" stroke-dasharray="39.27" stroke-dashoffset="39.27"
                transform="rotate(-90 8 8)"/>
            </svg>
            <span id="ctxPct">0%</span>
          </span>
          <button type="button" class="icon-btn" id="micBtn" title="Voice input (local)" aria-label="Voice input"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="6" y="1.6" width="4" height="7.2" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4.2 7.2a3.8 3.8 0 0 0 7.6 0M8 11v2.4M6 13.4h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button>
          <button class="send" id="sendButton" type="button" title="Send" aria-label="Send"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V3.5M8 3.5 4 7.5M8 3.5l4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        </div>
      </div>
    </div>
  </div>

  <div class="chat-pop" id="modeMenu" role="menu">
    <button type="button" class="mode-item active" data-mode="agent">
      <span class="mark">✓</span><span class="name">Agent</span><span class="val">Edits and runs tools</span>
    </button>
    <button type="button" class="mode-item" data-mode="plan">
      <span class="mark"></span><span class="name">Plan</span><span class="val">Explore and write a plan</span>
    </button>
    <button type="button" class="mode-item" data-mode="explore">
      <span class="mark"></span><span class="name">Explore</span><span class="val">Find in repo, no edits</span>
    </button>
    <button type="button" class="mode-item" data-mode="ask">
      <span class="mark"></span><span class="name">Ask</span><span class="val">Answer without tools</span>
    </button>
  </div>
  <div class="chat-pop model-menu" id="modelMenu" role="menu">
    <div class="model-menu-row" data-fly="context">
      <span>Context</span><span class="val" id="contextMenuVal">›</span>
      <div class="model-flyout" id="contextFlyout"></div>
    </div>
    <div class="model-menu-row" data-fly="effort">
      <span>Effort</span><span class="val" id="effortMenuVal">High ›</span>
      <div class="model-flyout" id="effortFlyout"></div>
    </div>
    <div class="model-menu-sep"></div>
    <div class="model-menu-row" data-fly="model">
      <span>Model</span><span class="val" id="modelMenuVal">›</span>
      <div class="model-flyout" id="modelFlyout"></div>
    </div>
  </div>

<script nonce="${assets.cspNonce}">
  // First script on the page: if a later script fails to parse or run, show one line instead of a dead chat.
  window.addEventListener('error', function (e) {
    var el = document.getElementById('scriptError');
    if (!el) {
      el = document.createElement('div');
      el.id = 'scriptError';
      el.setAttribute('role', 'alert');
      el.style.cssText = 'position:fixed;top:0;left:0;right:0;padding:6px 10px;background:#7a1f1f;color:#fff;font:12px sans-serif;z-index:9999;';
      (document.body || document.documentElement).appendChild(el);
    }
    el.textContent = 'Chat script error: ' + (e && e.message ? e.message : 'unknown') + '. Reload the window to recover.';
  });
</script>
<script nonce="${assets.cspNonce}" src="${assets.dompurifyJs}"></script>
<script nonce="${assets.cspNonce}" src="${assets.markedJs}"></script>
<script nonce="${assets.cspNonce}" src="${assets.hljsJs}"></script>
<script nonce="${assets.cspNonce}">
  const vscode = acquireVsCodeApi();
  const LAZY = {
    katexCss: ${JSON.stringify(assets.katexCss)},
    katexJs: ${JSON.stringify(assets.katexJs)},
    katexAutoRenderJs: ${JSON.stringify(assets.katexAutoRenderJs)},
    mermaidJs: ${JSON.stringify(assets.mermaidJs)},
  };
  let katexPromise = null;
  let mermaidPromise = null;
  let mode = 'agent';
  let permissions = 'default';
  let busy = false;
  let timeline = [];
  /** Signatures of the messages currently in the DOM (for incremental re-render). */
  let renderedSignatures = [];
  /** Timeline fingerprint at last full render — a new tool row must repaint the turn. */
  let renderedTimelineSig = '';
  let slashCommands = [];
  let hasAgentsMd = false;
  let slashOpen = false;
  let slashIndex = 0;
  let slashFiltered = [];
  let atOpen = false;
  let atIndex = 0;
  let atFiltered = [];
  let atQuery = null;
  let openEditorPaths = [];
  let modeMenuOpen = false;
  let modelMenuOpen = false;
  let composerPick = {
    model: '',
    configured: false,
    reasoningEffort: '',
    effortLabel: 'High',
    effortChoices: [],
    contextTokens: 0,
    contextLabel: '',
    contextChoices: [],
    modelChoices: [],
  };
  let attachmentCount = 0;
  let queuedItems = [];
  let busySend = 'queue';
  let contextUsage = null;
  let contextBadge = { indexed: 0, inContext: 0 };
  let protocolThrash = { exploreCalls: 0, exploreQueryRepeats: 0, exploreCapHits: 0 };
  let editSummary = null;
  let notepadNotes = [];
  let openTabs = [];
  let activeTabId = null;
  let canvasOpen = false;
  let pythonRunning = false;
  let ttsUtterance = null;
  const ttsSupported = typeof speechSynthesis !== 'undefined';

  const MODES = [
    { id: 'agent', label: 'Agent', desc: 'Edits and runs tools' },
    { id: 'plan', label: 'Plan', desc: 'Explore and write a plan' },
    { id: 'explore', label: 'Explore', desc: 'Find in repo — no edits/shell/oracle' },
    { id: 'ask', label: 'Ask', desc: 'Read/search/web — no edits' },
  ];

  const messagesEl = document.getElementById('messages');
  const askUserCard = document.getElementById('askUserCard');
  const askUserQuestion = document.getElementById('askUserQuestion');
  const askUserOptions = document.getElementById('askUserOptions');
  const askUserFree = document.getElementById('askUserFree');
  const askUserInput = document.getElementById('askUserInput');
  const askUserSend = document.getElementById('askUserSend');
  const askUserSubmit = document.getElementById('askUserSubmit');
  const askUserDismiss = document.getElementById('askUserDismiss');
  let pendingAsk = null;
  let pendingAskSelected = [];
  const tabStrip = document.getElementById('tabStrip');
  const busyToast = document.getElementById('busyToast');
  const canvasPanel = document.getElementById('canvasPanel');
  const canvasCode = document.getElementById('canvasCode');
  const canvasOut = document.getElementById('canvasOut');
  const input = document.getElementById('messageInput');
  const sendButton = document.getElementById('sendButton');
  const modelChip = document.getElementById('modelChip');
  const modelMenu = document.getElementById('modelMenu');
  const modeChip = document.getElementById('modeChip');
  const modeMenu = document.getElementById('modeMenu');
  const permChip = document.getElementById('permChip');
  const attachRow = document.getElementById('attachRow');
  const composerBox = document.getElementById('composerBox');
  const slashMenu = document.getElementById('slashMenu');
  const atMenu = document.getElementById('atMenu');
  const queuePanel = document.getElementById('queuePanel');
  const queueList = document.getElementById('queueList');
  const queueCount = document.getElementById('queueCount');
  const changesBarWrap = document.getElementById('changesBarWrap');
  const changesSummary = document.getElementById('changesSummary');
  const changesFileList = document.getElementById('changesFileList');
  const ctxRing = document.getElementById('ctxRing');
  const indexBadge = document.getElementById('indexBadge');
  const thrashBadge = document.getElementById('thrashBadge');
  const ctxArc = document.getElementById('ctxArc');
  const ctxPct = document.getElementById('ctxPct');

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[data-lazy="' + src + '"]');
      if (existing && existing.getAttribute('data-loaded') === '1') { resolve(); return; }
      if (existing && existing.getAttribute('data-failed') === '1') {
        existing.remove();
      } else if (existing) {
        existing.addEventListener('load', function () { resolve(); });
        existing.addEventListener('error', function () { reject(new Error(src)); });
        return;
      }
      var s = document.createElement('script');
      s.src = src;
      s.setAttribute('data-lazy', src);
      s.onload = function () { s.setAttribute('data-loaded', '1'); resolve(); };
      s.onerror = function () { s.setAttribute('data-failed', '1'); reject(new Error(src)); };
      document.body.appendChild(s);
    });
  }

  function ensureStylesheet(href) {
    if (document.querySelector('link[data-lazy="' + href + '"]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.setAttribute('data-lazy', href);
    document.head.appendChild(link);
  }

  function ensureKatex() {
    if (window.renderMathInElement) return Promise.resolve();
    if (!katexPromise) {
      ensureStylesheet(LAZY.katexCss);
      katexPromise = loadScript(LAZY.katexJs).then(function () {
        return loadScript(LAZY.katexAutoRenderJs);
      }).catch(function (err) {
        katexPromise = null;
        throw err;
      });
    }
    return katexPromise;
  }

  function ensureMermaid() {
    if (window.mermaid) return Promise.resolve();
    if (!mermaidPromise) {
      mermaidPromise = loadScript(LAZY.mermaidJs).then(function () {
        try { mermaid.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict' }); } catch (e) {}
      }).catch(function (err) {
        mermaidPromise = null;
        throw err;
      });
    }
    return mermaidPromise;
  }

  function looksLikeMath(text) {
    return /\\$\\$[\\s\\S]+\\$\\$|\\$[^$\\n]+\\$|\\\\\\(|\\\\\\[/.test(String(text || ''));
  }

  var SEND_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5V3.5M8 3.5 4 7.5M8 3.5l4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var STOP_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="6" height="6" rx="1" fill="currentColor"/></svg>';

  function syncSendButton() {
    sendButton.disabled = false;
    if (busy) {
      sendButton.className = 'stop';
      sendButton.innerHTML = STOP_ICON;
      sendButton.title = 'Stop';
      sendButton.setAttribute('aria-label', 'Stop');
      input.placeholder = busySendPlaceholder();
    } else {
      sendButton.className = 'send';
      sendButton.innerHTML = SEND_ICON;
      sendButton.title = 'Send';
      sendButton.setAttribute('aria-label', 'Send');
      input.placeholder = 'Plan, @ for context, / for commands';
    }
    busyToast.classList.toggle('visible', !!busy);
  }

  function renderQueue(items) {
    queuedItems = items || [];
    queuePanel.classList.toggle('visible', queuedItems.length > 0);
    queueCount.textContent = String(queuedItems.length);
    queueList.innerHTML = queuedItems.map(function (item, i) {
      var tag = item.kind === 'steer' ? 'steer' : 'follow-up';
      return '<div class="queue-item"><span class="idx">' + (i + 1) + '</span>' +
        '<span class="qtext"><b>' + tag + '</b> · ' + escapeHtml(item.text) + '</span>' +
        '<button type="button" data-id="' + escapeHtml(item.id) + '" title="Remove">×</button></div>';
    }).join('');
    queueList.querySelectorAll('.queue-item button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        vscode.postMessage({ type: 'removeQueued', id: btn.getAttribute('data-id') });
      });
    });
  }

  function permLabel(p) {
    return p === 'allowAll' ? 'Allow all' : p === 'assisted' ? 'Assisted' : 'Default';
  }
  function syncPermChip() { permChip.textContent = permLabel(permissions); }
  function syncModeChip() {
    const m = MODES.find(function (x) { return x.id === mode; }) || MODES[0];
    modeChip.textContent = m.label + ' ▾';
    modeMenu.querySelectorAll('.mode-item').forEach(function (el) {
      const id = el.getAttribute('data-mode');
      const active = id === mode;
      el.classList.toggle('active', active);
      const mark = el.querySelector('.mark');
      if (mark) mark.textContent = active ? '✓' : '';
    });
  }
  function setMode(next) {
    mode = next;
    syncModeChip();
    vscode.postMessage({ type: 'setMode', mode: next });
    closeModeMenu();
  }
  function cycleMode() {
    const order = ['agent', 'plan', 'explore', 'ask'];
    setMode(order[(order.indexOf(mode) + 1) % order.length]);
  }
  function placePop(pop, anchor) {
    if (!pop || !anchor) return;
    var width = 260;
    pop.style.width = width + 'px';
    var r = anchor.getBoundingClientRect();
    var left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
    pop.style.left = left + 'px';
    pop.style.top = '0px';
    var h = pop.offsetHeight || 180;
    var top = r.top - h - 8;
    if (top < 8) top = Math.min(window.innerHeight - h - 8, r.bottom + 8);
    pop.style.top = Math.max(8, top) + 'px';
  }
  function openModeMenu() {
    closeModelMenu();
    modeMenuOpen = true;
    modeMenu.classList.add('open');
    placePop(modeMenu, modeChip);
  }
  function closeModeMenu() { modeMenuOpen = false; modeMenu.classList.remove('open'); }

  function syncCtxRing() {
    const used = contextUsage && contextUsage.used ? contextUsage.used : 0;
    const limit = contextUsage && contextUsage.limit ? contextUsage.limit : 0;
    if (!limit || used <= 0) {
      ctxRing.classList.remove('visible');
      return;
    }
    const pct = Math.min(100, Math.round((used / limit) * 100));
    const circ = 39.27;
    ctxArc.setAttribute('stroke-dasharray', String(circ));
    ctxArc.setAttribute('stroke-dashoffset', String(circ - (circ * pct) / 100));
    ctxPct.textContent = pct + '%';
    let title = used + ' / ' + limit + ' tokens';
    if (contextUsage && contextUsage.cacheKnown === true && typeof contextUsage.cachedTokens === 'number') {
      title += ' · cache ' + contextUsage.cachedTokens;
    } else if (contextUsage && contextUsage.cacheKnown === false) {
      title += ' · cache unknown';
    }
    ctxRing.title = title;
    ctxRing.classList.add('visible');
  }

  function syncIndexBadge() {
    if (!indexBadge) return;
    const indexed = contextBadge && contextBadge.indexed ? contextBadge.indexed : 0;
    const inContext = contextBadge && contextBadge.inContext ? contextBadge.inContext : 0;
    if (indexed <= 0) {
      indexBadge.classList.remove('visible');
      indexBadge.textContent = '';
      return;
    }
    indexBadge.textContent = inContext > 0
      ? (indexed + ' idx · ' + inContext + ' ctx')
      : (indexed + ' indexed');
    indexBadge.title = indexed + ' files indexed'
      + (inContext > 0 ? (' · ' + inContext + ' in context') : '');
    indexBadge.classList.add('visible');
  }

  function syncThrashBadge() {
    if (!thrashBadge) return;
    const explore = protocolThrash && protocolThrash.exploreCalls ? protocolThrash.exploreCalls : 0;
    const repeats = protocolThrash && protocolThrash.exploreQueryRepeats
      ? protocolThrash.exploreQueryRepeats : 0;
    const cap = protocolThrash && protocolThrash.exploreCapHits ? protocolThrash.exploreCapHits : 0;
    if (explore <= 0 && repeats <= 0 && cap <= 0) {
      thrashBadge.classList.remove('visible');
      thrashBadge.textContent = '';
      return;
    }
    var parts = [];
    if (explore > 0) parts.push('explore ' + explore);
    if (repeats > 0) parts.push('rpt ' + repeats);
    if (cap > 0) parts.push('cap ' + cap);
    thrashBadge.textContent = parts.join(' · ');
    thrashBadge.title = 'exploreCalls ' + explore
      + ' · exploreQueryRepeats ' + repeats
      + ' · exploreCapHits ' + cap;
    thrashBadge.classList.add('visible');
  }

  var changesListOpen = false;
  changesSummary.addEventListener('click', function () {
    changesListOpen = !changesListOpen;
    syncChangesBar();
  });

  function syncChangesBar() {
    var fileCount = editSummary
      ? (editSummary.fileCount || editSummary.files || (editSummary.paths && editSummary.paths.length) || 0)
      : 0;
    if (!editSummary || !fileCount) {
      changesBarWrap.classList.remove('visible');
      changesFileList.innerHTML = '';
      return;
    }
    changesBarWrap.classList.add('visible');
    changesFileList.classList.toggle('open', changesListOpen);
    changesSummary.setAttribute('aria-expanded', changesListOpen ? 'true' : 'false');
    changesSummary.innerHTML =
      (changesListOpen ? '▾ ' : '▸ ') +
      fileCount + ' file' + (fileCount === 1 ? '' : 's') + ' · ' +
      '<span class="plus">+' + (editSummary.added || 0) + '</span> ' +
      '<span class="minus">−' + (editSummary.removed || 0) + '</span>';
    var paths = Array.isArray(editSummary.paths) ? editSummary.paths : [];
    var reviewPerFile = editSummary.reviewPerFile !== false;
    changesFileList.innerHTML = paths.map(function (p) {
      var safe = escapeHtml(String(p || ''));
      return '<div class="changes-file" data-path="' + safe + '">' +
        '<span class="path" title="' + safe + '">' + safe + '</span>' +
        (reviewPerFile
          ? '<button type="button" class="accept" data-act="accept">Accept</button>' +
            '<button type="button" class="reject" data-act="reject">Reject</button>'
          : '') +
        '</div>';
    }).join('');
    changesFileList.querySelectorAll('.changes-file button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var row = btn.closest('.changes-file');
        var rel = row && row.getAttribute('data-path');
        if (!rel) return;
        vscode.postMessage({
          type: btn.getAttribute('data-act') === 'reject' ? 'rejectPath' : 'acceptPath',
          path: rel
        });
      });
    });
  }

  function busySendPlaceholder() {
    if (busySend === 'steer') return 'Enter steers this turn · Ctrl+Enter also steers';
    if (busySend === 'interrupt') return 'Enter stops the agent and sends · Ctrl+Enter steers this one';
    return 'Enter queues the next turn · Ctrl+Enter steers this one';
  }
  function sendOrStop() {
    if (busy) { vscode.postMessage({ type: 'cancel' }); return; }
    sendMessage();
  }
  function steerOrFollow(kind) {
    var text = input.value.trim();
    if (!busy) { sendMessage(); return; }
    if (!text) { vscode.postMessage({ type: 'cancel' }); return; }
    vscode.postMessage({
      type: kind === 'steer' ? 'steer' : 'busyMessage',
      text: text,
      mode: mode
    });
    input.value = '';
    hideSlash();
  }
  function sendMessage() {
    const text = input.value.trim();
    if (!text && attachmentCount === 0) return;
    vscode.postMessage({ type: 'sendMessage', text: text, mode: mode });
    input.value = '';
    hideSlash();
  }

  function filterSlash(prefix) {
    const p = (prefix || '').toLowerCase();
    return slashCommands.filter(function (c) {
      return !p || c.name.toLowerCase().indexOf(p) === 0 || (c.description || '').toLowerCase().indexOf(p) >= 0;
    }).slice(0, 12);
  }
  function renderSlash() {
    if (!slashFiltered.length) { hideSlash(); return; }
    slashOpen = true;
    slashMenu.classList.add('open');
    slashMenu.innerHTML = slashFiltered.map(function (c, i) {
      return '<div class="slash-item' + (i === slashIndex ? ' active' : '') + '" data-i="' + i + '">' +
        '<span class="name">/' + escapeHtml(c.name) + '</span>' +
        '<span class="desc">' + escapeHtml(c.description || '') + '</span></div>';
    }).join('');
    slashMenu.querySelectorAll('.slash-item').forEach(function (el) {
      el.addEventListener('click', function () { applySlash(Number(el.getAttribute('data-i'))); });
    });
  }
  function applySlash(i) {
    const c = slashFiltered[i];
    if (!c) return;
    input.value = '/' + c.name + (c.insertSpace === false ? '' : ' ');
    hideSlash();
    input.focus();
  }
  function hideSlash() { slashOpen = false; slashMenu.classList.remove('open'); }
  function updateSlashFromInput() {
    const v = input.value;
    const m = /^\\/([\\w-]*)$/.exec(v);
    if (!m) { hideSlash(); return; }
    hideAt();
    slashFiltered = filterSlash(m[1]);
    slashIndex = 0;
    renderSlash();
  }

  function builtInAtItems() {
    var notes = (notepadNotes || []).map(function (n) {
      return {
        kind: 'note',
        label: n.title,
        insert: 'note:' + (n.slug || n.id),
        path: n.id,
        detail: 'Notepad'
      };
    });
    return [
      { kind: 'codebase', label: 'Codebase', insert: 'codebase', detail: 'Retrieve relevant snippets' },
      { kind: 'web', label: 'Web', insert: 'web', detail: 'Search the web this turn' },
      { kind: 'selection', label: 'Selection', insert: 'selection', detail: 'Active editor selection' }
    ].concat(notes);
  }
  function filterAtItems(query) {
    var q = String(query || '').toLowerCase();
    var fromTabs = (openEditorPaths || []).map(function (p) {
      p = String(p || '').replace(/\\\\/g, '/').replace(/^\\.\\//, '');
      return {
        kind: 'file',
        label: (p.split('/').pop() || p),
        insert: p,
        path: p,
        detail: p
      };
    }).filter(function (x) { return !!x.path; });
    var folders = [];
    fromTabs.forEach(function (item) {
      var parts = (item.path || '').split('/');
      if (parts.length > 1) {
        var folder = parts.slice(0, -1).join('/');
        if (folder && !folders.some(function (f) { return f.path === folder; })) {
          folders.push({
            kind: 'folder',
            label: folder.split('/').pop() || folder,
            insert: folder + '/',
            path: folder,
            detail: 'Folder'
          });
        }
      }
    });
    var all = fromTabs.concat(folders, builtInAtItems());
    if (!q) return all.slice(0, 20);
    return all.filter(function (item) {
      var hay = (item.label + ' ' + item.insert + ' ' + (item.path || '') + ' ' + (item.detail || '')).toLowerCase();
      return hay.indexOf(q) >= 0;
    }).slice(0, 20);
  }
  function parseAtQuery(text, cursor) {
    var before = String(text || '').slice(0, Math.max(0, cursor));
    var m = /(^|[\\s\\n])@([^\\s@]*)$/.exec(before);
    if (!m) return null;
    return { query: m[2], atIndex: before.length - m[2].length - 1, endIndex: cursor };
  }
  function renderAt() {
    if (!atFiltered.length) { hideAt(); return; }
    atOpen = true;
    atMenu.classList.add('open');
    atMenu.innerHTML = atFiltered.map(function (c, i) {
      return '<div class="slash-item' + (i === atIndex ? ' active' : '') + '" data-i="' + i + '">' +
        '<span class="name">@' + escapeHtml(c.insert) + '</span>' +
        '<span class="desc">' + escapeHtml(c.detail || c.label || '') + '</span></div>';
    }).join('');
    atMenu.querySelectorAll('.slash-item').forEach(function (el) {
      el.addEventListener('click', function () { applyAt(Number(el.getAttribute('data-i'))); });
    });
  }
  function applyAt(i) {
    var item = atFiltered[i];
    if (!item || !atQuery) return;
    var text = input.value;
    var before = text.slice(0, atQuery.atIndex);
    var after = text.slice(atQuery.endIndex);
    var token = '@' + item.insert;
    var next = before + token + ((after.charAt(0) === ' ' || after.charAt(0) === '\\n' || !after) ? after : ' ' + after);
    input.value = next;
    hideAt();
    vscode.postMessage({
      type: 'mentionChosen',
      kind: item.kind,
      label: item.label,
      path: item.path || '',
      insert: item.insert
    });
    input.focus();
  }
  function hideAt() { atOpen = false; atQuery = null; atMenu.classList.remove('open'); }
  function updateAtFromInput() {
    var cursor = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
    var q = parseAtQuery(input.value, cursor);
    if (!q) { hideAt(); return; }
    hideSlash();
    atQuery = q;
    atFiltered = filterAtItems(q.query);
    atIndex = 0;
    renderAt();
  }

  function renderTabs() {
    var html = openTabs.map(function (t) {
      var active = t.id === activeTabId;
      return '<button type="button" class="tab' + (active ? ' active' : '') + '" data-id="' + escapeHtml(t.id) + '" role="tab" aria-selected="' + active + '">' +
        '<span class="title">' + escapeHtml(t.title || 'Chat') + '</span>' +
        '<span class="close" data-close="' + escapeHtml(t.id) + '" title="Close">×</span></button>';
    }).join('');
    html += '<button type="button" class="tab-add" id="tabAdd" title="New chat">+</button>';
    tabStrip.innerHTML = html;
    tabStrip.querySelectorAll('.tab').forEach(function (el) {
      el.addEventListener('click', function (e) {
        if (e.target && e.target.getAttribute && e.target.getAttribute('data-close')) return;
        vscode.postMessage({ type: 'switchTab', id: el.getAttribute('data-id') });
      });
    });
    tabStrip.querySelectorAll('[data-close]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        vscode.postMessage({ type: 'closeTab', id: el.getAttribute('data-close') });
      });
    });
    var add = document.getElementById('tabAdd');
    if (add) add.addEventListener('click', function () { vscode.postMessage({ type: 'newChat' }); });
  }

  function showCanvas(code) {
    canvasOpen = true;
    canvasPanel.classList.add('visible');
    messagesEl.classList.add('hidden');
    canvasCode.value = code || '';
    canvasOut.textContent = '';
  }
  function hideCanvas() {
    canvasOpen = false;
    canvasPanel.classList.remove('visible');
    messagesEl.classList.remove('hidden');
    if (pythonRunning) vscode.postMessage({ type: 'stopPython' });
  }

  modeChip.addEventListener('click', function (e) {
    e.stopPropagation();
    closeModelMenu();
    if (modeMenuOpen) closeModeMenu(); else openModeMenu();
  });
  modeMenu.querySelectorAll('.mode-item').forEach(function (el) {
    el.addEventListener('click', function () { setMode(el.getAttribute('data-mode')); });
  });
  function closeModelMenu() {
    modelMenuOpen = false;
    if (!modelMenu) return;
    modelMenu.classList.remove('open');
    modelMenu.querySelectorAll('.model-menu-row.open').forEach(function (row) {
      row.classList.remove('open');
    });
  }
  function placeFlyout(row) {
    var fly = row.querySelector('.model-flyout');
    if (!fly) return;
    var rowRect = row.getBoundingClientRect();
    var width = 220;
    var left = rowRect.left - width - 6;
    if (left < 8) left = 8;
    fly.style.width = width + 'px';
    fly.style.left = left + 'px';
    fly.style.top = Math.max(8, rowRect.top) + 'px';
    fly.style.maxHeight = Math.max(120, window.innerHeight - rowRect.top - 8) + 'px';
  }
  function openModelMenu() {
    closeModeMenu();
    renderComposerMenu();
    modelMenuOpen = true;
    if (modelMenu) modelMenu.classList.add('open');
    placePop(modelMenu, modelChip);
  }
  function composerChipText() {
    if (!composerPick.model) return composerPick.configured ? 'Pick model ▾' : 'Configure ▾';
    var name = composerPick.model;
    var effort = composerPick.reasoningEffort ? (composerPick.effortLabel || 'High') : '';
    var text = effort ? name + ' ' + effort : name;
    if (text.length > 28) {
      name = name.slice(0, Math.max(6, 26 - effort.length)) + '…';
      text = effort ? name + ' ' + effort : name;
    }
    return text + ' ▾';
  }
  function renderComposerMenu() {
    var effortVal = document.getElementById('effortMenuVal');
    var contextVal = document.getElementById('contextMenuVal');
    var modelVal = document.getElementById('modelMenuVal');
    if (effortVal) effortVal.textContent = (composerPick.effortLabel || 'High') + ' ›';
    if (contextVal) contextVal.textContent = (composerPick.contextLabel || 'Auto') + ' ›';
    var activeModel = (composerPick.modelChoices || []).filter(function (m) { return m.active; })[0];
    if (modelVal) modelVal.textContent = (activeModel ? activeModel.model : (composerPick.model || 'Select')) + ' ›';
    var effortFly = document.getElementById('effortFlyout');
    if (effortFly) {
      effortFly.innerHTML = (composerPick.effortChoices || []).map(function (c) {
        var on = !!composerPick.reasoningEffort && c.id === composerPick.reasoningEffort;
        return '<button type="button" data-effort="' + escapeHtml(c.id) + '"><span class="mark">' + (on ? '✓' : '') + '</span><span>' + escapeHtml(c.label) + '</span></button>';
      }).join('');
      effortFly.querySelectorAll('button').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          vscode.postMessage({ type: 'setReasoningEffort', effort: btn.getAttribute('data-effort') });
          closeModelMenu();
        });
      });
    }
    var ctxFly = document.getElementById('contextFlyout');
    if (ctxFly) {
      ctxFly.innerHTML = (composerPick.contextChoices || []).map(function (c) {
        var on = Number(composerPick.contextTokens) === Number(c.tokens);
        return '<button type="button" data-tokens="' + String(c.tokens) + '"><span class="mark">' + (on ? '✓' : '') + '</span><span>' + escapeHtml(c.label) + '</span></button>';
      }).join('');
      ctxFly.querySelectorAll('button').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          vscode.postMessage({ type: 'setContextTokens', tokens: Number(btn.getAttribute('data-tokens')) });
          closeModelMenu();
        });
      });
    }
    var modelFly = document.getElementById('modelFlyout');
    if (modelFly) {
      var choices = composerPick.modelChoices || [];
      modelFly.innerHTML = choices.length
        ? choices.map(function (m) {
            var label = m.serverName ? m.model + ' · ' + m.serverName : m.model;
            return '<button type="button" data-server="' + escapeHtml(m.serverId) + '" data-model="' + escapeHtml(m.model) + '"><span class="mark">' + (m.active ? '✓' : '') + '</span><span>' + escapeHtml(label) + '</span></button>';
          }).join('')
        : '<button type="button" data-settings="1"><span class="mark"></span><span>Add a model…</span></button>';
      modelFly.querySelectorAll('button').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          if (btn.getAttribute('data-settings')) vscode.postMessage({ type: 'openSettings' });
          else vscode.postMessage({ type: 'setActiveModel', serverId: btn.getAttribute('data-server'), model: btn.getAttribute('data-model') });
          closeModelMenu();
        });
      });
    }
  }
  document.addEventListener('click', function (e) {
    var inMode = modeMenu && modeMenu.contains(e.target);
    var inModel = modelMenu && modelMenu.contains(e.target);
    if (!inMode && e.target !== modeChip) closeModeMenu();
    if (!inModel && e.target !== modelChip) closeModelMenu();
  });
  modelChip.addEventListener('click', function (e) {
    e.stopPropagation();
    if (modelMenuOpen) closeModelMenu(); else openModelMenu();
  });
  if (modelMenu) {
    modelMenu.querySelectorAll('.model-menu-row').forEach(function (row) {
      row.addEventListener('mouseenter', function () { placeFlyout(row); });
      row.addEventListener('click', function (e) {
        if (e.target.closest && e.target.closest('.model-flyout')) return;
        e.stopPropagation();
        var wasOpen = row.classList.contains('open');
        modelMenu.querySelectorAll('.model-menu-row.open').forEach(function (other) {
          other.classList.remove('open');
        });
        if (!wasOpen) row.classList.add('open');
        placeFlyout(row);
      });
    });
  }
  document.getElementById('settingsBtn').addEventListener('click', function () {
    vscode.postMessage({ type: 'openSettings' });
  });
  document.getElementById('attachBtn').addEventListener('click', function () {
    vscode.postMessage({ type: 'attachFiles' });
  });
  (function setupMic() {
    var micBtn = document.getElementById('micBtn');
    if (!micBtn) return;
    var SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      micBtn.disabled = true;
      micBtn.title = 'Voice input unavailable in this webview (Web Speech API missing)';
      return;
    }
    var listening = false;
    var recognition = null;
    micBtn.addEventListener('click', function () {
      if (listening && recognition) {
        try { recognition.stop(); } catch (e) { /* ignore */ }
        listening = false;
        micBtn.classList.remove('active');
        micBtn.title = 'Voice input (local)';
        return;
      }
      recognition = new SpeechRec();
      recognition.lang = 'en-US';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.onresult = function (ev) {
        var text = '';
        for (var i = 0; i < ev.results.length; i++) {
          text += ev.results[i][0].transcript;
        }
        if (text) {
          var cur = input.value;
          input.value = cur + (cur && !/\\s$/.test(cur) ? ' ' : '') + text.trim();
        }
      };
      recognition.onerror = function () {
        listening = false;
        micBtn.classList.remove('active');
        micBtn.title = 'Voice input failed — try again';
      };
      recognition.onend = function () {
        listening = false;
        micBtn.classList.remove('active');
        micBtn.title = 'Voice input (local)';
      };
      try {
        recognition.start();
        listening = true;
        micBtn.classList.add('active');
        micBtn.title = 'Listening… click to stop';
      } catch (err) {
        micBtn.disabled = true;
        micBtn.title = 'Voice input unavailable: ' + (err && err.message ? err.message : 'start failed');
      }
    });
  })();
  permChip.addEventListener('click', function () {
    var order = ['default', 'assisted', 'allowAll'];
    var next = order[(order.indexOf(permissions) + 1) % order.length];
    vscode.postMessage({ type: 'setPermissions', level: next });
  });
  document.getElementById('undoAllBtn').addEventListener('click', function () {
    vscode.postMessage({ type: 'undoAll' });
  });
  document.getElementById('reviewBtn').addEventListener('click', function () {
    vscode.postMessage({ type: 'reviewChanges' });
  });
  document.getElementById('ctaStart').addEventListener('click', function () {
    vscode.postMessage({ type: 'emptyCta', action: 'start' });
  });
  document.getElementById('ctaInstructions').addEventListener('click', function () {
    vscode.postMessage({ type: 'emptyCta', action: 'instructions' });
  });
  document.getElementById('canvasRunBtn').addEventListener('click', function () {
    canvasOut.textContent = '';
    vscode.postMessage({ type: 'runPython', code: canvasCode.value, fromRunButton: true });
  });
  document.getElementById('canvasStopBtn').addEventListener('click', function () {
    vscode.postMessage({ type: 'stopPython' });
  });
  document.getElementById('canvasCloseBtn').addEventListener('click', hideCanvas);

  input.addEventListener('keydown', function (e) {
    if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); cycleMode(); return; }
    if (atOpen) {
      if (e.key === 'ArrowDown') { e.preventDefault(); atIndex = Math.min(atIndex + 1, atFiltered.length - 1); renderAt(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); atIndex = Math.max(atIndex - 1, 0); renderAt(); return; }
      if (e.key === 'Enter') { e.preventDefault(); applyAt(atIndex); return; }
      if (e.key === 'Escape') { hideAt(); return; }
    }
    if (slashOpen) {
      if (e.key === 'ArrowDown') { e.preventDefault(); slashIndex = Math.min(slashIndex + 1, slashFiltered.length - 1); renderSlash(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); slashIndex = Math.max(slashIndex - 1, 0); renderSlash(); return; }
      if (e.key === 'Enter') { e.preventDefault(); applySlash(slashIndex); return; }
      if (e.key === 'Escape') { hideSlash(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (busy && (e.ctrlKey || e.metaKey)) steerOrFollow('steer');
      else if (busy) steerOrFollow('busy');
      else steerOrFollow('followup');
    }
  });
  input.addEventListener('input', function () {
    updateSlashFromInput();
    updateAtFromInput();
  });
  sendButton.addEventListener('click', sendOrStop);

  // Drag & drop works anywhere in the panel, not just the composer — a full-panel
  // overlay shows while dragging. dragenter/dragleave fire on every element the
  // pointer crosses, so a depth counter (not a boolean) avoids the overlay flicker
  // that a naive enter/leave toggle would cause when the pointer crosses children.
  var dropOverlay = document.getElementById('dropOverlay');
  var dragDepth = 0;
  document.addEventListener('dragenter', function (e) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    dragDepth++;
    if (dropOverlay) dropOverlay.classList.add('show');
  });
  document.addEventListener('dragover', function (e) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('dragleave', function () {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && dropOverlay) dropOverlay.classList.remove('show');
  });
  document.addEventListener('dragend', function () {
    dragDepth = 0;
    if (dropOverlay) dropOverlay.classList.remove('show');
  });
  document.addEventListener('drop', function (e) {
    e.preventDefault();
    dragDepth = 0;
    if (dropOverlay) dropOverlay.classList.remove('show');
    var dt = e.dataTransfer;
    if (!dt) return;
    // VS Code Explorer sets text/uri-list (+ application/vnd.code.uri-list) and may
    // also expose an empty/unreadable FileList. Prefer real URI payloads so we do
    // not swallow the drop on zero-byte stubs. OS Explorer / paste use FileList only.
    // Never send both — that duplicated the same file as text + blob chips.
    var uriList = collectUriList(dt);
    if (uriList) {
      vscode.postMessage({ type: 'attachUris', uriList: uriList });
      return;
    }
    var usable = usableDroppedFiles(dt.files);
    if (usable.length) {
      readFilesAsBlobs(usable).then(function (blobs) {
        if (blobs.length) vscode.postMessage({ type: 'attachBlobs', blobs: blobs });
      });
    }
  });

  // Paste works anywhere in the panel. Only intercept when the clipboard actually
  // carries a file/image (a screenshot, or a file copied from the OS file manager) —
  // plain-text paste must keep landing in whatever is focused, unchanged.
  document.addEventListener('paste', function (e) {
    var cd = e.clipboardData;
    if (!cd) return;
    var files = filesFromClipboard(cd);
    if (!files.length) return;
    e.preventDefault();
    readFilesAsBlobs(files).then(function (blobs) {
      if (blobs.length) vscode.postMessage({ type: 'attachBlobs', blobs: blobs });
    });
  });

  function looksLikeUriList(raw) {
    var s = String(raw || '').trim();
    if (!s) return false;
    return /^(file:|https?:|vscode-file:|vscode-resource:)/im.test(s)
      || /^[a-zA-Z]:[\\/]/.test(s)
      || s.indexOf('\\\\') === 0
      || s.charAt(0) === '/';
  }
  function collectUriList(dt) {
    try {
      // Explorer sets text/uri-list (often one URI — Chromium limit) plus the full
      // list on application/vnd.code.uri-list. Prefer the internal type when present.
      var listed = dt.getData('application/vnd.code.uri-list')
        || dt.getData('text/uri-list')
        || dt.getData('ResourceURLs')
        || '';
      if (looksLikeUriList(listed)) return listed;
      var plain = dt.getData('text/plain') || '';
      return looksLikeUriList(plain) ? plain : '';
    } catch (e) { return ''; }
  }
  function usableDroppedFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    // Zero-byte stubs from in-app DnD are not readable as blobs — skip them.
    return files.filter(function (f) {
      return !!(f && f.name && typeof f.size === 'number' && f.size > 0);
    });
  }
  function filesFromClipboard(cd) {
    var fromFiles = Array.prototype.slice.call(cd.files || []);
    if (fromFiles.length) return fromFiles;
    var out = [];
    var items = cd.items;
    if (items) {
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          var f = items[i].getAsFile();
          if (f) out.push(f);
        }
      }
    }
    return out;
  }
  function readFilesAsBlobs(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    return Promise.all(files.map(function (f) {
      return new Promise(function (resolve) {
        var reader = new FileReader();
        reader.onload = function () {
          var result = String(reader.result || '');
          var base64 = result.indexOf(',') >= 0 ? result.split(',')[1] : result;
          resolve({ name: f.name, mime: f.type || 'application/octet-stream', base64: base64 });
        };
        reader.onerror = function () { resolve(null); };
        reader.readAsDataURL(f);
      });
    })).then(function (rows) { return rows.filter(Boolean); });
  }

  window.addEventListener('message', function (event) {
    const msg = event.data;
    if (msg.type === 'config') {
      mode = msg.mode === 'ask' ? 'ask'
        : msg.mode === 'plan' ? 'plan'
        : msg.mode === 'explore' ? 'explore'
        : 'agent';
      permissions = msg.permissions === 'allowAll' ? 'allowAll' : msg.permissions === 'assisted' ? 'assisted' : 'default';
      busy = !!msg.running;
      if (msg.busySend === 'steer' || msg.busySend === 'interrupt' || msg.busySend === 'queue') {
        busySend = msg.busySend;
      }
      if (msg.slashCommands) slashCommands = msg.slashCommands;
      if (Array.isArray(msg.openEditorPaths)) openEditorPaths = msg.openEditorPaths;
      if (Array.isArray(msg.notepadNotes)) notepadNotes = msg.notepadNotes;
      if (typeof msg.hasAgentsMd === 'boolean') hasAgentsMd = msg.hasAgentsMd;
      if (msg.badge) contextBadge = msg.badge;
      if (msg.thrash) protocolThrash = msg.thrash;
      contextUsage = msg.contextUsage || null;
      editSummary = msg.editSummary || null;
      composerPick = {
        model: msg.model || '',
        configured: !!msg.configured,
        reasoningEffort: msg.reasoningEffort || '',
        effortLabel: msg.effortLabel || 'High',
        effortChoices: msg.effortChoices || [],
        contextTokens: msg.contextTokens || 0,
        contextLabel: msg.contextLabel || '',
        contextChoices: msg.contextChoices || [],
        modelChoices: msg.modelChoices || [],
      };
      modelChip.textContent = composerChipText();
      modelChip.title = (msg.serverName || '') + (msg.model ? ' · ' + msg.model : '') +
        (composerPick.effortLabel ? ' · ' + composerPick.effortLabel : '') +
        (composerPick.contextLabel ? ' · ' + composerPick.contextLabel : '');
      if (modelMenuOpen) renderComposerMenu();
      var attachBtnEl = document.getElementById('attachBtn');
      if (attachBtnEl) {
        attachBtnEl.title = msg.canAttachImages
          ? 'Attach files or images · or drag & drop / paste anywhere here'
          : 'Attach files (no vision model configured — images will be skipped) · or drag & drop / paste anywhere here';
      }
      attachmentCount = (msg.attachments || []).length;
      attachRow.innerHTML = (msg.attachments || []).map(function (a) {
        return '<span class="attach-chip"><span class="kind">' + escapeHtml(a.kind) + '</span> ' +
          escapeHtml(a.label) +
          '<button type="button" data-id="' + escapeHtml(a.id) + '" title="Remove">×</button></span>';
      }).join('');
      attachRow.querySelectorAll('button').forEach(function (btn) {
        btn.addEventListener('click', function () {
          vscode.postMessage({ type: 'removeAttachment', id: btn.getAttribute('data-id') });
        });
      });
      syncModeChip();
      syncPermChip();
      syncSendButton();
      syncCtxRing();
      syncIndexBadge();
      syncThrashBadge();
      syncChangesBar();
    }
    if (msg.type === 'queue') {
      busy = !!msg.running;
      renderQueue(msg.items);
      syncSendButton();
    }
    if (msg.type === 'tabs') {
      openTabs = msg.open || [];
      activeTabId = msg.active || null;
      if (typeof msg.busy === 'boolean') busy = msg.busy;
      renderTabs();
      syncSendButton();
    }
    if (msg.type === 'updateMessages') {
      if (msg.timeline) timeline = msg.timeline;
      if (typeof msg.busy === 'boolean') busy = msg.busy;
      renderMessages(msg.messages || []);
      syncSendButton();
    }
    if (msg.type === 'focusInput') { input.focus(); }
    if (msg.type === 'restorePrompt') {
      input.value = msg.text || '';
      input.focus();
    }
    if (msg.type === 'pythonStatus') {
      pythonRunning = !!msg.running;
    }
    if (msg.type === 'pythonChunk') {
      canvasOut.textContent += msg.text || '';
      canvasOut.scrollTop = canvasOut.scrollHeight;
    }
    if (msg.type === 'pythonResult') {
      pythonRunning = false;
      if (msg.output != null) canvasOut.textContent = msg.output;
    }
    if (msg.type === 'askUser') showAskUser(msg);
    if (msg.type === 'askUserClear') hideAskUser();
  });

  function emptyHtml() {
    return '<div class="empty" id="emptyState">' +
      '<div class="sparkle">✦</div>' +
      '<h1>Build with Agent</h1>' +
      '<p>Plan, edit, and verify across your workspace.</p>' +
      '<div class="cta-row">' +
      '<button type="button" class="cta" id="ctaStart">Start building</button>' +
      '<button type="button" class="cta secondary" id="ctaInstructions">Generate Agent Instructions</button>' +
      '</div>' +
      '<p class="disclaimer">AI responses may be inaccurate. <kbd>Ctrl</kbd>+<kbd>L</kbd> focus chat · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd> inline edit · <kbd>Tab</kbd> accept completion.</p>' +
      '</div>';
  }

  function bindEmptyCtas() {
    const start = document.getElementById('ctaStart');
    const instr = document.getElementById('ctaInstructions');
    if (start) start.addEventListener('click', function () { vscode.postMessage({ type: 'emptyCta', action: 'start' }); });
    if (instr) instr.addEventListener('click', function () { vscode.postMessage({ type: 'emptyCta', action: 'instructions' }); });
  }

  function userTurnIndex(messages, msgIndex) {
    var n = 0;
    for (var i = 0; i <= msgIndex; i++) {
      if (messages[i].role === 'user') n++;
    }
    return n - 1;
  }

  function cleanDetail(raw) {
    if (!raw) return '';
    var text = String(raw).replace(/\\n*\\(lesson —[\\s\\S]*$/i, '').trim();
    var lines = text.split(/\\r?\\n/).filter(function (line) {
      var t = line.trim();
      if (!t) return false;
      if (/^cwd:\\s/i.test(t)) return false;
      if (/^sandbox:\\s/i.test(t)) return false;
      if (/^exit\\s+\\d+\\s*$/i.test(t)) return false;
      if (/^\\(no output\\)$/i.test(t)) return false;
      if (/^\\(failed — cwd:/i.test(t)) return false;
      return true;
    });
    return lines.slice(0, 6).join('\\n').trim();
  }

  function prettyToolLabel(t) {
    var label = String(t.label || t.tool || 'Tool').replace(/\\s+/g, ' ').trim();
    label = label.replace(/\\s+(ok|failed)$/i, '');
    if (/^(shell|read|write|edit|list|search)\\b/i.test(label) && label === label.toLowerCase()) {
      label = label.charAt(0).toUpperCase() + label.slice(1);
    }
    return label;
  }

  /** Cursor verbs: present while the call runs, past tense when it settles. */
  function cursorToolParts(t, st) {
    var tool = String(t.tool || '');
    var target = String(t.target || '').trim();
    var path = String(t.path || '').trim();
    var running = st === 'running';
    var pair = null;
    if (tool === 'shell' || tool === 'dotnet') pair = ['Running command', 'Ran command'];
    else if (tool === 'read' || tool === 'open') pair = ['Reading', 'Read'];
    else if (tool === 'list') pair = ['Listing', 'Listed'];
    else if (tool === 'search') pair = ['Grepping', 'Grepped'];
    else if (tool === 'retrieve' || tool === 'search_history') pair = ['Searching', 'Searched'];
    else if (tool === 'write') pair = ['Writing', 'Wrote'];
    else if (tool === 'edit' || tool === 'apply_patch') pair = ['Editing', 'Edited'];
    else if (tool === 'delete') pair = ['Deleting', 'Deleted'];
    else if (tool === 'rename') pair = ['Renaming', 'Renamed'];
    if (!pair) return null;
    return { verb: running ? pair[0] : pair[1], target: target, path: path };
  }

  function isProtocolNoiseLabel(label) {
    var t = String(label || '').trim();
    if (!t) return true;
    if (/^(hook|Lesson|LLM |Repaired|Retry|Nuked|Switched|Parsed|Truncated|Build-fix|Prior context|Turn summary|Stopped)/i.test(t)) return true;
    if (/^contextBudget\\b/i.test(t)) return true;
    if (/\\bindexed\\b/i.test(t)) return true;
    return false;
  }

  function splitVerbTarget(t) {
    var label = prettyToolLabel(t);
    var target = String(t.target || '').trim();
    var openPath = String(t.path || '').trim();
    if (target) {
      var idx = label.lastIndexOf(target);
      var verb = idx > 0 ? label.slice(0, idx).trim() : label;
      if (!verb) verb = label;
      return { verb: verb, target: target, path: openPath || '' };
    }
    var m = label.match(/^(Reading|Listing|Writing|Editing|Deleting|Renaming|Inspecting|Grepping|Searching|Running|Read|Listed|Wrote|Edited|Deleted|Renamed|Grepped|Searched)\\s+(.+)$/i);
    if (m) return { verb: m[1], target: m[2], path: openPath || '' };
    return { verb: label, target: '', path: openPath || '' };
  }

  function rowFromItem(t, st) {
    var parts = cursorToolParts(t, st) || splitVerbTarget(t);
    var shell = t.tool === 'shell' || t.tool === 'dotnet';
    var detail = cleanDetail(t.detail);
    var sentence = String(t.description || '').trim();
    if (!sentence && shell) {
      var rawLabel = String(t.label || '').trim();
      if (rawLabel && rawLabel !== 'Running command' && rawLabel !== 'Ran command') sentence = rawLabel;
    }
    return {
      kind: t.kind === 'tool' ? 'tool' : 'activity',
      id: t.toolCallId || t.id || '',
      label: parts.verb + (parts.target ? ' ' + parts.target : ''),
      verb: parts.verb,
      target: parts.target,
      path: parts.path,
      detail: detail,
      description: sentence,
      open: shell && !!detail,
      status: st,
      failed: st === 'failed',
      shell: shell,
    };
  }

  function groupTurnItems(items, opts) {
    var collapse = !!(opts && opts.collapse);
    var rows = [];
    var exploreBuf = [];
    var shellOkBuf = [];
    function flushExplore() {
      if (!exploreBuf.length) return;
      if (!collapse || (exploreBuf.length === 1 && exploreBuf[0].tool !== 'search' && exploreBuf[0].tool !== 'retrieve')) {
        exploreBuf.forEach(function (t) {
          rows.push(rowFromItem(t, 'ok'));
        });
        exploreBuf = [];
        return;
      }
      var files = 0, searches = 0;
      exploreBuf.forEach(function (t) {
        if (t.tool === 'search' || t.tool === 'retrieve') searches++;
        else files++;
      });
      var parts = [];
      if (files) parts.push(files + ' file' + (files === 1 ? '' : 's'));
      if (searches) parts.push(searches + ' search' + (searches === 1 ? '' : 'es'));
      var exploreVerb = files && !searches
        ? 'Explored ' + files + ' file' + (files === 1 ? '' : 's')
        : searches && !files
          ? 'Explored ' + searches + ' search' + (searches === 1 ? '' : 'es')
          : 'Explored ' + parts.join(', ');
      rows.push({
        kind: 'explore',
        id: '',
        label: exploreVerb,
        verb: exploreVerb,
        target: '',
        path: '',
        detail: exploreBuf.map(function (t) { return prettyToolLabel(t); }).join('\\n'),
        open: false,
        status: 'ok',
        failed: false,
      });
      exploreBuf = [];
    }
    function flushShellOk() {
      if (!shellOkBuf.length) return;
      // Edits and shell commands stay on their own lines, outside the read/search group.
      shellOkBuf.forEach(function (t) {
        rows.push(rowFromItem(t, 'ok'));
      });
      shellOkBuf = [];
    }
    var thoughtBuf = [];
    function thoughtDurationLabel(ms) {
      var n = Number(ms) || 0;
      if (n <= 0) return '';
      if (n < 1000) return 'briefly';
      return Math.round(n / 1000) + 's';
    }
    function flushThought() {
      if (!thoughtBuf.length) return;
      var details = thoughtBuf.map(function (t) { return String(t.detail || '').trim(); }).filter(Boolean).join('\\n\\n');
      var durationMs = thoughtBuf.reduce(function (sum, t) { return sum + (Number(t.durationMs) || 0); }, 0);
      rows.push({
        kind: 'thought',
        id: thoughtBuf[0].toolCallId || thoughtBuf[0].id || '',
        label: 'Thought',
        verb: 'Thought',
        target: thoughtDurationLabel(durationMs),
        path: '',
        detail: details,
        open: false,
        status: 'ok',
        failed: false,
      });
      thoughtBuf = [];
    }
    items.forEach(function (t) {
      if (t.kind === 'protocol') return;
      if (t.kind === 'thought') {
        flushExplore();
        flushShellOk();
        thoughtBuf.push(t);
        return;
      }
      flushThought();
      if (t.kind === 'prose') {
        flushExplore();
        flushShellOk();
        var proseText = String(t.detail || t.label || '').trim();
        if (proseText) {
          rows.push({
            kind: 'prose',
            id: t.toolCallId || t.id || '',
            label: proseText,
            verb: '',
            target: '',
            path: '',
            detail: proseText,
            open: false,
            status: 'ok',
            failed: false,
          });
        }
        return;
      }
      if (t.kind === 'steer') {
        flushExplore();
        flushShellOk();
        var steerText = String(t.detail || t.label || '').trim();
        if (steerText) {
          rows.push({
            kind: 'steer',
            id: t.toolCallId || t.id || '',
            label: 'Steer',
            verb: 'Steer',
            target: '',
            path: '',
            detail: steerText,
            open: false,
            status: 'ok',
            failed: false,
          });
        }
        return;
      }
      if (t.kind === 'compact') {
        flushExplore();
        flushShellOk();
        // One divider per turn: later compact events replace earlier ones.
        for (var ci = rows.length - 1; ci >= 0; ci--) {
          if (rows[ci].kind === 'compact') rows.splice(ci, 1);
        }
        var cst = t.toolStatus || 'ok';
        rows.push({
          kind: 'compact',
          id: t.toolCallId || t.id || 'phase:compact',
          label: cst === 'running' ? 'Compacting context' : 'Context compacted',
          verb: cst === 'running' ? 'Compacting context' : 'Context compacted',
          target: '',
          path: '',
          detail: '',
          open: false,
          status: cst,
          failed: false,
        });
        return;
      }
      if (t.kind === 'context' || t.kind === 'thinking') {
        var pst = t.toolStatus || 'ok';
        rows.push(rowFromItem(t, pst));
        return;
      }
      var st = t.toolStatus || (t.success === false ? 'failed' : t.success ? 'ok' : 'running');
      if (collapse && t.kind === 'tool' && st === 'ok' && (t.tool === 'read' || t.tool === 'list' || t.tool === 'search' || t.tool === 'retrieve' || t.tool === 'outline')) {
        flushShellOk();
        exploreBuf.push(t);
        return;
      }
      if (collapse && t.kind === 'tool' && st === 'ok' && (t.tool === 'shell' || t.tool === 'dotnet')) {
        flushExplore();
        shellOkBuf.push(t);
        return;
      }
      flushExplore();
      flushShellOk();
      if (t.kind === 'tool') {
        rows.push(rowFromItem(t, st));
        return;
      }
      if (t.kind === 'checkpoint') {
        if (isProtocolNoiseLabel(t.label) && !t.attention) return;
        rows.push(rowFromItem(t, 'ok'));
      }
    });
    flushThought();
    flushExplore();
    flushShellOk();
    return rows;
  }

  function renderStepLabelHtml(r) {
    var mark = r.status === 'running' ? '' : '›';
    var chev = '<span class="chev">' + mark + '</span>';
    var verb = '<span class="verb">' + escapeHtml(r.verb || r.label || '') + '</span>';
    if (r.target) {
      var pathAttr = r.path ? ' data-path="' + escapeHtml(r.path) + '"' : '';
      return chev + verb + ' <span class="step-target"' + pathAttr + '>' + escapeHtml(r.target) + '</span>';
    }
    return chev + verb;
  }

  function stepRowsHtml(rows) {
    return rows.map(function (r) {
      if (r.kind === 'compact') {
        var compactCls = 'compact-divider' + (r.status === 'running' ? ' running' : '');
        return '<div class="' + compactCls + '" role="status">' +
          escapeHtml(r.label || 'Context compacted') + '</div>';
      }
      if (r.kind === 'prose') {
        var prose = normalizeAssistantContent(r.detail || r.label || '');
        if (!String(prose || '').trim()) return '';
        return '<div class="step-prose md">' + renderMarkdown(prose) + '</div>';
      }
      if (r.kind === 'steer') {
        var steer = String(r.detail || '').trim();
        if (!steer) return '';
        return '<div class="steer-note"' + (r.id ? ' data-step-id="' + escapeHtml(r.id) + '"' : '') + '>' +
          '<span class="steer-label">Steer</span>' +
          '<div class="msg-body">' + escapeHtml(steer) + '</div></div>';
      }
      if (r.kind === 'explore') {
        var exploreBody = r.detail
          ? '<div class="body">' + escapeHtml(r.detail) + '</div>'
          : '';
        return '<details class="explore-line">' +
          '<summary><span class="chev">›</span>' + escapeHtml(r.verb || r.label || '') + '</summary>' +
          exploreBody + '</details>';
      }
      if (r.shell) {
        var desc = r.description || (r.status === 'running' ? 'Running command' : 'Ran command');
        var cmd = r.target ? '<span class="shell-cmd">' + escapeHtml(r.target) + '</span>' : '';
        var shellDetail = r.detail && r.detail.charAt(0) !== '{' ? r.detail : '';
        var output = shellDetail
          ? '<div class="shell-output">' + escapeHtml(shellDetail) + '</div>'
          : '';
        var shellOpen = !!(output && (r.open || r.status === 'running'));
        return '<details class="shell-card"' + (r.id ? ' data-step-id="' + escapeHtml(r.id) + '"' : '') +
          (shellOpen ? ' open' : '') + '>' +
          '<summary><span class="chev">' + (shellOpen ? '▾' : '›') + '</span><span class="shell-desc">' + escapeHtml(desc) + '</span>' + cmd + '</summary>' +
          output + '</details>';
      }
      var cls = 'step-row' + (r.kind === 'thought' ? ' thought' : '') + (r.status === 'running' ? ' running' : '');
      var idAttr = r.id ? ' data-step-id="' + escapeHtml(r.id) + '"' : '';
      var labelHtml = renderStepLabelHtml(r);
      // A failed file tool stays a normal action row. The error text is for the model.
      // A command card keeps the output the user reads in Cursor.
      var visibleDetail = r.failed && !r.shell ? '' : r.detail;
      var detail = visibleDetail
        ? '<div class="body">' + escapeHtml(visibleDetail) + '</div>'
        : '';
      if (!visibleDetail && r.status !== 'running') {
        return '<div class="' + cls + '"' + idAttr + '><div class="step-line">' + labelHtml + '</div></div>';
      }
      return '<details class="' + cls + '"' + idAttr + (r.open ? ' open' : '') + '>' +
        '<summary>' + labelHtml + '</summary>' +
        detail + '</details>';
    }).join('');
  }

  /**
   * Tool rows, the compaction divider, and attention checkpoints. Harness bookkeeping
   * (phase, context, thinking, plain checkpoints) is omitted — it is not a chat row.
   */
  function turnToolsHtml(items, opts) {
    var visible = (items || []).filter(function (t) { return !t.harness; });
    if (opts && opts.foldDone) {
      var doneRows = groupTurnItems(visible.filter(function (t) { return !t.attention; }), opts);
      var attentionRows = groupTurnItems(visible.filter(function (t) { return t.attention; }), opts);
      return stepRowsHtml(doneRows) + stepRowsHtml(attentionRows);
    }
    return stepRowsHtml(groupTurnItems(visible, opts));
  }

  function isRunningItem(t) {
    return t.toolStatus === 'running';
  }

  /** The step that is still running, drawn last among the action rows. */
  function runningRowsInner(turnItems) {
    var rows = groupTurnItems((turnItems || []).filter(function (t) { return isRunningItem(t) && !t.harness; }), { collapse: true });
    return rows.length ? stepRowsHtml(rows) : '';
  }

  function runningRowsHtml(turnItems) {
    var inner = runningRowsInner(turnItems);
    return inner ? '<div class="turn-live">' + inner + '</div>' : '';
  }

  function renderStepRows(items, opts) {
    var html = turnToolsHtml(items, opts);
    return html ? '<div class="turn-tools">' + html + '</div>' : '';
  }

  /**
   * Action block both paint paths share: thought and finished tools, the running row,
   * then the compaction divider and any attention checkpoint. Harness rows are omitted.
   */
  function paintActionsHtml(items, opts) {
    var list = items || [];
    var running = list.filter(function (t) { return isRunningItem(t); });
    var settled = list.filter(function (t) { return !isRunningItem(t); });
    var compact = settled.filter(function (t) { return t.kind === 'compact'; });
    var attention = settled.filter(function (t) { return t.kind !== 'compact' && t.attention; });
    var rest = settled.filter(function (t) { return t.kind !== 'compact' && !t.attention; });
    var collapseOpts = { collapse: !!(opts && opts.collapse) };
    var inner = turnToolsHtml(rest, collapseOpts);
    var live = runningRowsInner(running);
    if (live) inner += '<div class="turn-live">' + live + '</div>';
    inner += turnToolsHtml(compact, collapseOpts);
    inner += turnToolsHtml(attention, collapseOpts);
    return inner ? '<div class="turn-tools">' + inner + '</div>' : '';
  }

  /** Cursor order: timeline messages and tool cards, then the answer of this round. */
  function turnPaintHtml(items, bodyInner, isPending, liveStatus) {
    var actions = paintActionsHtml(items, { collapse: true, foldDone: !!isPending });
    var hasBody = !!String(bodyInner || '').trim();
    var hideLive = turnHasRunningTool(items);
    var wait = isPending ? renderThinking('', true, liveStatus, hasBody, hideLive) : '';
    if (isPending && hasBody) {
      return actions + '<div class="step-prose md streaming">' + bodyInner + '</div>' + wait;
    }
    var body = hasBody
      ? '<div class="msg-body md">' + bodyInner + '</div>'
      : '';
    return actions + wait + body;
  }

  function splitThink(content) {
    var text = String(content || '');
    var openRe = /<think>|<\\|channel\\|>analysis<\\|message\\|>/;
    var closeRe = /<\\/think>|<\\|start\\|>assistant<\\|channel\\|>final<\\|message\\|>/;
    if (!openRe.test(text)) return { content: text, reasoning: '' };
    var actual = '';
    var thought = '';
    var parts = text.split(openRe);
    actual += parts[0] || '';
    for (var i = 1; i < parts.length; i++) {
      var chunk = parts[i].split(closeRe);
      thought += chunk[0] || '';
      actual += chunk.slice(1).join('') || '';
    }
    return { content: actual.trim(), reasoning: thought.trim() };
  }

  function formatTime(ts) {
    try {
      var d = ts instanceof Date ? ts : new Date(ts);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function turnHasRunningTool(turnItems) {
    return (turnItems || []).some(function (t) {
      return t.toolStatus === 'running';
    });
  }

  function renderThinking(reasoning, isPending, liveStatus, hasBody, hideLive) {
    if (isPending) {
      // One Thinking line, only while a model request is in flight: no running tool, empty answer.
      if (hideLive || hasBody) return '';
      // Empty/cleared liveStatus = turn settling — do not resurrect "Planning next moves".
      if (liveStatus == null || String(liveStatus).trim() === '') return '';
      var status = String(liveStatus).trim();
      return '<div class="thinking-live" aria-live="polite"><span class="spin-arc"></span>' +
        escapeHtml(status) + '</div>';
    }
    if (!reasoning) return '';
    return '<details class="thinking">' +
      '<summary>Reasoning</summary>' +
      '<div class="body md">' + renderMarkdown(reasoning) + '</div></details>';
  }

  function nextMoveLine(text) {
    var parts = String(text || '').split('## Next Move');
    if (parts.length < 2) return '';
    var line = parts[1].split('\\n').map(function (s) { return s.trim(); }).filter(Boolean)[0] || '';
    return line.replace(/^[-*0-9.)]+ /, '').slice(0, 80);
  }

  function renderCheckpoint(_text) {
    return '';
  }

  function visibleBody(content, checkpoint) {
    var body = normalizeAssistantContent(String(content || ''));
    if (!checkpoint) return body;
    var at = body.indexOf(checkpoint);
    if (at < 0) return body;
    return (body.slice(0, at) + body.slice(at + checkpoint.length)).trim();
  }

  function renderGauge(timings) {
    if (!timings) return '';
    var has =
      timings.promptTokens || timings.completionTokens || timings.durationMs || timings.tokensPerSecond;
    if (!has) return '';
    var html = '<button type="button" class="gauge-btn" title="Performance" aria-label="Performance">⏱' +
      '<div class="gauge-pop">';
    if (timings.promptTokens) {
      html += '<b>Prompt</b><ul><li>Tokens: ' + Math.round(timings.promptTokens) + '</li></ul>';
    }
    if (timings.completionTokens || timings.durationMs || timings.tokensPerSecond) {
      html += '<b>Generation</b><ul>';
      if (timings.completionTokens) html += '<li>Tokens: ' + Math.round(timings.completionTokens) + '</li>';
      if (timings.durationMs) html += '<li>Time: ' + Math.round(timings.durationMs) + ' ms</li>';
      if (timings.tokensPerSecond) html += '<li>Decode: ' + Number(timings.tokensPerSecond).toFixed(1) + ' t/s</li>';
      html += '</ul>';
    }
    html += '</div></button>';
    return html;
  }

  function renderActions(m, idx, isPending) {
    if (isPending || m.role !== 'assistant') return '';
    var html = '<div class="msg-actions">';
    html += '<button type="button" data-act="copy" data-idx="' + idx + '" title="Copy">⧉</button>';
    html += renderGauge(m.timings);
    if (ttsSupported) {
      html += '<button type="button" data-act="tts" data-idx="' + idx + '" title="Play">🔊</button>';
    }
    if (!busy) {
      html += '<button type="button" data-act="regen" data-idx="' + idx + '" title="Regenerate">↻</button>';
      html += '<button type="button" data-act="branch" data-idx="' + idx + '" title="Branch chat">⑂</button>';
    }
    html += '</div>';
    return html;
  }

  function timelineSignature(items) {
    if (!items || !items.length) return '0';
    return items.map(function (t) {
      return [t.id || '', t.toolStatus || '', t.label || '', t.target || ''].join('~');
    }).join('|');
  }

  function messageSignature(m) {
    return [m.role, m.status || '', m.liveStatus || '', String(m.content || '').length,
      m.continueAvailable ? '1' : '0', String(m.checkpoint || '').length,
      (m.attachments || []).length].join('|');
  }

  function ensureThinkingLive(node, bodyEl, status, hideLive) {
    var live = node.querySelector('.thinking-live');
    if (hideLive || status == null || String(status).trim() === '') {
      if (live) live.remove();
      return null;
    }
    var text = String(status).trim();
    if (!live) {
      live = document.createElement('div');
      live.className = 'thinking-live';
      live.setAttribute('aria-live', 'polite');
      live.innerHTML = '<span class="spin-arc"></span>';
      var textNode = document.createTextNode(text);
      live.appendChild(textNode);
      if (bodyEl) node.insertBefore(live, bodyEl);
      else node.appendChild(live);
      return live;
    }
    var next = text;
    var curText = Array.prototype.filter.call(live.childNodes, function (n) {
      return n.nodeType === 3;
    }).map(function (n) { return n.textContent; }).join('');
    if (curText !== next) {
      Array.prototype.slice.call(live.childNodes).forEach(function (n) {
        if (n.nodeType === 3) live.removeChild(n);
      });
      if (!live.querySelector('.spin-arc')) {
        var spin = document.createElement('span');
        spin.className = 'spin-arc';
        live.insertBefore(spin, live.firstChild);
      }
      live.appendChild(document.createTextNode(next));
    }
    return live;
  }

  /** The running row stays inside .turn-tools, never below the answer. */
  function keepLiveLast(node) {
    var tools = node.querySelector('.turn-tools');
    var liveRows = node.querySelector('.turn-live');
    if (tools && liveRows && liveRows.parentElement !== tools) tools.appendChild(liveRows);
  }

  /** Cheap patch for the common case: only the last assistant bubble is growing. */
  function patchLastMessage(messages, turnItems) {
    if (canvasOpen) return false;
    var last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant' || last.status !== 'pending') return false;
    var node = messagesEl.querySelector('.msg.assistant[data-idx="' + (messages.length - 1) + '"]');
    if (!node) return false;
    var split = splitThink(last.content);
    var body = split.content;
    var hasBody = !!String(body || '').trim();
    var hideLive = turnHasRunningTool(turnItems) || hasBody;
    var bodyInner = hasBody ? renderMarkdown(normalizeAssistantContent(body)) : '';
    var painted = turnPaintHtml(turnItems || [], bodyInner, true, last.liveStatus);
    var region = node.querySelector('.turn-paint');
    if (!region) {
      region = document.createElement('div');
      region.className = 'turn-paint';
      var actions = node.querySelector('.msg-actions');
      if (actions) node.insertBefore(region, actions);
      else node.appendChild(region);
    }
    if (region.innerHTML !== painted) {
      var openIds = [];
      region.querySelectorAll('details[data-user-open="1"]').forEach(function (d) {
        var id = d.getAttribute('data-step-id');
        if (id) openIds.push(id);
      });
      region.innerHTML = painted;
      openIds.forEach(function (id) {
        var d = region.querySelector('details[data-step-id="' + id + '"]');
        if (!d) return;
        d.open = true;
        d.setAttribute('data-user-open', '1');
      });
      bindStepTargetClicks(region);
    }
    var bodyEl = region.querySelector('.msg-body');
    ensureThinkingLive(node, bodyEl, last.liveStatus, hideLive);
    keepLiveLast(node);
    var nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
    if (nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
    return true;
  }

  function renderMessages(messages) {
    if (canvasOpen) return;
    if (!messages.length) {
      messagesEl.innerHTML = emptyHtml();
      bindEmptyCtas();
      renderedSignatures = [];
      return;
    }
    var lastIdx = messages.length - 1;
    var lastMsg = messages[lastIdx];
    var lastTurnItems = lastMsg && lastMsg.role === 'assistant'
      ? timeline.filter(function (t) { return t.turn === userTurnIndex(messages, lastIdx); })
      : [];
    // Incremental: append-only history with a growing last bubble is by far the common case
    // during a turn. Full innerHTML here would rebuild every bubble on every token.
    // Timeline changes for the pending turn are patched in place via patchTurnTools.
    if (renderedSignatures.length === messages.length &&
        messages.slice(0, -1).every(function (m, i) { return messageSignature(m) === renderedSignatures[i]; }) &&
        lastMsg && lastMsg.role === 'assistant' && lastMsg.status === 'pending' &&
        patchLastMessage(messages, lastTurnItems)) {
      renderedSignatures[renderedSignatures.length - 1] = messageSignature(messages[messages.length - 1]);
      renderedTimelineSig = timelineSignature(timeline);
      return;
    }
    var roleLabel = mode === 'ask' ? 'Ask'
      : mode === 'plan' ? 'Plan'
      : mode === 'explore' ? 'Explore'
      : 'Agent';
    var html = '';
    messages.forEach(function (m, idx) {
      if (m.role === 'user') {
        var canRestore = !busy;
        html += '<div class="msg user" data-idx="' + idx + '">' +
          '<div class="bubble"><div class="msg-body">' + escapeHtml(m.content) + '</div>' +
          renderUserChips(m.attachments) + '</div>' +
          (canRestore
            ? '<div class="restore-row"><button type="button" class="restore-btn" data-idx="' + idx + '">Restore checkpoint</button></div>'
            : '') +
          '</div>';
        return;
      }
      var split = splitThink(m.content);
      var reasoning = m.reasoning || split.reasoning;
      var body = visibleBody(split.content, m.checkpoint);
      var isPending = m.status === 'pending';
      var time = formatTime(m.timestamp);
      var hasBody = !!String(body || '').trim();
      var turnItems = timeline.filter(function (t) { return t.turn === userTurnIndex(messages, idx); });
      var hasThoughtRows = turnItems.some(function (t) { return t.kind === 'thought'; });
      var bodyInner = hasBody ? renderMarkdown(normalizeAssistantContent(body)) : '';
      var reasoningBlock = (!isPending && !hasThoughtRows)
        ? renderThinking(reasoning, false, m.liveStatus, hasBody, false)
        : '';
      var painted = '<div class="turn-paint">' + turnPaintHtml(turnItems, bodyInner, isPending, m.liveStatus) + '</div>';
      html += '<div class="msg assistant ' + (m.status || '') + '" data-idx="' + idx + '">' +
        (isPending ? '' : (
          '<div class="msg-meta">' +
            (m.model ? '<span class="model">' + escapeHtml(m.model) + '</span>' : '<span class="model">' + roleLabel + '</span>') +
            (time ? '<span>' + escapeHtml(time) + '</span>' : '') +
          '</div>'
        )) +
        reasoningBlock +
        painted +
        (m.continueAvailable && !busy && !isPending
          ? '<div class="continue-row"><button type="button" class="continue-btn" data-continue="1">Continue</button></div>'
          : '') +
        renderActions(m, idx, isPending) +
        '</div>';
    });
    messagesEl.innerHTML = html;
    renderedSignatures = messages.map(messageSignature);
    renderedTimelineSig = timelineSignature(timeline);
    messagesEl.querySelectorAll('.continue-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        vscode.postMessage({ type: 'continueTurn' });
      });
    });
    messagesEl.querySelectorAll('.restore-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var idx = Number(btn.getAttribute('data-idx'));
        if (!Number.isFinite(idx)) return;
        vscode.postMessage({ type: 'restoreCheckpoint', messageIndex: idx });
      });
    });
    messagesEl.querySelectorAll('.msg-actions button[data-act]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var act = btn.getAttribute('data-act');
        var idx = Number(btn.getAttribute('data-idx'));
        var m = messages[idx];
        if (!m) return;
        if (act === 'copy') {
          copyText(m.content || '');
          return;
        }
        if (act === 'tts') {
          toggleTts(m.content || '', btn);
          return;
        }
        if (act === 'regen') {
          vscode.postMessage({ type: 'regenerate', messageIndex: idx });
          return;
        }
        if (act === 'branch') {
          vscode.postMessage({ type: 'branchAt', messageIndex: idx });
        }
      });
    });
    bindStepTargetClicks(messagesEl);
    enhanceMathAndMermaid(messagesEl, messages);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function renderUserChips(list) {
    if (!list || !list.length) return '';
    return '<div class="attach-row msg-chips">' + list.map(function (c) {
      var label = escapeHtml(c.label || c.path || '');
      var attrs = c.path
        ? ' data-path="' + escapeHtml(c.path) + '" title="' + escapeHtml(c.path) + '"'
        : ' title="' + label + '"';
      return '<span class="attach-chip msg-chip' + (c.path ? ' clickable' : '') + '"' + attrs + '>' +
        '<span class="kind">' + escapeHtml(c.kind || '') + '</span>' + label + '</span>';
    }).join('') + '</div>';
  }

  function bindStepTargetClicks(root) {
    root.querySelectorAll('details.step-row').forEach(function (d) {
      if (d.getAttribute('data-user-bound') === '1') return;
      d.setAttribute('data-user-bound', '1');
      d.addEventListener('toggle', function () {
        if (d.open) d.setAttribute('data-user-open', '1');
        else d.removeAttribute('data-user-open');
      });
    });
    root.querySelectorAll('.step-target[data-path], .msg-chip[data-path]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var p = el.getAttribute('data-path') || '';
        if (p) vscode.postMessage({ type: 'openPath', path: p });
      });
    });
  }

  function codeFromBlock(btn) {
    var block = btn && btn.closest ? btn.closest('.code-block') : null;
    var pre = block && block.querySelector('pre');
    if (!pre) return '';
    var code = pre.querySelector('code');
    return (code || pre).textContent || '';
  }

  function copyText(text) {
    vscode.postMessage({ type: 'copyText', text: text });
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }

  function toggleTts(text, btn) {
    if (!ttsSupported) return;
    if (speechSynthesis.speaking) {
      speechSynthesis.cancel();
      btn.textContent = '🔊';
      btn.title = 'Play';
      return;
    }
    var plain = String(text || '').replace(/[#*_\\\`\\[\\]()]/g, ' ').replace(/\\s+/g, ' ').trim();
    if (!plain) return;
    ttsUtterance = new SpeechSynthesisUtterance(plain);
    ttsUtterance.rate = 1;
    ttsUtterance.onend = function () { btn.textContent = '🔊'; btn.title = 'Play'; };
    btn.textContent = '⏹';
    btn.title = 'Stop';
    speechSynthesis.speak(ttsUtterance);
  }

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normalizeAssistantContent(raw) {
    return (${stripCheckpointForChat.toString()})((${stripOperationalFooter.toString()})(raw));
  }

  function preprocessLatex(content) {
    var codeBlocks = [];
    var text = String(content || '').replace(/(\`\`\`[\\s\\S]*?\`\`\`|\`[^\`\\n]*\`)/g, function (m) {
      var i = codeBlocks.length;
      codeBlocks.push(m);
      return '<<CODE_BLOCK_' + i + '>>';
    });
    text = text.replace(/\\\\\\[([\\s\\S]*?)\\\\\\]/g, function (_m, inner) {
      return '\\n$$' + inner + '$$\\n';
    });
    text = text.replace(/\\\\\\(([\\s\\S]*?)\\\\\\)/g, function (_m, inner) {
      return '$' + inner + '$';
    });
    text = text.replace(/<<CODE_BLOCK_(\\d+)>>/g, function (_m, i) { return codeBlocks[Number(i)] || ''; });
    return text;
  }

  function sanitizeHtml(dirty) {
    if (window.DOMPurify && typeof window.DOMPurify.sanitize === 'function') {
      return window.DOMPurify.sanitize(dirty, { USE_PROFILES: { html: true } });
    }
    return dirty;
  }

  function renderMarkdown(src) {
    var text = preprocessLatex(src);
    if (window.marked) {
      try {
        marked.setOptions({
          gfm: true,
          breaks: true,
          highlight: function (code, lang) {
            if (window.hljs) {
              try {
                if (lang && hljs.getLanguage(lang)) {
                  return hljs.highlight(code, { language: lang }).value;
                }
                return hljs.highlightAuto(code).value;
              } catch (e) {}
            }
            return escapeHtml(code);
          },
        });
        var rendered = sanitizeHtml(marked.parse(text));
        return postProcessMarkdownHtml(rendered);
      } catch (e) {
        /* fall through */
      }
    }
    return legacyMarkdown(text);
  }

  function postProcessMarkdownHtml(html) {
    try {
    var div = document.createElement('div');
    if (!div || typeof div.querySelectorAll !== 'function') return html;
    div.innerHTML = sanitizeHtml(html);
    div.querySelectorAll('pre').forEach(function (pre) {
      var code = pre.querySelector('code');
      var cls = (code && code.className) || '';
      var langMatch = /(?:language-|lang-)([\\w-]+)/.exec(cls);
      var lang = langMatch ? langMatch[1] : '';
      var raw = code ? code.textContent || '' : pre.textContent || '';
      if (lang.toLowerCase() === 'mermaid') {
        var wrap = document.createElement('div');
        wrap.className = 'mermaid-wrap';
        wrap.setAttribute('data-mermaid', raw);
        wrap.textContent = 'Rendering diagram…';
        pre.parentNode.replaceChild(wrap, pre);
        return;
      }
      var block = document.createElement('div');
      block.className = 'code-block';
      var toolbar = document.createElement('div');
      toolbar.className = 'code-toolbar';
      toolbar.innerHTML = '<span class="lang">' + escapeHtml(lang || 'code') + '</span>' +
        (lang.toLowerCase() === 'python'
          ? '<button type="button" class="run-py">Run</button>'
          : '') +
        '<button type="button" class="copy-code">Copy</button>';
      block.appendChild(toolbar);
      block.appendChild(pre.cloneNode(true));
      pre.parentNode.replaceChild(block, pre);
    });
    div.querySelectorAll('table').forEach(function (table) {
      var wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });
    return div.innerHTML;
    } catch (e) {
      return html;
    }
  }

  function renderMath(root) {
    if (!window.renderMathInElement) return;
    try {
      renderMathInElement(root, {
        delimiters: [
          { left: '$$$$', right: '$$$$', display: true },
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
          { left: '\\\\(', right: '\\\\)', display: false },
          { left: '\\\\[', right: '\\\\]', display: true },
        ],
        throwOnError: false,
      });
    } catch (e) {}
  }

  function renderMermaidNodes(nodes) {
    nodes.forEach(function (el, i) {
      var code = el.getAttribute('data-mermaid') || '';
      var id = 'mmd-' + Date.now() + '-' + i;
      mermaid.render(id, code).then(function (res) {
        el.innerHTML = res.svg;
      }).catch(function () {
        el.innerHTML = '<pre><code>' + escapeHtml(code) + '</code></pre>';
      });
    });
  }

  function enhanceMathAndMermaid(root, messages) {
    var mermaidNodes = Array.prototype.slice.call(root.querySelectorAll('[data-mermaid]'));
    var needsMath = looksLikeMath(root.textContent) || (messages || []).some(function (m) {
      return looksLikeMath(m && (m.content || m.reasoning));
    });
    if (!mermaidNodes.length && !needsMath) return;
    if (needsMath) {
      ensureKatex().then(function () { renderMath(root); }).catch(function () {});
    }
    if (mermaidNodes.length) {
      ensureMermaid().then(function () { renderMermaidNodes(mermaidNodes); }).catch(function () {
        mermaidNodes.forEach(function (el) {
          var code = el.getAttribute('data-mermaid') || '';
          el.innerHTML = '<pre><code>' + escapeHtml(code) + '</code></pre>';
        });
      });
    }
  }

  function legacyMarkdown(src) {
    var text = escapeHtml(src);
    text = text.replace(/\`\`\`([\\w-]*)\\n([\\s\\S]*?)\`\`\`/g, function (_m, lang, code) {
      return '<pre><code class="lang-' + escapeHtml(lang) + '">' + code + '</code></pre>';
    });
    text = text.replace(/\`([^\`\\n]+)\`/g, '<code>$1</code>');
    text = text.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
    text = text.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^)]+)\\)/g, '<a href="$2">$1</a>');
    text = text.replace(/^(#{1,4})\\s+(.+)$/gm, function (_m, hashes, title) {
      var n = hashes.length;
      return '<h' + n + '>' + title + '</h' + n + '>';
    });
    text = text.replace(/^(?:- |\\* )(.+)$/gm, '<li>$1</li>');
    text = text.replace(/(<li>[\\s\\S]*?<\\/li>)/g, '<ul>$1</ul>');
    text = text.replace(/\\n\\n/g, '</p><p>');
    text = '<p>' + text + '</p>';
    text = text.replace(/<p><\\/p>/g, '');
    return text;
  }

  messagesEl.addEventListener('click', function (e) {
    var copyBtn = e.target.closest && e.target.closest('button.copy-code');
    if (copyBtn) {
      e.preventDefault();
      e.stopPropagation();
      copyText(codeFromBlock(copyBtn));
      copyBtn.textContent = 'Copied';
      setTimeout(function () { copyBtn.textContent = 'Copy'; }, 1200);
      return;
    }
    var runBtn = e.target.closest && e.target.closest('button.run-py');
    if (runBtn) {
      e.preventDefault();
      e.stopPropagation();
      vscode.postMessage({ type: 'runPython', code: codeFromBlock(runBtn), fromRunButton: true });
      return;
    }
    var a = e.target.closest && e.target.closest('a');
    if (a && a.href) {
      e.preventDefault();
      vscode.postMessage({ type: 'openExternal', url: a.href });
    }
  });

  function hideAskUser() {
    pendingAsk = null;
    pendingAskSelected = [];
    if (!askUserCard) return;
    askUserCard.classList.remove('visible');
    askUserCard.hidden = true;
    if (askUserOptions) askUserOptions.innerHTML = '';
    if (askUserFree) askUserFree.classList.remove('visible');
    if (askUserInput) askUserInput.value = '';
    if (askUserSubmit) askUserSubmit.hidden = true;
  }

  function postAskAnswer(payload) {
    if (!pendingAsk) return;
    vscode.postMessage({
      type: 'askUserAnswer',
      id: pendingAsk.id,
      dismissed: !!payload.dismissed,
      selected: payload.selected || [],
      text: payload.text,
    });
    hideAskUser();
  }

  function showAskUser(msg) {
    pendingAsk = {
      id: String(msg.id || ''),
      question: String(msg.question || ''),
      options: Array.isArray(msg.options) ? msg.options.map(function (o) { return String(o); }) : [],
      multiple: !!msg.multiple,
      allowFreeText: msg.allowFreeText !== false,
    };
    pendingAskSelected = [];
    if (!askUserCard || !askUserQuestion || !askUserOptions) return;
    askUserCard.hidden = false;
    askUserCard.classList.add('visible');
    askUserQuestion.textContent = pendingAsk.question;
    askUserOptions.innerHTML = '';
    pendingAsk.options.forEach(function (opt) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt;
      btn.addEventListener('click', function () {
        if (pendingAsk.multiple) {
          var i = pendingAskSelected.indexOf(opt);
          if (i >= 0) pendingAskSelected.splice(i, 1);
          else pendingAskSelected.push(opt);
          btn.classList.toggle('selected', pendingAskSelected.indexOf(opt) >= 0);
          return;
        }
        postAskAnswer({ selected: [opt] });
      });
      askUserOptions.appendChild(btn);
    });
    var showFree = !pendingAsk.options.length || (pendingAsk.allowFreeText && !pendingAsk.multiple);
    if (pendingAsk.options.length && pendingAsk.allowFreeText && !pendingAsk.multiple) {
      var other = document.createElement('button');
      other.type = 'button';
      other.textContent = 'Other…';
      other.addEventListener('click', function () {
        if (askUserFree) askUserFree.classList.add('visible');
        if (askUserInput) askUserInput.focus();
      });
      askUserOptions.appendChild(other);
      showFree = false;
    }
    if (askUserFree) {
      if (showFree) askUserFree.classList.add('visible');
      else askUserFree.classList.remove('visible');
    }
    if (askUserSubmit) askUserSubmit.hidden = !pendingAsk.multiple;
    if (showFree && askUserInput) askUserInput.focus();
    askUserCard.scrollIntoView({ block: 'nearest' });
  }

  if (askUserSend) {
    askUserSend.addEventListener('click', function () {
      postAskAnswer({ text: askUserInput ? askUserInput.value : '' });
    });
  }
  if (askUserInput) {
    askUserInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        postAskAnswer({ text: askUserInput.value });
      }
    });
  }
  if (askUserSubmit) {
    askUserSubmit.addEventListener('click', function () {
      if (!pendingAskSelected.length) return;
      postAskAnswer({ selected: pendingAskSelected.slice() });
    });
  }
  if (askUserDismiss) {
    askUserDismiss.addEventListener('click', function () {
      postAskAnswer({ dismissed: true });
    });
  }

  var clearBtn = document.getElementById('clearQueueBtn');
  if (clearBtn) {
    clearBtn.addEventListener('click', function () {
      vscode.postMessage({ type: 'clearQueue' });
    });
  }

  bindEmptyCtas();
  syncModeChip();
  syncPermChip();
  syncSendButton();
  renderTabs();
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}
