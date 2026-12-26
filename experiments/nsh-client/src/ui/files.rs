//! The files screen: one directory of the workspace at a time, and the text of one of its files.

use nsh_base::theme;
use nsh_core::prelude::*;

use super::{action, code, field, note, panel, title, App, Tone};
use crate::api::model::{DirEntry, DirListing, FileText};

/// What the files screen shows and what it asks of the server.
#[derive(Clone)]
pub struct FilesState {
	pub path: Signal<String>,
	pub listing: Signal<Option<DirListing>>,
	pub file: Signal<Option<FileText>>,
}

impl FilesState {
	pub fn new() -> FilesState {
		FilesState {
			path: signal(".".to_owned()),
			listing: signal(None),
			file: signal(None),
		}
	}

	/// Lists one directory of the workspace.
	pub fn browse(&self, app: &App, path: String) {
		let Some(client) = app.client() else { return };
		self.path.set(path.clone());
		let state = self.clone();
		let app = app.clone();
		client.files(&path, move |answer| match answer {
			Ok(listing) => state.listing.set(Some(listing)),
			Err(error) => app.fail(&error),
		});
	}

	/// Reads one text file of the workspace.
	pub fn open(&self, app: &App, path: String) {
		let Some(client) = app.client() else { return };
		let state = self.clone();
		let app = app.clone();
		client.file(&path, move |answer| match answer {
			Ok(file) => state.file.set(Some(file)),
			Err(error) => app.fail(&error),
		});
	}

	/// The directory above the one shown.
	pub fn up(&self, app: &App) {
		let path = self.path.get();
		let up = match path.rfind('/') {
			Some(0) => "/".to_owned(),
			Some(at) => path[..at].to_owned(),
			None => ".".to_owned(),
		};
		self.browse(app, up);
	}
}

/// The path to list, the directory it holds, and the text of the file that was opened.
pub fn screen(app: App) -> impl IntoElement {
	let shown = app.files.clone();
	let typed = app.files.clone();
	let pressed = app.clone();
	let up = app.clone();
	let listing = app.files.clone();
	let file = app.files.clone();
	view()
		.flex_1()
		.flex_col()
		.gap_3()
		.p_3()
		.child(
			panel()
				.child(title("Files"))
				.child(field(
					"Path",
					move || shown.path.get(),
					".",
					move |text: &str| typed.path.set(text.to_owned()),
				))
				.child(
					view()
						.flex_row()
						.items_center()
						.gap_2()
						.child(action("List", Tone::Primary, {
							let app = pressed.clone();
							move || {
								let path = app.files.path.get();
								app.files.browse(&app, path);
							}
						}))
						.child(action("Up", Tone::Plain, move || up.files.up(&up))),
				)
				.child(
					scroll()
						.h(px(240.0))
						.child(each(
							move || listing.listing.get().map(|listing| listing.entries).unwrap_or_default(),
							|entry| entry.name.clone(),
							move |entry, _| entry_row(app.clone(), entry),
						)),
				),
		)
		.child(
			panel().flex_1().child(title(move || match file.file.get() {
				Some(file) => file.path,
				None => "No file open".to_owned(),
			}))
			.child(scroll().flex_1().child(code(move || match file.file.get() {
				Some(file) => file.text,
				None => String::new(),
			}))),
		)
}

/// One entry of a directory; a press lists a directory or opens a file.
fn entry_row(app: App, entry: ReadSignal<DirEntry>) -> AnyElement {
	dynamic(move || {
		let entry = entry.get();
		let pressed = app.clone();
		let name = entry.name.clone();
		let is_dir = entry.kind == "dir";
		let path = {
			let base = pressed.files.path.get();
			join(&base, &name)
		};
		let kind = entry.kind.clone();
		let size = match entry.size {
			Some(size) if !is_dir => format!("{} bytes", size),
			_ => kind,
		};
		view()
			.flex_row()
			.items_center()
			.gap_2()
			.px_2()
			.py_1()
			.rounded_md()
			.bg(move || theme().muted)
			.on_press(move || {
				if is_dir {
					pressed.files.browse(&pressed, path.clone());
				} else {
					pressed.files.open(&pressed, path.clone());
				}
			})
			.child(text(name).text_sm().truncate().flex_1())
			.child(note(size))
			.into_element()
	})
}

/// The path of an entry of a directory.
fn join(base: &str, name: &str) -> String {
	if base.is_empty() || base == "." {
		name.to_owned()
	} else if base.ends_with('/') {
		format!("{base}{name}")
	} else {
		format!("{base}/{name}")
	}
}
