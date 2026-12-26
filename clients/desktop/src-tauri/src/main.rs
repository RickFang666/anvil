//! The desktop client: one native window around the Anvil client. On start it uses the server it
//! remembers, or the local one at http://127.0.0.1:8788; when nothing answers there and an `anvil`
//! command is installed (beside this program, in its resources, or on PATH) it starts `anvil ui`
//! itself, so opening the app is all a person has to do.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, RunEvent};

const DEFAULT_SERVER: &str = "http://127.0.0.1:8788";
const DEFAULT_PORT: u16 = 8788;

/// What the shell remembers between starts: where the server answers, and the token it was started
/// with. It is written beside the application's own configuration, readable by the user who runs it.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
	server: String,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	token: Option<String>,
}

/// The `anvil ui` process this window started, when it started one, so closing the window stops it.
#[derive(Clone)]
struct ServerProcess(Arc<Mutex<Option<Child>>>);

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

/// Whether something listens on the loopback port the local server uses.
fn listening(port: u16) -> bool {
	let addr = SocketAddr::from(([127, 0, 0, 1], port));
	TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

/// The local server's URL when it answers, so the connect screen can go straight in.
#[tauri::command]
fn local_server() -> Option<String> {
	if listening(DEFAULT_PORT) {
		Some(DEFAULT_SERVER.to_owned())
	} else {
		None
	}
}

/// Whether a server address answers at all: a saved server that is gone should not be opened blindly.
#[tauri::command]
fn server_answers(url: String) -> bool {
	let trimmed = url.trim();
	let rest = trimmed
		.strip_prefix("http://")
		.or_else(|| trimmed.strip_prefix("https://"))
		.unwrap_or(trimmed);
	let authority = rest.split('/').next().unwrap_or("");
	if authority.is_empty() {
		return false;
	}
	let secure = trimmed.starts_with("https://");
	let address = if authority.contains(':') {
		authority.to_owned()
	} else {
		format!("{}:{}", authority, if secure { 443 } else { 80 })
	};
	let Ok(mut addrs) = address.to_socket_addrs() else {
		return false;
	};
	addrs.any(|addr| TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_ok())
}

fn is_executable(path: &Path) -> bool {
	path.is_file()
}

/// The `anvil` command to start a local server with: `ANVIL_CLI`, a copy shipped beside the app or in
/// its resources, or one on PATH.
fn find_anvil() -> Option<PathBuf> {
	if let Some(explicit) = std::env::var_os("ANVIL_CLI") {
		let path = PathBuf::from(explicit);
		if is_executable(&path) {
			return Some(path);
		}
	}
	let exe = std::env::current_exe().ok()?;
	let dir = exe.parent()?;
	let names: &[&str] = if cfg!(windows) {
		&["anvil.exe", "anvil.cmd", "anvil.bat"]
	} else {
		&["anvil"]
	};
	for base in [dir.to_path_buf(), dir.join("resources"), dir.join("resources").join("cli")] {
		for name in names {
			let candidate = base.join(name);
			if is_executable(&candidate) {
				return Some(candidate);
			}
		}
	}
	let path_var = std::env::var_os("PATH")?;
	for entry in std::env::split_paths(&path_var) {
		for name in names {
			let candidate = entry.join(name);
			if is_executable(&candidate) {
				return Some(candidate);
			}
		}
	}
	None
}

/// Starts `anvil ui` for the user's home directory when no local server answers, and waits until the
/// port answers or the wait runs out.
fn ensure_local_server(app: &AppHandle, state: &ServerProcess) -> bool {
	if listening(DEFAULT_PORT) {
		return true;
	}
	let Some(program) = find_anvil() else {
		return false;
	};
	let workspace = app.path().home_dir().unwrap_or_else(|_| PathBuf::from("."));
	let workspace = workspace.to_string_lossy().into_owned();
	let port = DEFAULT_PORT.to_string();
	let args = ["ui", "--cwd", workspace.as_str(), "--port", port.as_str()];
	let is_script = cfg!(windows)
		&& matches!(
			program.extension().and_then(|ext| ext.to_str()).map(|ext| ext.to_ascii_lowercase()).as_deref(),
			Some("cmd" | "bat")
		);
	let mut command = if is_script {
		let mut command = Command::new("cmd");
		command.arg("/C").arg(&program).args(args);
		command
	} else {
		let mut command = Command::new(&program);
		command.args(args);
		command
	};
	command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
	#[cfg(windows)]
	{
		use std::os::windows::process::CommandExt;
		command.creation_flags(0x0800_0000);
	}
	let Ok(child) = command.spawn() else {
		return false;
	};
	if let Ok(mut slot) = state.0.lock() {
		*slot = Some(child);
	}
	let deadline = Instant::now() + Duration::from_secs(25);
	while Instant::now() < deadline {
		if listening(DEFAULT_PORT) {
			return true;
		}
		std::thread::sleep(Duration::from_millis(250));
	}
	false
}

fn main() {
	tauri::Builder::default()
		.manage(ServerProcess(Arc::new(Mutex::new(None))))
		.invoke_handler(tauri::generate_handler![read_connection, save_connection, local_server, server_answers])
		.setup(|app| {
			let handle = app.handle().clone();
			let state = app.state::<ServerProcess>().inner().clone();
			// Do not hold the window up on the server: start it in the background.
			std::thread::spawn(move || {
				ensure_local_server(&handle, &state);
			});
			Ok(())
		})
		.build(tauri::generate_context!())
		.expect("the Anvil desktop client could not start")
		.run(|app, event| {
			if let RunEvent::Exit = event {
				if let Some(mut child) = app.state::<ServerProcess>().0.lock().ok().and_then(|mut slot| slot.take()) {
					let _ = child.kill();
				}
			}
		});
}
