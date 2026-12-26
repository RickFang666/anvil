//! The desktop client: one native window around the Anvil client. On start it uses the server it
//! remembers, or the local one at http://127.0.0.1:8788; when nothing answers there and an `anvil`
//! command is installed (beside this program, in its resources, or on PATH) it starts `anvil ui`
//! itself, so opening the app is all a person has to do. A packaged build ships that command in
//! `resources/cli` together with its own Node runtime in `resources/node`, so it needs nothing
//! installed.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, RunEvent, State};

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

/// How starting the local server stands, so the connect screen can show "Starting…" while it comes
/// up and only fall back to the manual form with a reason when it cannot.
#[derive(Clone)]
enum Phase {
	Idle,
	Starting,
	Ready,
	Failed(String),
}

#[derive(Clone)]
struct Startup(Arc<Mutex<Phase>>);

/// What `local_server_status` and `start_local_server` answer: a plain object the shell reads.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerStatus {
	state: &'static str,
	#[serde(skip_serializing_if = "Option::is_none")]
	url: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	reason: Option<String>,
}

fn status_of(phase: &Phase) -> ServerStatus {
	match phase {
		Phase::Idle => ServerStatus {
			state: "idle",
			url: None,
			reason: None,
		},
		Phase::Starting => ServerStatus {
			state: "starting",
			url: None,
			reason: None,
		},
		Phase::Ready => ServerStatus {
			state: "ready",
			url: Some(DEFAULT_SERVER.to_owned()),
			reason: None,
		},
		Phase::Failed(reason) => ServerStatus {
			state: "failed",
			url: None,
			reason: Some(reason.clone()),
		},
	}
}

fn ready_status() -> ServerStatus {
	ServerStatus {
		state: "ready",
		url: Some(DEFAULT_SERVER.to_owned()),
		reason: None,
	}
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

/// Whether something listens on the loopback port the local server uses.
fn listening(port: u16) -> bool {
	let addr = SocketAddr::from(([127, 0, 0, 1], port));
	TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

/// How starting the local server stands right now; a server already listening counts as ready.
#[tauri::command]
fn local_server_status(startup: State<Startup>) -> ServerStatus {
	if listening(DEFAULT_PORT) {
		return ready_status();
	}
	let status = match startup.0.lock() {
		Ok(phase) => status_of(&phase),
		Err(_) => ServerStatus {
			state: "failed",
			url: None,
			reason: Some("the startup state could not be read".to_owned()),
		},
	};
	status
}

/// Asks for the local server to be started again after a failure or a cancel, and says how it stands.
#[tauri::command]
fn start_local_server(app: AppHandle, startup: State<Startup>, process: State<ServerProcess>) -> ServerStatus {
	if listening(DEFAULT_PORT) {
		return ready_status();
	}
	let startup = startup.inner().clone();
	let process = process.inner().clone();
	let should_spawn = match startup.0.lock() {
		Ok(mut phase) => {
			let spawn = !matches!(*phase, Phase::Starting);
			if spawn {
				*phase = Phase::Starting;
			}
			spawn
		}
		Err(_) => false,
	};
	if should_spawn {
		spawn_local_server(app, startup.clone(), process);
	}
	let status = match startup.0.lock() {
		Ok(phase) => status_of(&phase),
		Err(_) => ServerStatus {
			state: "failed",
			url: None,
			reason: Some("the startup state could not be read".to_owned()),
		},
	};
	status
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

/// Where the `anvil` command is looked for, in order: beside the program (the installed directory,
/// or cargo's `target/<profile>`, where `tauri-build` copies the bundled resources), under
/// `resources/` and `resources/cli/` beside it, and in the platform bundle's resource directory.
fn anvil_search_dirs(dir: &Path) -> Vec<PathBuf> {
	#[allow(unused_mut)]
	let mut bases = vec![dir.to_path_buf(), dir.join("resources"), dir.join("resources").join("cli")];
	// On macOS and Linux the bundle config maps the resources to `cli/` and `node/` (on Windows they
	// stay under `resources/`), so a cargo build there copies the wrapper to `target/<profile>/cli`.
	#[cfg(not(windows))]
	bases.push(dir.join("cli"));
	// A macOS .app: `Contents/MacOS/<exe>` → `Contents/Resources/cli` (as `tauri.macos.conf.json`
	// places it), or `Contents/Resources/resources/cli` in the default layout.
	#[cfg(target_os = "macos")]
	if let Some(contents) = dir.parent() {
		let resources = contents.join("Resources");
		bases.push(resources.join("cli"));
		bases.push(resources.join("resources").join("cli"));
	}
	// Linux packages put the resources under `/usr/lib/<app>` while the binary is in `/usr/bin`.
	#[cfg(target_os = "linux")]
	if let Some(prefix) = dir.parent() {
		bases.push(prefix.join("lib").join("Anvil").join("cli"));
		bases.push(prefix.join("lib").join("anvil-desktop").join("cli"));
	}
	bases
}

/// The `anvil` command to start a local server with: `ANVIL_CLI`, the copy shipped with the app
/// (`resources/cli/anvil.cmd` on Windows, `resources/cli/anvil` elsewhere, which run the packed CLI
/// with the bundled `resources/node` runtime), or one on PATH.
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
	for base in anvil_search_dirs(dir) {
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

/// Quotes one argument for a Windows command line (the backslash rules `CommandLineToArgvW` uses,
/// which a batch file's `%*` passes through to the program it runs).
#[cfg(windows)]
fn quote_windows_arg(arg: &str) -> String {
	let mut quoted = String::with_capacity(arg.len() + 2);
	quoted.push('"');
	let mut backslashes = 0usize;
	for ch in arg.chars() {
		match ch {
			'\\' => {
				backslashes += 1;
				quoted.push(ch);
			}
			'"' => {
				for _ in 0..=backslashes {
					quoted.push('\\');
				}
				quoted.push('"');
				backslashes = 0;
			}
			_ => {
				backslashes = 0;
				quoted.push(ch);
			}
		}
	}
	for _ in 0..backslashes {
		quoted.push('\\');
	}
	quoted.push('"');
	quoted
}

/// The command that runs `anvil`: on Windows a `.cmd`/`.bat` wrapper goes through `cmd /C` (the
/// wrapper starts the bundled `resources/node/node.exe`), anything else is run directly.
fn launch_command(program: &Path, args: &[&str]) -> Command {
	#[cfg(windows)]
	{
		use std::os::windows::process::CommandExt;
		let is_script = matches!(
			program.extension().and_then(|ext| ext.to_str()).map(|ext| ext.to_ascii_lowercase()).as_deref(),
			Some("cmd" | "bat")
		);
		if is_script {
			// `/S` makes cmd strip exactly the outer quotes, leaving `"program" "arg" ...` to run:
			// plain `cmd /C "program" args` breaks when the path or an argument contains a space.
			let mut line = quote_windows_arg(&program.to_string_lossy());
			for arg in args {
				line.push(' ');
				line.push_str(&quote_windows_arg(arg));
			}
			let mut command = Command::new("cmd");
			command.raw_arg("/S").raw_arg("/C").raw_arg(format!("\"{line}\""));
			return command;
		}
	}
	let mut command = Command::new(program);
	command.args(args);
	command
}

/// Keeps the tail of the server's error output so a failed start can say why.
fn keep_tail(slot: &mut String, line: &str) {
	slot.push_str(line);
	slot.push('\n');
	let count = slot.chars().count();
	if count > 1200 {
		*slot = slot.chars().skip(count - 1200).collect();
	}
}

/// The workspace the local server opens: the project used last (from `<home>/.anvil/projects.json`),
/// so reopening the app returns to where the person left off, else the home directory.
fn default_workspace(app: &AppHandle) -> PathBuf {
	let home = app.path().home_dir().unwrap_or_else(|_| PathBuf::from("."));
	let registry = home.join(".anvil").join("projects.json");
	if let Ok(text) = fs::read_to_string(&registry) {
		if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
			let current = value.get("current").and_then(|id| id.as_str());
			if let (Some(current), Some(projects)) = (current, value.get("projects").and_then(|list| list.as_array())) {
				for project in projects {
					if project.get("id").and_then(|id| id.as_str()) == Some(current) {
						if let Some(path) = project.get("path").and_then(|path| path.as_str()) {
							let candidate = PathBuf::from(path);
							if candidate.is_dir() {
								return candidate;
							}
						}
					}
				}
			}
		}
	}
	home
}

/// Opens the operating system's folder chooser and returns the directory picked, if any.
fn pick_folder_blocking() -> Option<String> {
	#[cfg(windows)]
	{
		use std::os::windows::process::CommandExt;
		let script = "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Choose a project folder'; if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }";
		let output = Command::new("powershell")
			.args(["-NoProfile", "-STA", "-Command", script])
			.stdin(Stdio::null())
			.stderr(Stdio::null())
			.creation_flags(0x0800_0000)
			.output()
			.ok()?;
		let path = String::from_utf8_lossy(&output.stdout).trim().to_owned();
		return if path.is_empty() { None } else { Some(path) };
	}
	#[cfg(target_os = "macos")]
	{
		let output = Command::new("osascript")
			.args(["-e", "POSIX path of (choose folder with prompt \"Choose a project folder\")"])
			.stdin(Stdio::null())
			.stderr(Stdio::null())
			.output()
			.ok()?;
		let path = String::from_utf8_lossy(&output.stdout).trim().trim_end_matches('/').to_owned();
		return if path.is_empty() { None } else { Some(path) };
	}
	#[cfg(all(unix, not(target_os = "macos")))]
	{
		for (program, args) in [
			("zenity", vec!["--file-selection", "--directory", "--title=Choose a project folder"]),
			("kdialog", vec!["--getexistingdirectory", "."]),
		] {
			if let Ok(output) = Command::new(program).args(args).stdin(Stdio::null()).stderr(Stdio::null()).output() {
				if output.status.success() {
					let path = String::from_utf8_lossy(&output.stdout).trim().to_owned();
					if !path.is_empty() {
						return Some(path);
					}
				}
			}
		}
		None
	}
}

/// The folder chooser for the project switcher; `None` when the person cancels or no chooser exists.
#[tauri::command]
async fn pick_folder() -> Option<String> {
	tauri::async_runtime::spawn_blocking(pick_folder_blocking).await.ok().flatten()
}

/// Starts `anvil ui` for the workspace used last when no local server answers, and waits until the
/// port answers or the wait runs out. The error says what went wrong, for the connect screen.
fn ensure_local_server(app: &AppHandle, state: &ServerProcess) -> Result<(), String> {
	if listening(DEFAULT_PORT) {
		return Ok(());
	}
	let Some(program) = find_anvil() else {
		return Err(
			"No `anvil` command was found. Install it with `npm install -g @anvil-agent/cli`, or connect to a server that is already running."
				.to_owned(),
		);
	};
	let workspace = default_workspace(app);
	let workspace = workspace.to_string_lossy().into_owned();
	let port = DEFAULT_PORT.to_string();
	let args = ["ui", "--cwd", workspace.as_str(), "--port", port.as_str()];
	let mut command = launch_command(&program, &args);
	command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
	#[cfg(windows)]
	{
		use std::os::windows::process::CommandExt;
		command.creation_flags(0x0800_0000);
	}
	let mut child = command.spawn().map_err(|error| format!("could not start `anvil ui`: {error}"))?;
	let stderr_tail = Arc::new(Mutex::new(String::new()));
	if let Some(stderr) = child.stderr.take() {
		let tail = Arc::clone(&stderr_tail);
		std::thread::spawn(move || {
			use std::io::BufRead;
			let reader = std::io::BufReader::new(stderr);
			for line in reader.lines().map_while(Result::ok) {
				if let Ok(mut slot) = tail.lock() {
					keep_tail(&mut slot, &line);
				}
			}
		});
	}
	if let Ok(mut slot) = state.0.lock() {
		*slot = Some(child);
	}
	let deadline = Instant::now() + Duration::from_secs(25);
	while Instant::now() < deadline {
		if listening(DEFAULT_PORT) {
			return Ok(());
		}
		std::thread::sleep(Duration::from_millis(200));
	}
	let tail = stderr_tail.lock().map(|text| text.trim().to_owned()).unwrap_or_default();
	if tail.is_empty() {
		Err("The local server did not answer on 127.0.0.1:8788 within 25 seconds.".to_owned())
	} else {
		Err(format!("The local server did not answer on 127.0.0.1:8788 within 25 seconds: {tail}"))
	}
}

/// Starts the local server on a background thread and records how it ended.
fn spawn_local_server(app: AppHandle, startup: Startup, process: ServerProcess) {
	if let Ok(mut phase) = startup.0.lock() {
		*phase = Phase::Starting;
	}
	std::thread::spawn(move || {
		let outcome = ensure_local_server(&app, &process);
		if let Ok(mut phase) = startup.0.lock() {
			*phase = match outcome {
				Ok(()) => Phase::Ready,
				Err(reason) => Phase::Failed(reason),
			};
		}
	});
}

/// Stops the server this window started and the processes under it: on Windows the direct child is
/// the `cmd.exe` that runs `anvil.cmd`, so killing only that would leave the Node server behind.
fn stop_server(child: &mut Child) {
	#[cfg(windows)]
	{
		use std::os::windows::process::CommandExt;
		let mut taskkill = Command::new("taskkill");
		taskkill
			.args(["/PID", &child.id().to_string(), "/T", "/F"])
			.stdin(Stdio::null())
			.stdout(Stdio::null())
			.stderr(Stdio::null())
			.creation_flags(0x0800_0000);
		let _ = taskkill.status();
	}
	let _ = child.kill();
	let _ = child.wait();
}

/// On Windows `Child::kill` ends only the process that was spawned, and the server started through
/// `cmd /C anvil.cmd` is a child of `cmd.exe`. This process joins a job object whose members the
/// system ends when the job's last handle closes, so the whole tree goes when the window closes,
/// crashes, or is ended from Task Manager.
#[cfg(windows)]
mod job {
	use std::ffi::c_void;
	use std::mem::{size_of, zeroed};
	use std::ptr::null;
	use std::sync::OnceLock;

	use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
	use windows_sys::Win32::System::JobObjects::{
		AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
		JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
	};
	use windows_sys::Win32::System::Threading::GetCurrentProcess;

	/// Kept open for the life of the process: the system closes it on exit and ends the job's processes.
	static JOB: OnceLock<usize> = OnceLock::new();

	pub fn kill_children_on_exit() {
		unsafe {
			let job: HANDLE = CreateJobObjectW(null(), null());
			if job.is_null() {
				return;
			}
			let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
			limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
			let configured = SetInformationJobObject(
				job,
				JobObjectExtendedLimitInformation,
				&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const c_void,
				size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
			);
			if configured == 0 || AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
				let _ = CloseHandle(job);
				return;
			}
			let _ = JOB.set(job as usize);
		}
	}
}

fn main() {
	#[cfg(windows)]
	job::kill_children_on_exit();
	tauri::Builder::default()
		.manage(ServerProcess(Arc::new(Mutex::new(None))))
		.manage(Startup(Arc::new(Mutex::new(Phase::Idle))))
		.invoke_handler(tauri::generate_handler![
			read_connection,
			save_connection,
			server_answers,
			local_server_status,
			start_local_server,
			pick_folder
		])
		.setup(|app| {
			let handle = app.handle().clone();
			let state = app.state::<ServerProcess>().inner().clone();
			let startup = app.state::<Startup>().inner().clone();
			// Do not hold the window up on the server: start it in the background; the shell polls
			// `local_server_status` and shows "Starting the local server…" until it answers.
			spawn_local_server(handle, startup, state);
			Ok(())
		})
		.build(tauri::generate_context!())
		.expect("the Anvil desktop client could not start")
		.run(|app, event| {
			if let RunEvent::Exit = event {
				if let Some(mut child) = app.state::<ServerProcess>().0.lock().ok().and_then(|mut slot| slot.take()) {
					stop_server(&mut child);
				}
			}
		});
}
