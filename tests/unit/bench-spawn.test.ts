import { benchProcessEnv, isNodeBinary } from '../../extensions/codeforge/src/settings/benchSpawn';

describe('bench spawn from the installed editor', () => {
	it('treats node.exe as Node and CodeForge.exe as the editor', () => {
		expect(isNodeBinary('C:\\Program Files\\nodejs\\node.exe')).toBe(true);
		expect(isNodeBinary('/usr/bin/node')).toBe(true);
		expect(isNodeBinary('C:\\Users\\vitor\\AppData\\Local\\Programs\\CodeForge\\CodeForge.exe')).toBe(
			false
		);
	});

	it('sets ELECTRON_RUN_AS_NODE only when the binary is the editor', () => {
		const editor = benchProcessEnv({ PATH: 'x' }, 'C:\\CodeForge\\CodeForge.exe', {
			CODEFORGE_EXT_OUT: 'C:\\CodeForge\\resources\\app\\extensions\\codeforge\\out',
		});
		expect(editor.ELECTRON_RUN_AS_NODE).toBe('1');
		expect(editor.CODEFORGE_EXT_OUT).toContain('out');

		const node = benchProcessEnv({ PATH: 'x' }, 'C:\\Program Files\\nodejs\\node.exe', {});
		expect(node.ELECTRON_RUN_AS_NODE).toBeUndefined();
	});
});
