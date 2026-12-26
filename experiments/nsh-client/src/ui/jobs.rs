//! The jobs screen: the jobs of the workspace, the tail of what one of them wrote, and what the
//! project's schedule holds.

use nsh_base::theme;
use nsh_core::prelude::*;

use super::{action, code, note, panel, title, App, Tone};
use crate::api::model::{JobLog, JobView, Schedule, ScheduleEntry};

/// What the jobs screen shows and what it asks of the server.
#[derive(Clone)]
pub struct JobsState {
	pub list: Signal<Vec<JobView>>,
	pub selected: Signal<String>,
	pub log: Signal<Option<JobLog>>,
	pub schedule: Signal<Option<Schedule>>,
}

impl JobsState {
	pub fn new() -> JobsState {
		JobsState {
			list: signal(Vec::new()),
			selected: signal(String::new()),
			log: signal(None),
			schedule: signal(None),
		}
	}

	/// The jobs of the workspace, newest first, and what its schedule holds.
	pub fn load(&self, app: &App) {
		let Some(client) = app.client() else { return };
		let state = self.clone();
		let app = app.clone();
		client.jobs({
			let state = state.clone();
			let app = app.clone();
			move |answer| match answer {
				Ok(jobs) => state.list.set(jobs),
				Err(error) => app.fail(&error),
			}
		});
		client.schedule(move |answer| match answer {
			Ok(schedule) => state.schedule.set(Some(schedule)),
			Err(error) => app.fail(&error),
		});
	}

	/// Shows the tail of what one job wrote.
	pub fn open(&self, app: &App, id: String) {
		let Some(client) = app.client() else { return };
		self.selected.set(id.clone());
		self.log.set(None);
		let state = self.clone();
		let app = app.clone();
		client.job_log(&id, move |answer| match answer {
			Ok(log) => state.log.set(Some(log)),
			Err(error) => app.fail(&error),
		});
	}

	/// Stops a job that is still running.
	pub fn cancel(&self, app: &App, id: String) {
		let Some(client) = app.client() else { return };
		let stopped = id.clone();
		let state = self.clone();
		let app = app.clone();
		client.cancel_job(&id, move |answer| match answer {
			Ok(_) => {
				state.load(&app);
				state.open(&app, stopped);
			}
			Err(error) => app.fail(&error),
		});
	}
}

/// The jobs of the workspace, the tail of the one that is chosen, and the schedule.
pub fn screen(app: App) -> impl IntoElement {
	let list = app.jobs.clone();
	let refresh = app.clone();
	let chosen = app.jobs.clone();
	let log = app.jobs.clone();
	let schedule = app.jobs.clone();
	view()
		.flex_1()
		.flex_col()
		.gap_3()
		.p_3()
		.child(
			panel()
				.h(px(220.0))
				.child(
					view()
						.flex_row()
						.items_center()
						.gap_2()
						.child(title("Jobs"))
						.child(view().flex_1())
						.child(action("Refresh", Tone::Plain, move || refresh.jobs.load(&refresh))),
				)
				.child(scroll().flex_1().child(each(
					move || list.list.get(),
					|job| job.record.id.clone(),
					move |job, _| job_row(app.clone(), job),
				))),
		)
		.child(
			panel()
				.flex_1()
				.child(title(move || match chosen.selected.get() {
					id if id.is_empty() => "No job chosen".to_owned(),
					id => format!("Log of {id}"),
				}))
				.child(scroll().flex_1().child(code(move || match log.log.get() {
					Some(log) => log.log,
					None => String::new(),
				}))),
		)
		.child(
			panel().child(title("Schedule")).child(each(
				move || schedule.schedule.get().map(|schedule| schedule.entries).unwrap_or_default(),
				|entry| entry.id.clone(),
				|entry, _| schedule_row(entry),
			)),
		)
}

/// One job; a press shows what it wrote, and a job still running can be stopped.
fn job_row(app: App, job: ReadSignal<JobView>) -> AnyElement {
	dynamic(move || {
		let job = job.get();
		let pressed = app.clone();
		let id = job.record.id.clone();
		let stop_id = id.clone();
		let stopped = app.clone();
		let name = format!("{} · {}", job.record.status, id);
		let state = if job.alive { "running" } else { "ended" };
		let alive = job.alive;
		view()
			.flex_row()
			.items_center()
			.gap_2()
			.px_2()
			.py_1()
			.rounded_md()
			.bg(move || theme().muted)
			.on_press(move || pressed.jobs.open(&pressed, id.clone()))
			.child(text(name).text_xs().font_weight(FontWeight::MEDIUM))
			.child(text(job.record.prompt).text_sm().truncate().flex_1())
			.child(note(state))
			.child(when(move || alive, move || {
				let stopped = stopped.clone();
				let stop_id = stop_id.clone();
				action("Stop", Tone::Danger, move || stopped.jobs.cancel(&stopped, stop_id.clone()))
			}))
			.into_element()
	})
}

/// One entry of the schedule: what it is, whether it runs and when it runs next.
fn schedule_row(entry: ReadSignal<ScheduleEntry>) -> AnyElement {
	dynamic(move || {
		let entry = entry.get();
		let name = format!("{} · {}", entry.id, entry.next_run_at);
		let state = if entry.enabled { "enabled" } else { "off" };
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
			.into_element()
	})
}
