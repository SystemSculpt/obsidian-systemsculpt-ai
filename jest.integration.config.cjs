const base = require('./jest.base.config.cjs');

module.exports = {
	...base,
	roots: ['<rootDir>/testing/integration'],
	testMatch: ['**/*.test.ts'],
	testTimeout: 30000,
	setupFilesAfterEnv: [...base.setupFilesAfterEnv, '<rootDir>/testing/integration/host-setup.ts'],
	moduleNameMapper: {
		...base.moduleNameMapper,
		'^obsidian$': '<rootDir>/testing/integration/mocks/obsidian-host.js'
	},
	transformIgnorePatterns: [
		'<rootDir>/node_modules/',
		'<rootDir>/main\\.js$'
	]
};
