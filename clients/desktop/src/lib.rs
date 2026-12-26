//! The app's Rust UI: its root component, which `nsh run`, `nsh package`
//! and `cargo run` mount.

pub mod api;
pub mod ui;

use std::time::Duration;

use nsh_core::element::desktop::window as app_window;
use nsh_core::prelude::*;

/// The app's UI set (`nsh.json` `"rust"`): what a TSX entry may import from
/// `anvil/native` (`README.md`, "Adding a TSX entry").
#[native_module("anvil/native")]
fn native(registry: &mut Registry) {
	registry.register::<App>();
}

/// The application's root component: the first window's content on the
/// desktops, the app's screen off them.
#[component]
pub fn App() -> impl IntoElement {
	let app = ui::App::new();
	// The client answers on its own threads; the frames they hand over are
	// taken on the one that draws.
	let pump = app.clone();
	set_interval(Duration::from_millis(16), move || {
		if let Some(client) = pump.client() {
			client.drain();
		}
	});
	let content = move || ui::root(app.clone());
	// One declaration everywhere: off the desktops `window()` shows its
	// content in the app's one surface.
	app_window().id("main").content(content)
}
