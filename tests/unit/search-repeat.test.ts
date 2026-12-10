import {
	createSearchRepeatState,
	isRedundantSearchPattern,
	SEARCH_SAME_PATH_MAX,
} from '../../extensions/codeforge/src/agent/searchRepeat';

describe('search repeat', () => {
	it('treats a growing | pattern as the same query', () => {
		expect(
			isRedundantSearchPattern('save-system', 'save-system|loadOptions')
		).toBe(true);
		expect(
			isRedundantSearchPattern(
				'saveData|loadGame|saveGame',
				'saveData|loadGame|saveGame|GameOptions|save-system|MatchResultInfo'
			)
		).toBe(true);
		expect(isRedundantSearchPattern('foo', 'bar')).toBe(false);
		expect(isRedundantSearchPattern('save', 'saveData')).toBe(false);
	});

	it('refuses a fourth search on the same path and a superset on the second', () => {
		const st = createSearchRepeatState();
		expect(st.decide('main.ts', 'a')).toBe('ok');
		st.record('main.ts', 'a');
		expect(st.decide('main.ts', 'a|b')).toBe('refuse');

		const cap = createSearchRepeatState();
		for (let i = 0; i < SEARCH_SAME_PATH_MAX; i++) {
			expect(cap.decide('main.ts', `sym${i}`)).toBe('ok');
			cap.record('main.ts', `sym${i}`);
		}
		expect(cap.decide('main.ts', 'other')).toBe('refuse');
		expect(cap.decide('other.ts', 'a')).toBe('ok');
		cap.resetPath('main.ts');
		expect(cap.decide('main.ts', 'a')).toBe('ok');
	});
});
