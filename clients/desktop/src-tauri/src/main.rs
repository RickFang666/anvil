//! The desktop shell: one window that asks which `anvil ui` to talk to, remembers the answer, and
//! then shows the client that server serves. It runs no agent of its own — the kernel, the gateway
//! and the workspace stay in the process the CLI started.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// What the shell remembers between starts: where the server answers, and the token it was started
/// with. It is written beside the application's own configuration, readable by the user who runs it.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
	server: String,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	token: Option<String>,
}

fn connection_file(app: &AppHandle) -> Result<PathBuf, String> {
	let dir = app.path().app_config_dir().map_err(|error| error.to_string())?;
	Ok(dir.join("connection.json"))
}

/// The connection the shell used last, when it has one.
#[tauri::command]
fn read_connection(app: AppHandle) -> Result<Option<Connection>, String> {
	let file = connection_file(&app)?;
	if !file.exists() {
		return Ok(None);
	}
	let text = fs::read_to_string(&file).map_err(|error| error.to_string())?;
	serde_json::from_str(&text).map(Some).map_err(|error| error.to_string())
}

/// Keeps the connection for the next start.
#[tauri::command]
fn save_connection(app: AppHandle, server: String, token: Option<String>) -> Result<(), String> {
	let file = connection_file(&app)?;
	if let Some(dir) = file.parent() {
		fs::create_dir_all(dir).map_err(|error| error.to_string())?;
	}
	let connection = Connection {
		server: server.trim().trim_end_matches('/').to_owned(),
		token: token.map(|value| value.trim().to_owned()).filter(|value| !value.is_empty()),
	};
	let text = serde_json::to_string_pretty(&connection).map_err(|error| error.to_string())?;
	fs::write(&file, text).map_err(|error| error.to_string())
}

fn main() {
	tauri::Builder::default()
		.invoke_handler(tauri::generate_handler![read_connection, save_connection])
		.run(tauri::generate_context!())
		.expect("the Anvil desktop shell could not start");
}
