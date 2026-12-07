const mobile = require('./jest.mobile-interactions.config.cjs');
const critical = require('./jest.chatview-critical-risk.config.cjs');

module.exports = {
	...mobile,
	testMatch: mobile.testMatch.filter((suite) => !critical.testMatch.includes(suite))
};
