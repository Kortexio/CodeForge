/**
 * The harness carries no stack by default: a Node workspace sees no dotnet tool, no .NET text
 * and no .NET skill; a .NET workspace gets the dotnet tool from its marker files.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-unsafe-return -- same vscode mock as the other agent-loop suites
jest.mock('vscode', () => require('../../support/vscodeFsMock'));
jest.setTimeout(60_000);

import { runLoop } from './support/runLoop';
import { reply } from './support/scriptedModel';

type ToolDef = { function?: { name?: string; description?: string } };

function toolNames(tools: unknown[] | undefined): string[] {
	return (tools ?? []).map(t => String((t as ToolDef).function?.name ?? ''));
}

const DOTNET_TEXT = /\.NET|csproj|\bdotnet\b|xUnit|Razor|cshtml/i;

describe('stack-agnostic harness', () => {
	it('Node workspace: no dotnet tool, no .NET text in system prompt or tool descriptions', async () => {
		const r = await runLoop({
			files: {
				'package.json': '{ "name": "app", "scripts": { "test": "vitest run" } }\n',
				'src/entity.ts': 'export class Entity {}\n',
			},
			task: 'Add unit tests for the entity and set up the solution scaffold.',
			script: [reply({ content: 'blocked: scripted test stops here' })],
			humanInLoop: true,
			weakProfile: false,
		});
		const first = r.requests[0].body;
		expect(toolNames(first.tools)).not.toContain('dotnet');
		const system = JSON.stringify((first.messages ?? [])[0]);
		expect(system).not.toMatch(DOTNET_TEXT);
		const descriptions = (first.tools ?? []).map(t => String((t as ToolDef).function?.description ?? ''));
		for (const d of descriptions) expect(d).not.toMatch(DOTNET_TEXT);
		const everything = JSON.stringify(first.messages ?? []);
		expect(everything).not.toMatch(DOTNET_TEXT);
	});

	it('.NET workspace with the project below the root: the dotnet tool is offered', async () => {
		const r = await runLoop({
			files: {
				'src/App/App.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>\n',
				'src/App/Program.cs': 'System.Console.WriteLine(1);\n',
			},
			task: 'Build the app.',
			script: [reply({ content: 'blocked: scripted test stops here' })],
			humanInLoop: true,
			weakProfile: false,
		});
		expect(toolNames(r.requests[0].body.tools)).toContain('dotnet');
	});
});
