/**
 * Fire due automations while the IDE process is open.
 */

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { isAutomationDue, listAutomations, markAutomationRun } from './automationStore';

let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

function cliPath(extensionPath: string): string | undefined {
	const candidates = [
		path.join(extensionPath, '..', '..', 'scripts', 'codeforge-cli.mjs'),
		path.join(extensionPath, 'scripts', 'codeforge-cli.mjs'),
	];
	return candidates.find(p => fs.existsSync(p));
}

async function runDue(extensionPath: string, log?: vscode.OutputChannel): Promise<void> {
	if (running) return;
	running = true;
	try {
		const cli = cliPath(extensionPath);
		if (!cli) {
			log?.appendLine('Automations: codeforge CLI not found');
			return;
		}
		for (const job of listAutomations()) {
			if (!isAutomationDue(job)) continue;
			if (!fs.existsSync(job.workspace)) {
				log?.appendLine(`Automations: workspace missing for ${job.id}`);
				continue;
			}
			markAutomationRun(job.id);
			await new Promise<void>(resolve => {
				const child = spawn(
					process.execPath,
					[cli, 'agent', 'run', '--workspace', job.workspace, '--task', job.task],
					{ cwd: job.workspace, windowsHide: true }
				);
				child.on('close', code => {
					log?.appendLine(`Automations: ${job.id} exited ${code ?? 'null'}`);
					resolve();
				});
				child.on('error', err => {
					log?.appendLine(`Automations: ${job.id} failed: ${err.message}`);
					resolve();
				});
			});
		}
	} finally {
		running = false;
	}
}

export function startAutomationScheduler(
	context: vscode.ExtensionContext,
	log?: vscode.OutputChannel
): void {
	if (timer) return;
	const tick = () => {
		void runDue(context.extensionPath, log);
	};
	timer = setInterval(tick, 30_000);
	context.subscriptions.push({
		dispose: () => {
			if (timer) clearInterval(timer);
			timer = undefined;
		},
	});
	tick();
}
