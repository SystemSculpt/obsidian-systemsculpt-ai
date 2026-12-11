const base = require('./jest.base.config.cjs');

module.exports = {
	...base,
	roots: ['<rootDir>/src'],
	testMatch: ['<rootDir>/src/services/embeddings/**/__tests__/**/*.test.ts']
};
