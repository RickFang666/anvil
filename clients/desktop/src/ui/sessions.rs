//! The sessions screen: the sessions on disk, a search across them, and what one of them holds.

use nsh_base::{input, theme};
use nsh_core::prelude::*;

use super::{action, code, compact, note, panel, title, App, Tone};
use crate::api::model::{Delegations, RunEvent, SessionMatch, SessionSummary, TodoItem, TranscriptUsage};

/// One event of a session's log.
#[derive(Clone, PartialEq)]
pub struct Entry {
	pub id: u64,
	pub kind: String,
	pub detail: String,
}

/// What the sessions screen shows and what it asks of the server.
#[derive(Clone)]
pub struct SessionsState {
	pub list: Signal<Vec<SessionSummary>>,
	pub query: Signal<String>,
	pub matches: Signal<Vec<SessionMatch>>,
	pub selected: Signal<String>,
	pub entries: Signal<Vec<Entry>>,
	pub todos: Signal<Vec<TodoItem>>,
	pub delegations: Signal<Option<Delegations>>,
	pub usage: Signal<Option<TranscriptUsage>>,
	pub stream: Stored<Option<u64>>,
}

impl SessionsState {
	pub fn new() -> SessionsState {
		SessionsState {
			list: signal(Vec::new()),
			query: signal(String::new()),
			matches: signal(Vec::new()),
			selected: signal(String::new()),
			entries: signal(Vec::new()),
			todos: signal(Vec::new()),
			delegations: signal(None),
			usage: signal(None),
			stream: stored(None),
		}
	}

	/// The sessions on disk, newest first.
	pub fn load(&self, app: &App) {
		let Some(client) = app.client() else { return };
		let app = app.clone();
		client.sessions(move |answer| match answer {
			Ok(sessions) => app.sessions.list.set(sessions),
			Err(error) => app.fail(&error),
		});
	}

	/// The entries of the sessions that hold what was typed.
	pub fn search(&self, app: &App) {
		let Some(client) = app.client() else { return };
		let query = self.query.get();
		if query.trim().is_empty() {
			self.matches.set(Vec::new());
			return;
		}
		let app = app.clone();
		client.search_sessions(&query, move |answer| match answer {
			Ok(found) => app.sessions.matches.set(found),
			Err(error) => app.fail(&error),
		});
	}

	/// Shows one session: the events it keeps appending, its todo list, its delegations and what
	/// its transcript spent.
	pub fn open(&self, app: &App, id: String) {
		let Some(client) = app.client() else { return };
		if let Some(stream) = self.stream.replace(None) {
			client.cancel(stream);
		}
		self.selected.set(id.clone());
		self.entries.set(Vec::new());
		self.todos.set(Vec::new());
		self.delegations.set(None);
		self.usage.set(None);
		app.checkpoints.session.set(id.clone());

		let frames = self.clone();
		let ended = app.clone();
		let stream = client.follow_session(
			&id,
			0,
			move |seq, event, data| frames.push(seq, event, data),
			move |error| {
				if let Some(error) = error {
					ended.fail(&error);
				}
			},
		);
		self.stream.replace(Some(stream));

		let state = self.clone();
		let app = app.clone();
		client.session_todos(&id, {
			let state = state.clone();
			let app = app.clone();
			move |answer| match answer {
				Ok(todos) => state.todos.set(todos),
				Err(error) => app.fail(&error),
			}
		});
		client.session_delegations(&id, {
			let state = state.clone();
			let app = app.clone();
			move |answer| match answer {
				Ok(delegations) => state.delegations.set(Some(delegations)),
				Err(error) => app.fail(&error),
			}
		});
		client.session_usage(&id, move |answer| match answer {
			Ok(usage) => state.usage.set(usage),
			Err(error) => app.fail(&error),
		});
	}

	/// Adds one event of a session's log to the entries.
	pub fn push(&self, seq: i64, event: &str, data: &str) {
		let Ok(frame) = RunEvent::parse(event, data) else { return };
		let (kind, detail) = match frame {
			RunEvent::Domain { kind, event } => (kind, compact(&event)),
			RunEvent::Other { event, data } => (event, compact(&data)),
			other => (format!("{other:?}"), String::new()),
		};
		let mut entries = self.entries.get();
		entries.push(Entry { id: seq as u64, kind, detail });
		self.entries.set(entries);
	}
}

/// A search across the transcripts, the sessions on disk, and what the chosen one holds.
pub fn screen(app: App) -> impl IntoElement {
	view()
		.flex_1()
		.flex_col()
		.gap_3()
		.p_3()
		.child(search_panel(app.clone()))
		.child(list_panel(app.clone()))
		.child(detail_panel(app))
}

/// What to look for, and what was found.
fn search_panel(app: App) -> impl IntoElement {
	let shown = app.sessions.clone();
	let typed = app.sessions.clone();
	let pressed = app.clone();
	let refreshed = app.clone();
	let found = app.sessions.clone();
	panel()
		.child(title("Sessions"))
		.child(
			view()
				.flex_row()
				.items_center()
				.gap_2()
				.child(
					input()
						.value(move || shown.query.get())
						.placeholder("Search the transcripts")
						.on_change(move |text: &str| typed.query.set(text.to_owned()))
						.flex_1()
						.px_2()
						.py_2()
						.rounded_md()
						.border(px(1.0))
						.border_color(move || theme().input)
						.bg(move || theme().background),
				)
				.child(action("Search", Tone::Primary, move || pressed.sessions.search(&pressed)))
				.child(action("Refresh", Tone::Plain, move || refreshed.sessions.load(&refreshed))),
		)
		.child(each(
			move || found.matches.get(),
			|entry| format!("{}:{}", entry.session_id, entry.entry_id),
			move |entry, _| match_row(app.clone(), entry),
		))
}

/// The sessions on disk; a press shows one of them.
fn list_panel(app: App) -> impl IntoElement {
	let sessions = app.sessions.clone();
	panel()
		.h(px(240.0))
		.child(title("On disk"))
		.child(scroll().flex_1().child(each(
			move || sessions.list.get(),
			|session| session.id.clone(),
			move |session, _| session_row(app.clone(), session),
		)))
}

/// What the chosen session holds: what it spent, its todo list, its delegations and its events.
fn detail_panel(app: App) -> impl IntoElement {
	let chosen = app.sessions.clone();
	let spent = app.sessions.clone();
	let delegated = app.sessions.clone();
	let todos = app.sessions.clone();
	let entries = app.sessions.clone();
	panel()
		.flex_1()
		.child(title(move || match chosen.selected.get() {
			id if id.is_empty() => "No session chosen".to_owned(),
			id => format!("Session {id}"),
		}))
		.child(note(move || match spent.usage.get() {
			Some(usage) => format!(
				"{} tokens in, {} out, {} read from cache · ${:.4}",
				usage.input_tokens, usage.output_tokens, usage.cache_read_tokens, usage.cost
			),
			None => "no usage recorded".to_owned(),
		}))
		.child(note(move || match delegated.delegations.get() {
			Some(delegations) => format!(
				"{} delegations, {} still at work",
				delegations.records.len(),
				delegations.pending.len()
			),
			None => "no delegations".to_owned(),
		}))
		.child(each(move || todos.todos.get(), |todo| todo.content.clone(), |todo, _| todo_row(todo)))
		.child(scroll().flex_1().child(each(
			move || entries.entries.get(),
			|entry| entry.id,
			|entry, _| entry_row(entry),
		)))
}

/// One entry a search found; a press shows the session it is in.
fn match_row(app: App, entry: ReadSignal<SessionMatch>) -> AnyElement {
	dynamic(move || {
		let entry = entry.get();
		let pressed = app.clone();
		let id = entry.session_id.clone();
		view()
			.flex_col()
			.gap_1()
			.px_2()
			.py_1()
			.rounded_md()
			.bg(move || theme().muted)
			.on_press(move || pressed.sessions.open(&pressed, id.clone()))
			.child(text(format!("{} · {}", entry.role, entry.entry_id)).text_xs().font_weight(FontWeight::MEDIUM))
			.child(text(entry.snippet).text_sm().truncate())
			.into_element()
	})
}

/// One session on disk; a press shows it.
fn session_row(app: App, session: ReadSignal<SessionSummary>) -> AnyElement {
	dynamic(move || {
		let session = session.get();
		let pressed = app.clone();
		let id = session.id.clone();
		let name = session.title.clone().unwrap_or_else(|| session.file.clone());
		let counts = format!("{} entries · {} messages", session.entries, session.messages);
		view()
			.flex_col()
			.gap_1()
			.px_2()
			.py_1()
			.rounded_md()
			.bg(move || theme().muted)
			.on_press(move || pressed.sessions.open(&pressed, id.clone()))
			.child(text(name).text_sm().font_weight(FontWeight::MEDIUM).truncate())
			.child(note(counts))
			.into_element()
	})
}

/// One item of a session's todo list.
fn todo_row(todo: ReadSignal<TodoItem>) -> AnyElement {
	dynamic(move || {
		let todo = todo.get();
		view()
			.flex_row()
			.items_center()
			.gap_2()
			.child(text(todo.status).text_xs().font_weight(FontWeight::MEDIUM))
			.child(text(todo.content).text_sm().truncate().flex_1())
			.into_element()
	})
}

/// One event of a session's log.
fn entry_row(entry: ReadSignal<Entry>) -> AnyElement {
	dynamic(move || {
		let entry = entry.get();
		view()
			.flex_col()
			.gap_1()
			.py_1()
			.child(text(entry.kind).text_xs().font_weight(FontWeight::MEDIUM).text_color(move || theme().muted_foreground))
			.child(code(entry.detail))
			.into_element()
	})
}
