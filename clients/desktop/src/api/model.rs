//! What the control API of `anvil ui` sends and takes, as the client reads it.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// What the server is: the workspace it runs in, what a run starts with, and the sessions it keeps.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerState {
	pub cwd: String,
	pub model: String,
	pub permission_mode: String,
	pub permission_modes: Vec<String>,
	pub sessions: Vec<SessionSummary>,
}

/// How a run ended, or that it has not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
	Running,
	Done,
	Error,
	Cancelled,
}

impl RunStatus {
	pub fn is_running(self) -> bool {
		matches!(self, Self::Running)
	}

	pub fn label(self) -> &'static str {
		match self {
			Self::Running => "running",
			Self::Done => "done",
			Self::Error => "error",
			Self::Cancelled => "cancelled",
		}
	}
}

/// One run the server keeps: what it was asked, how it stands and which frames it still holds.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSummary {
	pub id: String,
	pub prompt: String,
	pub status: RunStatus,
	pub started_at: u64,
	#[serde(default)]
	pub ended_at: Option<u64>,
	#[serde(default)]
	pub session_id: Option<String>,
	#[serde(default)]
	pub model: Option<String>,
	#[serde(default)]
	pub permission_mode: Option<String>,
	#[serde(default)]
	pub error: Option<String>,
	pub first_seq: u64,
	pub last_seq: u64,
}

/// The answer to a run that was started: the id to follow it by.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStarted {
	pub run_id: String,
}

/// What a run is started with. Only the prompt is required.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRun {
	pub prompt: String,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub resume: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub fork: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub fork_entry: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub model: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub permission_mode: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub images: Option<Vec<ImageInput>>,
}

/// An image a run is given: base64 bytes and the type they are.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInput {
	#[serde(rename = "type")]
	pub kind: String,
	pub data: String,
	pub mime_type: String,
}

/// A tool call the run asks to have approved.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
	pub id: String,
	pub tool: String,
	#[serde(default)]
	pub effect: String,
	#[serde(default)]
	pub mode: String,
	#[serde(default)]
	pub params: Value,
}

/// A question the run asks the person at the client.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
	pub id: String,
	pub question: String,
	#[serde(default)]
	pub choices: Option<Vec<String>>,
}

/// One frame of a run, as the client shows it.
#[derive(Debug, Clone, PartialEq)]
pub enum RunEvent {
	/// A piece of the answer, as the model writes it.
	Text { delta: String },
	/// A tool the run started.
	ToolStart { tool_call_id: String, tool_name: String, args: Value },
	/// What a tool came back with.
	ToolEnd { tool_call_id: String, tool_name: String, result: Value, is_error: bool, duration_ms: Option<u64> },
	/// What the run did to the session it keeps, as the event log records it.
	Domain { kind: String, event: Value },
	/// A tool call that waits for a decision.
	Approval(Approval),
	/// A question that waits for an answer.
	Ask(Ask),
	/// What the run came back with.
	Result(Value),
	/// Why the run broke off.
	Error { message: String },
	/// The last frame of a run: how it ended.
	End { status: RunStatus, session_id: Option<String>, error: Option<String> },
	/// A frame the client does not know: kept, so a newer server is not a broken one.
	Other { event: String, data: Value },
}

#[derive(Deserialize)]
struct TextFrame {
	delta: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolStartFrame {
	tool_call_id: String,
	tool_name: String,
	#[serde(default)]
	args: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolEndFrame {
	tool_call_id: String,
	tool_name: String,
	#[serde(default)]
	result: Value,
	#[serde(default)]
	is_error: bool,
	#[serde(default)]
	duration_ms: Option<u64>,
}

#[derive(Deserialize)]
struct ErrorFrame {
	message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EndFrame {
	status: RunStatus,
	#[serde(default)]
	session_id: Option<String>,
	#[serde(default)]
	error: Option<String>,
}

impl RunEvent {
	/// Reads one frame of a run's stream.
	pub fn parse(event: &str, data: &str) -> Result<RunEvent, String> {
		let value: Value = serde_json::from_str(data).map_err(|error| format!("a {event} frame is not JSON: {error}"))?;
		Ok(match event {
			"text" => {
				let frame: TextFrame = frame_of(event, value)?;
				RunEvent::Text { delta: frame.delta }
			}
			"tool" => {
				if value.get("phase").and_then(Value::as_str) == Some("end") {
					let frame: ToolEndFrame = frame_of(event, value)?;
					RunEvent::ToolEnd {
						tool_call_id: frame.tool_call_id,
						tool_name: frame.tool_name,
						result: frame.result,
						is_error: frame.is_error,
						duration_ms: frame.duration_ms,
					}
				} else {
					let frame: ToolStartFrame = frame_of(event, value)?;
					RunEvent::ToolStart { tool_call_id: frame.tool_call_id, tool_name: frame.tool_name, args: frame.args }
				}
			}
			"domain" => {
				let kind = value.get("type").and_then(Value::as_str).unwrap_or("event").to_owned();
				RunEvent::Domain { kind, event: value }
			}
			"approval" => RunEvent::Approval(frame_of(event, value)?),
			"ask" => RunEvent::Ask(frame_of(event, value)?),
			"result" => RunEvent::Result(value),
			"error" => {
				let frame: ErrorFrame = frame_of(event, value)?;
				RunEvent::Error { message: frame.message }
			}
			"end" => {
				let frame: EndFrame = frame_of(event, value)?;
				RunEvent::End { status: frame.status, session_id: frame.session_id, error: frame.error }
			}
			other => RunEvent::Other { event: other.to_owned(), data: value },
		})
	}
}

fn frame_of<T: serde::de::DeserializeOwned>(event: &str, value: Value) -> Result<T, String> {
	serde_json::from_value(value).map_err(|error| format!("a {event} frame is not what it should be: {error}"))
}

/// A session on disk, as the list of them shows it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
	pub id: String,
	pub file: String,
	#[serde(default)]
	pub title: Option<String>,
	pub cwd: String,
	#[serde(default)]
	pub model: Value,
	pub entries: u64,
	pub messages: u64,
	pub updated_at: u64,
}

/// One entry of a session that a search found.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMatch {
	pub session_id: String,
	pub file: String,
	#[serde(default)]
	pub title: Option<String>,
	pub entry_id: String,
	pub role: String,
	pub timestamp: u64,
	pub snippet: String,
}

/// An item of the todo list a session holds.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TodoItem {
	pub content: String,
	pub status: String,
}

/// What a transcript spent.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptUsage {
	pub input_tokens: u64,
	pub output_tokens: u64,
	pub cache_read_tokens: u64,
	pub cache_write_tokens: u64,
	pub total_tokens: u64,
	pub cost: f64,
}

/// The delegations of a session: the ones that came back and the ones still at work.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Delegations {
	pub records: Vec<Value>,
	pub pending: Vec<Value>,
}

/// A file a tool changed, as it was before the change.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
	pub id: String,
	pub tool: String,
	pub path: String,
	pub created_at: u64,
	pub existed: bool,
}

/// What a session changed in one file, from before its first checkpoint to now.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointDiff {
	pub path: String,
	pub tool: String,
	pub patch: String,
	pub added: u64,
	pub removed: u64,
	pub created: bool,
	pub deleted: bool,
}

/// The checkpoint an undo put back.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Undone {
	pub undone: Checkpoint,
}

/// An entry of a directory of the workspace.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct DirEntry {
	pub name: String,
	pub kind: String,
	#[serde(default)]
	pub size: Option<u64>,
	#[serde(default)]
	pub mtime: Option<f64>,
}

/// One directory of the workspace.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct DirListing {
	pub path: String,
	pub entries: Vec<DirEntry>,
	pub truncated: bool,
}

/// One text file of the workspace.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct FileText {
	pub path: String,
	pub text: String,
	pub size: u64,
	pub mtime: f64,
}

/// A job as the workspace recorded it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobRecord {
	pub id: String,
	pub prompt: String,
	pub cwd: String,
	pub pid: u64,
	pub started_at: String,
	#[serde(default)]
	pub ended_at: Option<String>,
	pub status: String,
	#[serde(default)]
	pub exit_code: Option<i64>,
	#[serde(default)]
	pub session_id: Option<String>,
	#[serde(default)]
	pub session_file: Option<String>,
	#[serde(default)]
	pub error: Option<String>,
}

/// A job the workspace left running, or that ended: whether its process is still there, and where
/// its output went.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
	#[serde(flatten)]
	pub record: JobRecord,
	pub alive: bool,
	pub log: String,
}

/// The tail of a job's output.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct JobLog {
	pub log: String,
	pub truncated: bool,
}

/// One entry of a project's schedule, with whether it runs and when it runs next.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleEntry {
	pub id: String,
	pub enabled: bool,
	pub next_run_at: String,
	#[serde(flatten)]
	pub rest: Map<String, Value>,
}

/// A project's schedule.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Schedule {
	pub entries: Vec<ScheduleEntry>,
}

/// The `{ ok: true }` a request that changes nothing answers with.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Ack {
	#[serde(default)]
	pub ok: bool,
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn reads_the_frames_of_a_run() {
		assert_eq!(
			RunEvent::parse("text", r#"{"delta":"hi"}"#).unwrap(),
			RunEvent::Text { delta: "hi".to_owned() }
		);
		assert_eq!(
			RunEvent::parse("tool", r#"{"phase":"start","toolCallId":"a","toolName":"read","args":{"path":"x"}}"#).unwrap(),
			RunEvent::ToolStart { tool_call_id: "a".to_owned(), tool_name: "read".to_owned(), args: serde_json::json!({ "path": "x" }) }
		);
		assert_eq!(
			RunEvent::parse("tool", r#"{"phase":"end","toolCallId":"a","toolName":"read","result":"ok","isError":true,"durationMs":12}"#).unwrap(),
			RunEvent::ToolEnd {
				tool_call_id: "a".to_owned(),
				tool_name: "read".to_owned(),
				result: Value::String("ok".to_owned()),
				is_error: true,
				duration_ms: Some(12),
			}
		);
		assert_eq!(
			RunEvent::parse("domain", r#"{"type":"run.started","seq":1}"#).unwrap(),
			RunEvent::Domain { kind: "run.started".to_owned(), event: serde_json::json!({ "type": "run.started", "seq": 1 }) }
		);
		assert_eq!(
			RunEvent::parse("end", r#"{"status":"done","sessionId":"s1"}"#).unwrap(),
			RunEvent::End { status: RunStatus::Done, session_id: Some("s1".to_owned()), error: None }
		);
		assert_eq!(
			RunEvent::parse("error", r#"{"message":"no"}"#).unwrap(),
			RunEvent::Error { message: "no".to_owned() }
		);
	}

	#[test]
	fn reads_a_frame_it_does_not_know_and_refuses_one_that_is_broken() {
		assert_eq!(
			RunEvent::parse("ping", r#"{"n":1}"#).unwrap(),
			RunEvent::Other { event: "ping".to_owned(), data: serde_json::json!({ "n": 1 }) }
		);
		assert!(RunEvent::parse("text", "not json").is_err());
		assert!(RunEvent::parse("text", r#"{"delta":7}"#).is_err());
	}

	#[test]
	fn reads_the_summaries_of_runs() {
		let summary: RunSummary = serde_json::from_str(
			r#"{"id":"r1","prompt":"hi","status":"running","startedAt":10,"firstSeq":1,"lastSeq":3}"#,
		)
		.unwrap();
		assert_eq!(summary.status, RunStatus::Running);
		assert!(summary.status.is_running());
		assert_eq!(summary.session_id, None);
	}

	#[test]
	fn sends_a_run_without_what_it_leaves_out() {
		let body = serde_json::to_string(&StartRun { prompt: "hi".to_owned(), ..StartRun::default() }).unwrap();
		assert_eq!(body, r#"{"prompt":"hi"}"#);
	}

	#[test]
	fn sends_an_image_the_way_the_server_reads_it() {
		let body = serde_json::to_string(&ImageInput {
			kind: "image".to_owned(),
			data: "AAA".to_owned(),
			mime_type: "image/png".to_owned(),
		})
		.unwrap();
		assert_eq!(body, r#"{"type":"image","data":"AAA","mimeType":"image/png"}"#);
	}

	#[test]
	fn reads_the_state_of_the_server_and_a_job() {
		let state: ServerState = serde_json::from_str(
			r#"{"cwd":"/w","model":"m","permissionMode":"full-access","permissionModes":["full-access"],"sessions":[]}"#,
		)
		.unwrap();
		assert_eq!(state.model, "m");
		assert!(state.sessions.is_empty());

		let job: JobView = serde_json::from_str(
			r#"{"id":"j1","prompt":"hi","cwd":"/w","pid":42,"startedAt":"2026-01-01T00:00:00.000Z","status":"lost","alive":false,"log":"/w/.anvil/jobs/j1.log"}"#,
		)
		.unwrap();
		assert_eq!(job.record.pid, 42);
		assert_eq!(job.record.status, "lost");
		assert!(!job.alive);
	}
}
