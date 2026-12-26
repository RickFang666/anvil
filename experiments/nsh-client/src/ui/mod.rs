//! The app's screens: the state they share, the widgets they are drawn with, and the shell that
//! holds them.

pub mod checkpoints;
pub mod files;
pub mod gateway;
pub mod jobs;
pub mod run;
pub mod sessions;

use nsh_base::{button, input, theme};
use nsh_core::prelude::*;
use serde_json::Value;

use crate::api::Client;
use crate::api::model::ServerState;

/// The screens of the app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tab {
	Run,
	Sessions,
	Checkpoints,
	Files,
	Jobs,
	Gateway,
}

impl Tab {
	/// Every screen, in the order the tab bar shows them.
	pub const ALL: [Tab; 6] = [Tab::Run, Tab::Sessions, Tab::Checkpoints, Tab::Files, Tab::Jobs, Tab::Gateway];

	pub fn label(self) -> &'static str {
		match self {
			Tab::Run => "Run",
			Tab::Sessions => "Sessions",
			Tab::Checkpoints => "Checkpoints",
			Tab::Files => "Files",
			Tab::Jobs => "Jobs",
			Tab::Gateway => "Gateway",
		}
	}
}

/// How a button is drawn.
#[derive(Clone, Copy)]
pub enum Tone {
	Primary,
	Plain,
	Danger,
}

/// Everything the screens share: the connection, what the server is, and what each of them shows.
#[derive(Clone)]
pub struct App {
	pub client: Stored<Option<Client>>,
	pub connected: Signal<bool>,
	pub base: Signal<String>,
	pub token: Signal<String>,
	pub notice: Signal<String>,
	pub state: Signal<Option<ServerState>>,
	pub tab: Signal<Tab>,
	pub run: run::RunState,
	pub sessions: sessions::SessionsState,
	pub checkpoints: checkpoints::CheckpointsState,
	pub files: files::FilesState,
	pub jobs: jobs::JobsState,
	pub gateway: gateway::GatewayState,
}

impl App {
	pub fn new() -> App {
		App {
			client: stored(None),
			connected: signal(false),
			base: signal("http://127.0.0.1:8788".to_owned()),
			token: signal(String::new()),
			notice: signal(String::new()),
			state: signal(None),
			tab: signal(Tab::Run),
			run: run::RunState::new(),
			sessions: sessions::SessionsState::new(),
			checkpoints: checkpoints::CheckpointsState::new(),
			files: files::FilesState::new(),
			jobs: jobs::JobsState::new(),
			gateway: gateway::GatewayState::new(),
		}
	}

	/// The connection, when there is one.
	pub fn client(&self) -> Option<Client> {
		self.client.get()
	}

	/// Says what went wrong.
	pub fn fail(&self, what: &str) {
		self.notice.set(what.to_owned());
	}

	/// Opens a connection to the server at the address typed and fills the screens from it.
	pub fn connect(&self) {
		let token = match self.token.get().trim() {
			"" => None,
			token => Some(token.to_owned()),
		};
		match Client::connect(&self.base.get(), token) {
			Ok(client) => {
				self.client.replace(Some(client));
				self.connected.set(true);
				self.notice.set(String::new());
				self.refresh_state();
				self.run.load(self);
				self.jobs.load(self);
				self.files.browse(self, ".".to_owned());
			}
			Err(error) => self.fail(&error),
		}
	}

	/// Lets go of the connection.
	pub fn disconnect(&self) {
		self.client.replace(None);
		self.connected.set(false);
		self.state.set(None);
	}

	/// Reads what the server is: its workspace, its model and mode, and its sessions.
	pub fn refresh_state(&self) {
		let Some(client) = self.client() else { return };
		let app = self.clone();
		client.state(move |answer| match answer {
			Ok(state) => {
				if let Some(first) = state.sessions.first() {
					if app.checkpoints.session.get().is_empty() {
						app.checkpoints.session.set(first.id.clone());
					}
				}
				if app.run.mode.get().is_empty() {
					app.run.mode.set(state.permission_mode.clone());
				}
				app.sessions.list.set(state.sessions.clone());
				app.state.set(Some(state));
				app.notice.set(String::new());
			}
			Err(error) => app.fail(&error),
		});
	}
}

/// The whole app: the screen that connects, or the shell of the screens.
pub fn root(app: App) -> impl IntoElement {
	let asked = app.clone();
	let shown = app.clone();
	let alone = app.clone();
	view()
		.flex_1()
		.bg(move || theme().background)
		.text_color(move || theme().foreground)
		.child(
			view().flex_1().flex_col().p_safe_area().child(
				when(move || asked.connected.get(), move || shell(shown.clone()))
					.otherwise(move || connect_screen(alone.clone())),
			),
		)
}

/// The screens behind a header and a tab bar.
fn shell(app: App) -> impl IntoElement {
	let screen = app.clone();
	view()
		.flex_1()
		.flex_col()
		.child(header(app.clone()))
		.child(tab_bar(app.clone()))
		.child(banner(app.clone()))
		.child(
			view().flex_1().overflow_hidden().child(dynamic(move || match screen.tab.get() {
				Tab::Run => run::screen(screen.clone()).into_element(),
				Tab::Sessions => sessions::screen(screen.clone()).into_element(),
				Tab::Checkpoints => checkpoints::screen(screen.clone()).into_element(),
				Tab::Files => files::screen(screen.clone()).into_element(),
				Tab::Jobs => jobs::screen(screen.clone()).into_element(),
				Tab::Gateway => gateway::screen(screen.clone()).into_element(),
			})),
		)
}

/// What the server is, and the two things a connection can do.
fn header(app: App) -> impl IntoElement {
	let shown = app.clone();
	let refresh = app.clone();
	let disconnect = app.clone();
	view()
		.flex_row()
		.items_center()
		.gap_2()
		.px_3()
		.py_2()
		.border_b(px(1.0))
		.border_color(move || theme().border)
		.child(text("Anvil").text_base().font_weight(FontWeight::SEMIBOLD))
		.child(view().flex_1())
		.child(note(move || match shown.state.get() {
			Some(state) => format!("{} · {}", state.model, state.permission_mode),
			None => "no server".to_owned(),
		}))
		.child(action("Refresh", Tone::Plain, move || refresh.refresh_state()))
		.child(action("Disconnect", Tone::Plain, move || disconnect.disconnect()))
}

/// One button per screen; the one showing is the primary one.
fn tab_bar(app: App) -> impl IntoElement {
	view()
		.flex_row()
		.gap_1()
		.px_3()
		.py_2()
		.border_b(px(1.0))
		.border_color(move || theme().border)
		.child(Tab::ALL.into_iter().map(move |tab| {
			let picked = app.clone();
			let background = app.clone();
			let foreground = app.clone();
			button()
				.px_3()
				.py_2()
				.rounded_md()
				.bg(move || {
					if background.tab.get() == tab {
						theme().primary
					} else {
						theme().secondary
					}
				})
				.text_color(move || {
					if foreground.tab.get() == tab {
						theme().primary_foreground
					} else {
						theme().secondary_foreground
					}
				})
				.on_press(move || picked.tab.set(tab))
				.child(text(tab.label()).text_sm())
		}))
}

/// The address of the server and the token it wants, and the button that connects.
fn connect_screen(app: App) -> impl IntoElement {
	let address = app.clone();
	let address_typed = app.clone();
	let token = app.clone();
	let token_typed = app.clone();
	let press = app.clone();
	let said = app.clone();
	view()
		.flex_1()
		.items_center()
		.justify_center()
		.p_4()
		.child(
			view()
				.flex_col()
				.gap_3()
				.w_full()
				.max_w(px(460.0))
				.p_4()
				.rounded_lg()
				.border(px(1.0))
				.border_color(move || theme().border)
				.bg(move || theme().card)
				.child(title("Connect to Anvil"))
				.child(note("Start the server with `anvil ui` and give its address here."))
				.child(field(
					"Server",
					move || address.base.get(),
					"http://127.0.0.1:8788",
					move |typed: &str| address_typed.base.set(typed.to_owned()),
				))
				.child(field(
					"Token",
					move || token.token.get(),
					"optional",
					move |typed: &str| token_typed.token.set(typed.to_owned()),
				))
				.child(action("Connect", Tone::Primary, move || press.connect()))
				.child(banner(said)),
		)
}

/// A line of secondary text.
pub fn note(content: impl IntoReactive<SharedString>) -> impl IntoElement {
	text(content).text_sm().text_color(move || theme().muted_foreground)
}

/// The heading of a panel.
pub fn title(content: impl IntoReactive<SharedString>) -> impl IntoElement {
	text(content).text_base().font_weight(FontWeight::SEMIBOLD)
}

/// Text as code.
pub fn code(content: impl IntoReactive<SharedString>) -> impl IntoElement {
	text(content).text_xs().font_family(SharedString::from("monospace")).select_text()
}

/// A surface that holds a group of things.
pub fn panel() -> View {
	view()
		.flex_col()
		.gap_2()
		.p_3()
		.rounded_lg()
		.border(px(1.0))
		.border_color(move || theme().border)
		.bg(move || theme().card)
}

/// A press target that says what it does.
pub fn action(label: impl IntoReactive<SharedString>, tone: Tone, press: impl Fn() + 'static) -> impl IntoElement {
	button()
		.px_3()
		.py_2()
		.rounded_md()
		.bg(move || match tone {
			Tone::Primary => theme().primary,
			Tone::Plain => theme().secondary,
			Tone::Danger => theme().destructive,
		})
		.text_color(move || match tone {
			Tone::Primary | Tone::Danger => theme().primary_foreground,
			Tone::Plain => theme().secondary_foreground,
		})
		.active(|s| s.opacity(0.7))
		.on_press(press)
		.child(text(label).text_sm())
}

/// A text field with its label.
pub fn field(
	label: &'static str,
	value: impl IntoReactive<String>,
	placeholder: &'static str,
	change: impl Fn(&str) + 'static,
) -> impl IntoElement {
	view()
		.flex_col()
		.gap_1()
		.child(note(label))
		.child(
			input()
				.value(value)
				.placeholder(placeholder)
				.on_change(change)
				.px_2()
				.py_2()
				.rounded_md()
				.border(px(1.0))
				.border_color(move || theme().input)
				.bg(move || theme().background),
		)
}

/// What went wrong, while there is something to say.
pub fn banner(app: App) -> impl IntoElement {
	let asked = app.clone();
	let said = app.clone();
	when(move || !asked.notice.get().is_empty(), move || {
		let said = said.clone();
		view()
			.px_3()
			.py_2()
			.bg(move || theme().destructive)
			.child(text(move || said.notice.get()).text_sm().text_color(move || theme().primary_foreground))
	})
}

/// What a frame's JSON says, in one line.
pub fn compact(value: &Value) -> String {
	match value {
		Value::String(text) => text.clone(),
		other => serde_json::to_string(other).unwrap_or_default(),
	}
}

/// What a JSON answer says, over several lines.
pub fn pretty(value: &Value) -> String {
	serde_json::to_string_pretty(value).unwrap_or_default()
}
