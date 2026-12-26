use std::path::Path;

fn main() {
	// `node scripts/desktop-bundle.mjs` fills `resources/cli` and `resources/node`; tauri-build then
	// copies them beside the binary (and the installer bundles them). A debug `cargo build` without
	// the bundle keeps working with empty placeholder directories — the app falls back to `anvil` on
	// PATH — while a bundled build without them would ship an installer that cannot start its own
	// server, so that fails here with a pointer to the script.
	let dev = std::env::var("DEP_TAURI_DEV").as_deref() == Ok("true");
	let cli = Path::new("resources/cli/node_modules/@anvil-agent/cli/dist/bin/anvil.js");
	let runtime = if cfg!(windows) { "resources/node/node.exe" } else { "resources/node/bin/node" };
	if dev {
		for dir in ["resources/cli", "resources/node"] {
			if !Path::new(dir).exists() {
				let _ = std::fs::create_dir_all(dir);
			}
		}
	} else if !cli.is_file() || !Path::new(runtime).is_file() {
		panic!(
			"the bundled CLI and Node runtime are missing: run `node scripts/desktop-bundle.mjs` from the repository root before building a release or installer"
		);
	}
	tauri_build::build()
}
