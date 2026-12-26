// Metro watches the whole repository so the phone bundles the same `@anvil-agent/client-api`
// sources the web client and the desktop shell use, and resolves modules from both node_modules.
const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const projectRoot = __dirname;
const repoRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);

config.watchFolders = [repoRoot];
config.resolver.nodeModulesPaths = [
	path.resolve(projectRoot, "node_modules"),
	path.resolve(repoRoot, "node_modules"),
];

module.exports = config;
