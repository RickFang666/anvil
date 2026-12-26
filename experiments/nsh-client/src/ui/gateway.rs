//! The gateway screen: what the gateway is, the models it serves, what it spent and the keys it
//! pools.

use nsh_core::prelude::*;
use serde_json::Value;

use super::{action, code, panel, pretty, title, App, Tone};

/// What the gateway screen shows and what it asks of the server.
#[derive(Clone)]
pub struct GatewayState {
	pub health: Signal<Option<Value>>,
	pub models: Signal<Option<Value>>,
	pub usage: Signal<Option<Value>>,
	pub pool: Signal<Option<Value>>,
}

impl GatewayState {
	pub fn new() -> GatewayState {
		GatewayState {
			health: signal(None),
			models: signal(None),
			usage: signal(None),
			pool: signal(None),
		}
	}

	/// What the gateway is, what it serves, what it spent and which keys it pools.
	pub fn load(&self, app: &App) {
		let Some(client) = app.client() else { return };
		let state = self.clone();
		let app = app.clone();
		client.gateway_health({
			let state = state.clone();
			let app = app.clone();
			move |answer| match answer {
				Ok(value) => state.health.set(Some(value)),
				Err(error) => app.fail(&error),
			}
		});
		client.gateway_models({
			let state = state.clone();
			let app = app.clone();
			move |answer| match answer {
				Ok(value) => state.models.set(Some(value)),
				Err(error) => app.fail(&error),
			}
		});
		client.gateway_usage({
			let state = state.clone();
			let app = app.clone();
			move |answer| match answer {
				Ok(value) => state.usage.set(Some(value)),
				Err(error) => app.fail(&error),
			}
		});
		client.gateway_pool(move |answer| match answer {
			Ok(value) => state.pool.set(Some(value)),
			Err(error) => app.fail(&error),
		});
	}

	/// Refreshes the key of every pooled account and reads the pool again.
	pub fn refresh(&self, app: &App) {
		let Some(client) = app.client() else { return };
		let state = self.clone();
		let app = app.clone();
		client.refresh_pool(None, move |answer| match answer {
			Ok(value) => {
				state.pool.set(Some(value));
				state.load(&app);
			}
			Err(error) => app.fail(&error),
		});
	}
}

/// The four answers the gateway gives, each in a panel of its own.
pub fn screen(app: App) -> impl IntoElement {
	let health = app.gateway.clone();
	let models = app.gateway.clone();
	let usage = app.gateway.clone();
	let pool = app.gateway.clone();
	let reload = app.clone();
	let refresh = app.clone();
	view()
		.flex_1()
		.flex_col()
		.gap_3()
		.p_3()
		.child(
			view()
				.flex_row()
				.items_center()
				.gap_2()
				.child(title("Gateway"))
				.child(view().flex_1())
				.child(action("Refresh", Tone::Plain, move || reload.gateway.load(&reload)))
				.child(action("Refresh keys", Tone::Primary, move || refresh.gateway.refresh(&refresh))),
		)
		.child(
			scroll().flex_1().child(
				view()
					.flex_col()
					.gap_3()
					.child(answer("Health", move || health.health.get()))
					.child(answer("Models", move || models.models.get()))
					.child(answer("Usage", move || usage.usage.get()))
					.child(answer("Pool", move || pool.pool.get())),
			),
		)
}

/// One answer of the gateway, as it came.
fn answer(name: &'static str, value: impl Fn() -> Option<Value> + 'static) -> impl IntoElement {
	panel()
		.child(title(name))
		.child(scroll().h(px(220.0)).child(code(move || match value() {
			Some(value) => pretty(&value),
			None => "not read yet".to_owned(),
		})))
}
