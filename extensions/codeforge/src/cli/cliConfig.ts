/**
 * ~/.CodeForge/cli-config.json and the CLI status line.
 */

import * as fs from 'fs';
import * as path from 'path';
import { cliConfigFile, homeRoot } from '../storage/paths';

export interface CliConfig {
	statusline: string;
	model?: string;
	serverId?: string;
}

export const DEFAULT_CLI_CONFIG: CliConfig = {
	statusline: 'codeforge {model} {workspace}',
};

export function readCliConfig(file = cliConfigFile()): CliConfig {
	try {
		const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<CliConfig>;
		return {
			statusline: String(raw.statusline ?? DEFAULT_CLI_CONFIG.statusline),
			model: raw.model ? String(raw.model) : undefined,
			serverId: raw.serverId ? String(raw.serverId) : undefined,
		};
	} catch {
		return { ...DEFAULT_CLI_CONFIG };
	}
}

export function writeCliConfig(config: CliConfig, file = cliConfigFile()): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

export function formatStatusline(
	template: string,
	vars: { model?: string; workspace?: string; server?: string }
): string {
	return template
		.replace(/\{model\}/g, vars.model || '-')
		.replace(/\{workspace\}/g, vars.workspace || '-')
		.replace(/\{server\}/g, vars.server || '-')
		.replace(/\{home\}/g, homeRoot());
}
