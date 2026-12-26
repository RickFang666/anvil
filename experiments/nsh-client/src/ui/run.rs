//! The run screen: a prompt, the frames of the run it starts, and the runs the server keeps.

use nsh_base::{input, theme};
use nsh_core::prelude::*;

use super::{action, code, compact, note, panel, title, App, Tone};
use crate::api::model::{Approval, Ask, RunEvent, RunStatus, RunSummary, StartRun};

/// One line of what a run did.
#[derive(Clone, PartialEq)]
pub struct Row {
	pub id: u64,
	pub kind: RowKind,
}

/// What a line of a run is.
#[derive(Clone, PartialEq)]
pub enum RowKind {
	/// A piece of the answer, as the model writes it.
	Text(String),
	/// A tool the run called, and what it came back with.
	Tool { call: String, name: String, args: String, result: Option<String>, failed: bool },
	/// What the run did to its session.
	Domain { kind: String, detail: String },
	/// A tool call that waits for a decision.
	Approval { approval: Approval, decided: Option<bool> },
	/// A question that waits for an answer.
	Ask { ask: Ask, answered: Option<String> },
	/// What the run came back with.
	Result(String),
	/// Why the run broke off.
	Error(String),
	/// How the run ended.
	End { status: RunStatus, session: Option<String> },
}

/// What the run screen shows and what it asks of the server.
#[derive(Clone)]
pub struct RunState {
	pub prompt: Signal<String>,
	pub mode: Signal<String>,
	pub runs: Signal<Vec<RunSummary>>,
	pub current: Signal<Option<String>>,
	pub rows: Signal<Vec<Row>>,
	pub running: Signal<bool>,
	pub answer: Signal<String>,
	pub stream: Stored<Option<u64>>,
}

impl RunState {
	pub fn new() -> RunState {
		RunState {
			prompt: signal(String::new()),
			mode: signal(String::new()),
			runs: signal(Vec::new()),
			current: signal(None),
			rows: signal(Vec::new()),
			running: signal(false),
			answer: signal(String::new()),
			stream: stored(None),
		}
	}

	/// The runs the server keeps, newest first.
	pub fn load(&self, app: &App) {
		let Some(client) = app.client() else { return };
		let app = app.clone();
		client.runs(move |answer| match answer {
			Ok(runs) => app.run.runs.set(runs),
			Err(error) => app.fail(&error),
		});
	}

	/// Starts a run with the prompt typed and follows it.
	pub fn send(&self, app: &App) {
		let Some(client) = app.client() else { return };
		let prompt = self.prompt.get();
		if prompt.trim().is_empty() {
			return;
		}
		let mode = self.mode.get();
		let input = StartRun {
			prompt,
			permission_mode: if mode.is_empty() { None } else { Some(mode) },
			..StartRun::default()
		};
		self.prompt.set(String::new());
		let app = app.clone();
		client.start_run(&input, move |answer| match answer {
			Ok(started) => {
				app.run.follow(&app, started.run_id);
				app.run.load(&app);
			}
			Err(error) => app.fail(&error),
		});
	}

	/// Follows the frames of a run from its start.
	pub fn follow(&self, app: &App, id: String) {
		let Some(client) = app.client() else { return };
		if let Some(stream) = self.stream.replace(None) {
			client.cancel(stream);
		}
		self.current.set(Some(id.clone()));
		self.rows.set(Vec::new());
		self.running.set(true);
		let frames = self.clone();
		let ended = self.clone();
		let app = app.clone();
		let stream = client.follow_run(
			&id,
			0,
			move |seq, event, data| frames.push(seq, event, data),
			move |error| {
				ended.running.set(false);
				ended.load(&app);
				if let Some(error) = error {
					app.fail(&error);
				}
			},
		);
		self.stream.replace(Some(stream));
	}

	/// Adds one frame of a run to the rows.
	pub fn push(&self, seq: i64, event: &str, data: &str) {
		let Ok(frame) = RunEvent::parse(event, data) else { return };
		let id = seq as u64;
		let mut rows = self.rows.get();
		match frame {
			RunEvent::Text { delta } => {
				let appended = match rows.last_mut() {
					Some(Row { kind: RowKind::Text(text), .. }) => {
						text.push_str(&delta);
						true
					}
					_ => false,
				};
				if !appended {
					rows.push(Row { id, kind: RowKind::Text(delta) });
				}
			}
			RunEvent::ToolStart { tool_call_id, tool_name, args } => rows.push(Row {
				id,
				kind: RowKind::Tool {
					call: tool_call_id,
					name: tool_name,
					args: compact(&args),
					result: None,
					failed: false,
				},
			}),
			RunEvent::ToolEnd { tool_call_id, tool_name, result, is_error, .. } => {
				let text = compact(&result);
				let mut updated = false;
				for row in rows.iter_mut().rev() {
					if let RowKind::Tool { call, result: slot, failed, .. } = &mut row.kind {
						if *call == tool_call_id {
							*slot = Some(text.clone());
							*failed = is_error;
							updated = true;
							break;
						}
					}
				}
				if !updated {
					rows.push(Row {
						id,
						kind: RowKind::Tool {
							call: tool_call_id,
							name: tool_name,
							args: String::new(),
							result: Some(text),
							failed: is_error,
						},
					});
				}
			}
			RunEvent::Domain { kind, event } => rows.push(Row { id, kind: RowKind::Domain { kind, detail: compact(&event) } }),
			RunEvent::Approval(approval) => rows.push(Row { id, kind: RowKind::Approval { approval, decided: None } }),
			RunEvent::Ask(ask) => rows.push(Row { id, kind: RowKind::Ask { ask, answered: None } }),
			RunEvent::Result(value) => rows.push(Row { id, kind: RowKind::Result(compact(&value)) }),
			RunEvent::Error { message } => rows.push(Row { id, kind: RowKind::Error(message) }),
			RunEvent::End { status, session_id, error } => {
				if let Some(error) = error {
					rows.push(Row { id, kind: RowKind::Error(error) });
				}
				rows.push(Row { id: id + 1, kind: RowKind::End { status, session: session_id } });
				self.running.set(false);
			}
			RunEvent::Other { event, data } => {
				rows.push(Row { id, kind: RowKind::Domain { kind: event, detail: compact(&data) } });
			}
		}
		self.rows.set(rows);
	}

	/// Decides a tool call the run waits for.
	pub fn decide(&self, app: &App, run: &str, approval: &str, allow: bool) {
		let Some(client) = app.client() else { return };
		let state = self.clone();
		let app = app.clone();
		let run = run.to_owned();
		let approval = approval.to_owned();
		let decided = approval.clone();
		client.answer_approval(&run, &approval, allow, move |answer| match answer {
			Ok(_) => state.mark_approval(&decided, allow),
			Err(error) => app.fail(&error),
		});
	}

	/// Answers a question the run asked; no answer lets it go on without one.
	pub fn reply(&self, app: &App, run: &str, question: &str, answer: Option<String>) {
		let Some(client) = app.client() else { return };
		let state = self.clone();
		let app = app.clone();
		let run = run.to_owned();
		let question = question.to_owned();
		let asked = question.clone();
		let given = answer.clone();
		client.answer_ask(&run, &question, answer.as_deref(), move |result| match result {
			Ok(_) => state.mark_ask(&asked, given),
			Err(error) => app.fail(&error),
		});
	}

	/// Stops the run being followed.
	pub fn cancel(&self, app: &App) {
		let Some(client) = app.client() else { return };
		let Some(id) = self.current.get() else { return };
		let app = app.clone();
		client.cancel_run(&id, move |answer| {
			if let Err(error) = answer {
				app.fail(&error);
			}
		});
	}

	fn mark_approval(&self, id: &str, allow: bool) {
		let mut rows = self.rows.get();
		for row in rows.iter_mut() {
			if let RowKind::Approval { approval, decided } = &mut row.kind {
				if approval.id == id {
					*decided = Some(allow);
				}
			}
		}
		self.rows.set(rows);
	}

	fn mark_ask(&self, id: &str, answer: Option<String>) {
		let mut rows = self.rows.get();
		let shown = answer.unwrap_or_else(|| "no answer".to_owned());
		for row in rows.iter_mut() {
			if let RowKind::Ask { ask, answered } = &mut row.kind {
				if ask.id == id {
					*answered = Some(shown.clone());
				}
			}
		}
		self.rows.set(rows);
	}
}

/// The prompt, the frames of the run it starts, and the runs the server keeps.
pub fn screen(app: App) -> impl IntoElement {
	view()
		.flex_1()
		.flex_col()
		.gap_3()
		.p_3()
		.child(composer(app.clone()))
		.child(transcript(app.clone()))
		.child(runs(app))
}

/// The prompt, the mode it runs in, and what sends or stops it.
fn composer(app: App) -> impl IntoElement {
	let prompt = app.run.clone();
	let running = app.run.clone();
	let typed = app.clone();
	let mode_label = app.clone();
	let mode_press = app.clone();
	let stop = app.clone();
	let send = app.clone();
	panel()
		.child(
			input()
				.multiline(true)
				.value(move || prompt.prompt.get())
				.placeholder("Ask Anvil to do something")
				.on_change(move |text: &str| typed.run.prompt.set(text.to_owned()))
				.px_2()
				.py_2()
				.rounded_md()
				.border(px(1.0))
				.border_color(move || theme().input)
				.bg(move || theme().background),
		)
		.child(
			view()
				.flex_row()
				.items_center()
				.gap_2()
				.child(action(
					move || match mode_label.run.mode.get() {
						mode if mode.is_empty() => "mode: default".to_owned(),
						mode => format!("mode: {mode}"),
					},
					Tone::Plain,
					move || {
						let app = mode_press.clone();
						let modes = app.state.get().map(|state| state.permission_modes).unwrap_or_default();
						if modes.is_empty() {
							return;
						}
						let now = app.run.mode.get();
						let next = modes.iter().position(|mode| *mode == now).map(|at| (at + 1) % modes.len()).unwrap_or(0);
						app.run.mode.set(modes[next].clone());
					},
				))
				.child(view().flex_1())
				.child(
					when(
						move || running.running.get(),
						move || {
							let app = stop.clone();
							action("Stop", Tone::Danger, move || app.run.cancel(&app))
						},
					)
					.otherwise(move || {
						let app = send.clone();
						action("Send", Tone::Primary, move || app.run.send(&app))
					}),
				),
		)
}

/// What the run being followed did, as it does it.
fn transcript(app: App) -> impl IntoElement {
	let rows = app.run.clone();
	scroll()
		.flex_1()
		.p_3()
		.rounded_lg()
		.border(px(1.0))
		.border_color(move || theme().border)
		.bg(move || theme().card)
		.child(each(
			move || rows.rows.get(),
			|row| row.id,
			move |row, _| row_view(app.clone(), row),
		))
}

/// The runs the server keeps; a press follows one of them again.
fn runs(app: App) -> impl IntoElement {
	let summaries = app.run.clone();
	let refresh = app.clone();
	panel()
		.h(px(190.0))
		.child(
			view()
				.flex_row()
				.items_center()
				.gap_2()
				.child(title("Runs"))
				.child(view().flex_1())
				.child(action("Refresh", Tone::Plain, move || refresh.run.load(&refresh))),
		)
		.child(scroll().flex_1().child(each(
			move || summaries.runs.get(),
			|summary| summary.id.clone(),
			move |summary, _| run_row(app.clone(), summary),
		)))
}

/// One row of the transcript, made again as its frame changes.
fn row_view(app: App, row: ReadSignal<Row>) -> AnyElement {
	dynamic(move || row_element(&app, &row.get()))
}

fn row_element(app: &App, row: &Row) -> AnyElement {
	match &row.kind {
		RowKind::Text(body) => view().child(text(body.clone()).select_text()).into_element(),
		RowKind::Tool { name, args, result, failed, .. } => {
			let (name, args, result, failed) = (name.clone(), args.clone(), result.clone(), *failed);
			view()
				.flex_col()
				.gap_1()
				.px_2()
				.py_1()
				.rounded_md()
				.bg(move || if failed { theme().destructive } else { theme().muted })
				.child(text(format!("{name} {args}")).text_xs().font_weight(FontWeight::MEDIUM))
				.child(match result {
					Some(result) => code(result).into_element(),
					None => note("…").into_element(),
				})
				.into_element()
		}
		RowKind::Domain { kind, detail } => {
			let (kind, detail) = (kind.clone(), detail.clone());
			view()
				.flex_col()
				.gap_1()
				.child(text(kind).text_xs().font_weight(FontWeight::MEDIUM).text_color(move || theme().muted_foreground))
				.child(code(detail))
				.into_element()
		}
		RowKind::Approval { approval, decided } => {
			let run = app.run.current.get().unwrap_or_default();
			let id = approval.id.clone();
			let (tool, effect, params) = (approval.tool.clone(), approval.effect.clone(), compact(&approval.params));
			let decided = *decided;
			let allow = {
				let app = app.clone();
				let run = run.clone();
				let id = id.clone();
				action("Allow", Tone::Primary, move || app.run.decide(&app, &run, &id, true))
			};
			let deny = {
				let app = app.clone();
				let run = run.clone();
				let id = id.clone();
				action("Deny", Tone::Danger, move || app.run.decide(&app, &run, &id, false))
			};
			view()
				.flex_col()
				.gap_2()
				.p_2()
				.rounded_md()
				.border(px(1.0))
				.border_color(move || theme().border)
				.child(text(format!("{tool} wants to run ({effect})")).text_sm().font_weight(FontWeight::MEDIUM))
				.child(code(params))
				.child(match decided {
					Some(true) => note("allowed").into_element(),
					Some(false) => note("denied").into_element(),
					None => view().flex_row().gap_2().child(allow).child(deny).into_element(),
				})
				.into_element()
		}
		RowKind::Ask { ask, answered } => {
			let run = app.run.current.get().unwrap_or_default();
			let id = ask.id.clone();
			let question = ask.question.clone();
			let choices: Vec<AnyElement> = ask
				.choices
				.clone()
				.unwrap_or_default()
				.into_iter()
				.map(|choice| {
					let app = app.clone();
					let run = run.clone();
					let id = id.clone();
					let picked = choice.clone();
					action(choice, Tone::Plain, move || app.run.reply(&app, &run, &id, Some(picked.clone()))).into_element()
				})
				.collect();
			let typed = {
				let app = app.clone();
				let run = run.clone();
				let id = id.clone();
				let shown = app.clone();
				let sent = app.clone();
				view()
					.flex_row()
					.items_center()
					.gap_2()
					.child(
						input()
							.value(move || shown.run.answer.get())
							.placeholder("Your answer")
							.on_change(move |text: &str| app.run.answer.set(text.to_owned()))
							.flex_1()
							.px_2()
							.py_2()
							.rounded_md()
							.border(px(1.0))
							.border_color(move || theme().input)
							.bg(move || theme().background),
					)
					.child(action("Reply", Tone::Primary, move || {
						let answer = sent.run.answer.get();
						sent.run.reply(&sent, &run, &id, Some(answer));
					}))
			};
			let skip = {
				let app = app.clone();
				let run = run.clone();
				let id = id.clone();
				action("Skip", Tone::Plain, move || app.run.reply(&app, &run, &id, None))
			};
			view()
				.flex_col()
				.gap_2()
				.p_2()
				.rounded_md()
				.border(px(1.0))
				.border_color(move || theme().border)
				.child(text(question).text_sm().font_weight(FontWeight::MEDIUM))
				.child(match answered {
					Some(answer) => note(answer.clone()).into_element(),
					None => view()
						.flex_col()
						.gap_2()
						.child(choices)
						.child(typed)
						.child(skip)
						.into_element(),
				})
				.into_element()
		}
		RowKind::Result(body) => view().child(text(body.clone()).select_text()).into_element(),
		RowKind::Error(message) => view()
			.px_2()
			.py_1()
			.rounded_md()
			.bg(move || theme().destructive)
			.child(text(message.clone()).text_sm().text_color(move || theme().primary_foreground))
			.into_element(),
		RowKind::End { status, session } => {
			let status = *status;
			let session = session.clone();
			view()
				.flex_row()
				.items_center()
				.gap_2()
				.child(text(status.label()).text_xs().font_weight(FontWeight::SEMIBOLD))
				.child(match session {
					Some(session) => note(format!("session {session}")).into_element(),
					None => note("no session").into_element(),
				})
				.into_element()
		}
	}
}

/// One run of the list: how it stands and what it was asked.
fn run_row(app: App, summary: ReadSignal<RunSummary>) -> AnyElement {
	dynamic(move || {
		let summary = summary.get();
		let pressed = app.clone();
		let id = summary.id.clone();
		let status = summary.status;
		view()
			.flex_row()
			.items_center()
			.gap_2()
			.px_2()
			.py_1()
			.rounded_md()
			.bg(move || theme().muted)
			.on_press(move || pressed.run.follow(&pressed, id.clone()))
			.child(text(status.label()).text_xs().font_weight(FontWeight::MEDIUM))
			.child(text(summary.prompt).text_sm().truncate().flex_1())
			.into_element()
	})
}
