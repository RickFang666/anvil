//! Every route of the control API, as one method of the client: what it asks for, what it sends and
//! what it reads back.

use serde::Serialize;
use serde_json::Value;

use super::client::{Answer, Client};
use super::model::{
	Ack, Checkpoint, CheckpointDiff, Delegations, DirListing, FileText, JobLog, JobRecord, JobView, RunStarted,
	RunSummary, Schedule, ServerState, SessionMatch, SessionSummary, StartRun, TodoItem, TranscriptUsage, Undone,
};

impl Client {
	/// What the server is: its workspace, the model and the mode a run starts with, and its sessions.
	pub fn state(&self, done: impl FnOnce(Answer<ServerState>) + 'static) {
		self.get("/api/state", done);
	}

	/// Starts a run and answers with the id to follow it by.
	pub fn start_run(&self, input: &StartRun, done: impl FnOnce(Answer<RunStarted>) + 'static) {
		self.post("/api/runs", input, done);
	}

	/// The runs the server keeps, newest first.
	pub fn runs(&self, done: impl FnOnce(Answer<Vec<RunSummary>>) + 'static) {
		self.get("/api/runs", done);
	}

	pub fn run(&self, id: &str, done: impl FnOnce(Answer<RunSummary>) + 'static) {
		self.get(&format!("/api/runs/{}", encode(id)), done);
	}

	/// Follows a run from `since` on: every frame after the sequence it names.
	pub fn follow_run(
		&self,
		id: &str,
		since: u64,
		on_frame: impl FnMut(i64, &str, &str) + 'static,
		on_end: impl FnOnce(Option<String>) + 'static,
	) -> u64 {
		self.stream(&format!("/api/runs/{}/stream", encode(id)), since, false, on_frame, on_end)
	}

	pub fn cancel_run(&self, id: &str, done: impl FnOnce(Answer<Ack>) + 'static) {
		self.post_empty(&format!("/api/runs/{}/cancel", encode(id)), done);
	}

	pub fn answer_approval(&self, run: &str, approval: &str, allow: bool, done: impl FnOnce(Answer<Ack>) + 'static) {
		#[derive(Serialize)]
		struct Decision {
			decision: &'static str,
		}
		let path = format!("/api/runs/{}/approvals/{}", encode(run), encode(approval));
		self.post(&path, &Decision { decision: if allow { "allow" } else { "deny" } }, done);
	}

	/// Answers a question a run asked. No answer is an answer of its own: the run goes on without one.
	pub fn answer_ask(&self, run: &str, question: &str, answer: Option<&str>, done: impl FnOnce(Answer<Ack>) + 'static) {
		#[derive(Serialize)]
		struct AnswerBody<'a> {
			#[serde(skip_serializing_if = "Option::is_none")]
			answer: Option<&'a str>,
		}
		let path = format!("/api/runs/{}/asks/{}", encode(run), encode(question));
		self.post(&path, &AnswerBody { answer }, done);
	}

	/// The sessions on disk, newest first.
	pub fn sessions(&self, done: impl FnOnce(Answer<Vec<SessionSummary>>) + 'static) {
		self.get("/api/sessions", done);
	}

	/// The entries of the sessions that hold `query`.
	pub fn search_sessions(&self, query: &str, done: impl FnOnce(Answer<Vec<SessionMatch>>) + 'static) {
		self.get(&format!("/api/sessions?q={}", encode(query)), done);
	}

	/// Follows the events a session keeps appending, from the index `since` on.
	pub fn follow_session(
		&self,
		id: &str,
		since: u64,
		on_frame: impl FnMut(i64, &str, &str) + 'static,
		on_end: impl FnOnce(Option<String>) + 'static,
	) -> u64 {
		self.stream(&format!("/api/sessions/{}/tail", encode(id)), since, true, on_frame, on_end)
	}

	pub fn session_todos(&self, id: &str, done: impl FnOnce(Answer<Vec<TodoItem>>) + 'static) {
		self.get(&format!("/api/sessions/{}/todos", encode(id)), done);
	}

	pub fn session_delegations(&self, id: &str, done: impl FnOnce(Answer<Delegations>) + 'static) {
		self.get(&format!("/api/sessions/{}/delegations", encode(id)), done);
	}

	/// What a session's transcript spent, or nothing when it holds no answer yet.
	pub fn session_usage(&self, id: &str, done: impl FnOnce(Answer<Option<TranscriptUsage>>) + 'static) {
		self.get(&format!("/api/sessions/{}/usage", encode(id)), done);
	}

	/// What a session's writes and edits recorded, oldest first.
	pub fn checkpoints(&self, session: &str, done: impl FnOnce(Answer<Vec<Checkpoint>>) + 'static) {
		self.get(&format!("/api/checkpoints?session={}", encode(session)), done);
	}

	/// What a session changed in every file it touched, from before its first checkpoint to now.
	pub fn checkpoint_diffs(&self, session: &str, done: impl FnOnce(Answer<Vec<CheckpointDiff>>) + 'static) {
		self.get(&format!("/api/checkpoints/diff?session={}", encode(session)), done);
	}

	/// Puts a file back the way it was: the newest checkpoint of the session, or the one named.
	pub fn undo_checkpoint(&self, session: &str, id: Option<&str>, done: impl FnOnce(Answer<Undone>) + 'static) {
		#[derive(Serialize)]
		struct Body<'a> {
			session: &'a str,
			#[serde(skip_serializing_if = "Option::is_none")]
			id: Option<&'a str>,
		}
		self.post("/api/checkpoints/undo", &Body { session, id }, done);
	}

	/// One directory of the workspace.
	pub fn files(&self, path: &str, done: impl FnOnce(Answer<DirListing>) + 'static) {
		self.get(&format!("/api/files?path={}", encode(path)), done);
	}

	/// One text file of the workspace.
	pub fn file(&self, path: &str, done: impl FnOnce(Answer<FileText>) + 'static) {
		self.get(&format!("/api/file?path={}", encode(path)), done);
	}

	/// The jobs of the workspace, newest first.
	pub fn jobs(&self, done: impl FnOnce(Answer<Vec<JobView>>) + 'static) {
		self.get("/api/jobs", done);
	}

	pub fn job(&self, id: &str, done: impl FnOnce(Answer<JobView>) + 'static) {
		self.get(&format!("/api/jobs/{}", encode(id)), done);
	}

	pub fn job_log(&self, id: &str, done: impl FnOnce(Answer<JobLog>) + 'static) {
		self.get(&format!("/api/jobs/{}/log", encode(id)), done);
	}

	pub fn cancel_job(&self, id: &str, done: impl FnOnce(Answer<JobRecord>) + 'static) {
		self.post_empty(&format!("/api/jobs/{}/cancel", encode(id)), done);
	}

	/// The schedule of the workspace, with what runs and when it runs next.
	pub fn schedule(&self, done: impl FnOnce(Answer<Schedule>) + 'static) {
		self.get("/api/schedule", done);
	}

	pub fn gateway_health(&self, done: impl FnOnce(Answer<Value>) + 'static) {
		self.get("/api/gateway/health", done);
	}

	pub fn gateway_models(&self, done: impl FnOnce(Answer<Value>) + 'static) {
		self.get("/api/gateway/models", done);
	}

	pub fn gateway_usage(&self, done: impl FnOnce(Answer<Value>) + 'static) {
		self.get("/api/gateway/usage", done);
	}

	pub fn gateway_pool(&self, done: impl FnOnce(Answer<Value>) + 'static) {
		self.get("/api/gateway/pool", done);
	}

	/// Refreshes the key of one pooled account, or of all of them.
	pub fn refresh_pool(&self, id: Option<&str>, done: impl FnOnce(Answer<Value>) + 'static) {
		#[derive(Serialize)]
		struct Body<'a> {
			#[serde(skip_serializing_if = "Option::is_none")]
			id: Option<&'a str>,
		}
		self.post("/api/gateway/pool/refresh", &Body { id }, done);
	}
}

/// What a path segment or a query value may be in a URL as it is; every other byte is percent-encoded.
fn encode(value: &str) -> String {
	let mut out = String::with_capacity(value.len());
	for byte in value.bytes() {
		match byte {
			b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => out.push(byte as char),
			_ => out.push_str(&format!("%{byte:02X}")),
		}
	}
	out
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::api::testing::{path_of, response, serve};
	use std::cell::RefCell;
	use std::rc::Rc;
	use std::time::{Duration, Instant};

	fn until(client: &Client, mut done: impl FnMut() -> bool) {
		let start = Instant::now();
		loop {
			client.drain();
			if done() {
				return;
			}
			assert!(start.elapsed() < Duration::from_secs(10), "the client did not answer in time");
			std::thread::sleep(Duration::from_millis(5));
		}
	}

	#[test]
	fn leaves_what_a_url_may_hold_and_encodes_the_rest() {
		assert_eq!(encode("aZ09-._~"), "aZ09-._~");
		assert_eq!(encode("a b/c?d=e&f#g"), "a%20b%2Fc%3Fd%3De%26f%23g");
		assert_eq!(encode("héllo"), "h%C3%A9llo");
	}

	#[test]
	fn asks_the_routes_that_take_no_name_by_their_paths() {
		let (url, asked) = serve(|_| response("200 OK", "application/json", "{}"));
		let client = Client::connect(&url, None).unwrap();
		let answered = Rc::new(RefCell::new(0_usize));

		let seen = answered.clone();
		client.runs(move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 1);
		let seen = answered.clone();
		client.sessions(move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 2);
		let seen = answered.clone();
		client.jobs(move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 3);
		let seen = answered.clone();
		client.schedule(move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 4);
		let seen = answered.clone();
		client.gateway_health(move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 5);

		let asked = asked.lock().unwrap();
		let paths: Vec<String> = asked.iter().map(|request| path_of(request)).collect();
		assert_eq!(paths, vec!["/api/runs", "/api/sessions", "/api/jobs", "/api/schedule", "/api/gateway/health"]);
	}

	#[test]
	fn builds_the_paths_of_the_routes_that_take_a_name() {
		let (url, asked) = serve(|_| response("200 OK", "application/json", "{}"));
		let client = Client::connect(&url, None).unwrap();
		let answered = Rc::new(RefCell::new(0_usize));
		let seen = answered.clone();
		client.checkpoints("s 1", move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 1);
		let seen = answered.clone();
		client.files("src/main.rs", move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 2);
		let seen = answered.clone();
		client.job_log("j1", move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 3);

		let asked = asked.lock().unwrap();
		let paths: Vec<String> = asked.iter().map(|request| path_of(request)).collect();
		assert_eq!(paths, vec!["/api/checkpoints?session=s%201", "/api/files?path=src%2Fmain.rs", "/api/jobs/j1/log"]);
	}

	#[test]
	fn sends_no_answer_as_an_empty_body_and_an_answer_as_it_is() {
		let (url, asked) = serve(|_| response("200 OK", "application/json", r#"{"ok":true}"#));
		let client = Client::connect(&url, None).unwrap();
		let answered = Rc::new(RefCell::new(0));
		let seen = answered.clone();
		client.answer_ask("r1", "q1", None, move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 1);
		let seen = answered.clone();
		client.answer_ask("r1", "q1", Some("yes"), move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 2);

		let asked = asked.lock().unwrap();
		assert_eq!(path_of(&asked[0]), "/api/runs/r1/asks/q1");
		assert!(asked[0].ends_with("{}"), "{}", asked[0]);
		assert!(asked[1].ends_with(r#"{"answer":"yes"}"#), "{}", asked[1]);
	}

	#[test]
	fn sends_the_decision_of_an_approval_and_the_name_of_an_undo() {
		let (url, asked) = serve(|_| response("200 OK", "application/json", r#"{"ok":true}"#));
		let client = Client::connect(&url, None).unwrap();
		let answered = Rc::new(RefCell::new(0));
		let seen = answered.clone();
		client.answer_approval("r1", "a1", false, move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 1);
		let seen = answered.clone();
		client.undo_checkpoint("s1", Some("c1"), move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 2);

		let asked = asked.lock().unwrap();
		assert_eq!(path_of(&asked[0]), "/api/runs/r1/approvals/a1");
		assert!(asked[0].ends_with(r#"{"decision":"deny"}"#), "{}", asked[0]);
		assert_eq!(path_of(&asked[1]), "/api/checkpoints/undo");
		assert!(asked[1].ends_with(r#"{"session":"s1","id":"c1"}"#), "{}", asked[1]);
	}

	#[test]
	fn stops_a_run_and_a_job_without_a_body() {
		let (url, asked) = serve(|_| response("200 OK", "application/json", r#"{"ok":true}"#));
		let client = Client::connect(&url, None).unwrap();
		let answered = Rc::new(RefCell::new(0));
		let seen = answered.clone();
		client.cancel_run("r1", move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 1);
		let seen = answered.clone();
		client.cancel_job("j1", move |_| *seen.borrow_mut() += 1);
		until(&client, || *answered.borrow() >= 2);

		let asked = asked.lock().unwrap();
		assert_eq!(path_of(&asked[0]), "/api/runs/r1/cancel");
		assert!(asked[0].starts_with("POST "), "{}", asked[0]);
		assert_eq!(path_of(&asked[1]), "/api/jobs/j1/cancel");
	}
}
