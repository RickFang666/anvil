//! The checkpoints screen: what a session's writes and edits recorded, what they changed, and what
//! puts a file back.

use nsh_base::theme;
use nsh_core::prelude::*;

use super::{action, code, field, note, panel, title, App, Tone};
use crate::api::model::{Checkpoint, CheckpointDiff};

/// What the checkpoints screen shows and what it asks of the server.
#[derive(Clone)]
pub struct CheckpointsState {
	pub session: Signal<String>,
	pub list: Signal<Vec<Checkpoint>>,
	pub diffs: Signal<Vec<CheckpointDiff>>,
	pub undone: Signal<String>,
}

impl CheckpointsState {
	pub fn new() -> CheckpointsState {
		CheckpointsState {
			session: signal(String::new()),
			list: signal(Vec::new()),
			diffs: signal(Vec::new()),
			undone: signal(String::new()),
		}
	}

	/// What the session's writes and edits recorded, and what they changed.
	pub fn load(&self, app: &App) {
		let Some(client) = app.client() else { return };
		let session = self.session.get();
		if session.trim().is_empty() {
			app.fail("a session is needed");
			return;
		}
		let state = self.clone();
		let app = app.clone();
		client.checkpoints(&session, {
			let state = state.clone();
			let app = app.clone();
			move |answer| match answer {
				Ok(checkpoints) => state.list.set(checkpoints),
				Err(error) => app.fail(&error),
			}
		});
		client.checkpoint_diffs(&session, move |answer| match answer {
			Ok(diffs) => state.diffs.set(diffs),
			Err(error) => app.fail(&error),
		});
	}

	/// Puts a file back the way it was: the newest checkpoint, or the one named.
	pub fn undo(&self, app: &App, id: Option<String>) {
		let Some(client) = app.client() else { return };
		let session = self.session.get();
		if session.trim().is_empty() {
			app.fail("a session is needed");
			return;
		}
		let state = self.clone();
		let app = app.clone();
		client.undo_checkpoint(&session, id.as_deref(), move |answer| match answer {
			Ok(undone) => {
				state.undone.set(format!("put {} back the way it was", undone.undone.path));
				state.load(&app);
			}
			Err(error) => app.fail(&error),
		});
	}
}

/// The session whose checkpoints to show, the checkpoints themselves and the diffs they add up to.
pub fn screen(app: App) -> impl IntoElement {
	let shown = app.checkpoints.clone();
	let typed = app.checkpoints.clone();
	let pressed = app.clone();
	let undone = app.clone();
	let asked = app.checkpoints.clone();
	let said = app.checkpoints.clone();
	let list = app.checkpoints.clone();
	let diffs = app.checkpoints.clone();
	view()
		.flex_1()
		.flex_col()
		.gap_3()
		.p_3()
		.child(
			panel()
				.child(title("Checkpoints"))
				.child(field(
					"Session",
					move || shown.session.get(),
					"the id of a session",
					move |text: &str| typed.session.set(text.to_owned()),
				))
				.child(
					view()
						.flex_row()
						.items_center()
						.gap_2()
						.child(action("Load", Tone::Primary, move || pressed.checkpoints.load(&pressed)))
						.child(action("Undo the newest", Tone::Danger, move || undone.checkpoints.undo(&undone, None))),
				)
				.child(when(
					move || !asked.undone.get().is_empty(),
					move || {
						let said = said.clone();
						note(move || said.undone.get())
					},
				)),
		)
		.child(
			scroll().flex_1().child(
				view()
					.flex_col()
					.gap_2()
					.child(each(
						move || list.list.get(),
						|checkpoint| checkpoint.id.clone(),
						move |checkpoint, _| checkpoint_row(app.clone(), checkpoint),
					))
					.child(each(
						move || diffs.diffs.get(),
						|diff| diff.path.clone(),
						|diff, _| diff_row(diff),
					)),
			),
		)
}

/// One checkpoint; its button puts that file back.
fn checkpoint_row(app: App, checkpoint: ReadSignal<Checkpoint>) -> AnyElement {
	dynamic(move || {
		let checkpoint = checkpoint.get();
		let pressed = app.clone();
		let id = checkpoint.id.clone();
		let name = format!("{} · {}", checkpoint.tool, checkpoint.path);
		let state = if checkpoint.existed { "edited" } else { "created" };
		view()
			.flex_row()
			.items_center()
			.gap_2()
			.px_2()
			.py_1()
			.rounded_md()
			.bg(move || theme().muted)
			.child(text(name).text_sm().truncate().flex_1())
			.child(note(state))
			.child(action("Undo", Tone::Danger, move || pressed.checkpoints.undo(&pressed, Some(id.clone()))))
			.into_element()
	})
}

/// What a session changed in one file.
fn diff_row(diff: ReadSignal<CheckpointDiff>) -> AnyElement {
	dynamic(move || {
		let diff = diff.get();
		let name = format!("{} · {}", diff.tool, diff.path);
		let counts = format!("+{} −{}", diff.added, diff.removed);
		view()
			.flex_col()
			.gap_1()
			.p_2()
			.rounded_md()
			.border(px(1.0))
			.border_color(move || theme().border)
			.child(text(name).text_sm().font_weight(FontWeight::MEDIUM).truncate())
			.child(note(counts))
			.child(code(diff.patch))
			.into_element()
	})
}
