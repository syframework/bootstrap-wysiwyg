import {defineConfig} from 'vitest/config';

// The engine runs in the browser, against `window` and a loaded HugeRTE. jsdom
// provides the first, `tests/js/stubs/hugerte.js` the second.
export default defineConfig({
	test: {
		environment: 'jsdom',
		include: ['tests/js/**/*.test.js'],
		restoreMocks: true,
		coverage: {
			provider: 'v8',
			reporter: ['text'],
			// Only the shipped engine and the `sy*` plugin are measured: the
			// editor library itself is third-party code loaded from the CDN.
			include: ['assets/js/wysiwyg.js', 'assets/js/plugins/sy*.js'],
			thresholds: {
				statements: 80,
				branches: 80,
				functions: 80,
				lines: 80,
			},
		},
	},
});
