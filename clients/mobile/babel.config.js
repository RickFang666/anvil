// The Expo preset compiles TypeScript, JSX and the workspace package's TypeScript sources Metro bundles.
module.exports = function (api) {
	api.cache(true);
	return {
		presets: ["babel-preset-expo"],
	};
};
