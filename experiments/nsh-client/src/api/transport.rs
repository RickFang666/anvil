//! The control API on a runtime of the app's own: requests and server-sent event streams never hold
//! the engine's thread, and what they produce comes back as events for it to drain.

use std::collections::HashMap;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};
use tokio::task::AbortHandle;

use super::sse::SseParser;

/// How often a stream that broke is tried again before the client is told it ended.
const MAX_ATTEMPTS: u32 = 6;
/// Bytes a stream may hold back waiting for the rest of a character.
const MAX_PENDING_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
	Get,
	Post,
}

/// What the engine asks of the network.
#[derive(Debug)]
pub enum Command {
	Request { id: u64, method: Method, path: String, body: Option<String> },
	/// A stream from `since` on. `inclusive` is how the route counts: a run's stream sends what
	/// follows the sequence it was given, a session's tail sends from the index it was given on.
	Stream { id: u64, path: String, since: u64, inclusive: bool },
	Cancel { id: u64 },
}

/// What the network gives back.
#[derive(Debug)]
pub enum Event {
	Response { id: u64, result: Result<String, String> },
	Frame { id: u64, seq: i64, event: String, data: String },
	/// A stream that is over: with why, when it broke.
	StreamEnded { id: u64, error: Option<String> },
}

/// The channels to the thread that owns the runtime.
pub struct Transport {
	pub commands: UnboundedSender<Command>,
	pub events: UnboundedReceiver<Event>,
}

impl Transport {
	/// Starts a thread with a runtime of its own. It ends when the last sender is dropped.
	pub fn start(base: String, token: Option<String>) -> Result<Transport, String> {
		let (commands, inbox) = mpsc::unbounded_channel::<Command>();
		let (outbox, events) = mpsc::unbounded_channel::<Event>();
		let connection = Connection::new(base, token)?;
		std::thread::Builder::new()
			.name("anvil-api".to_owned())
			.spawn(move || {
				let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
					Ok(runtime) => runtime,
					Err(error) => {
						eprintln!("anvil: the api thread has no runtime: {error}");
						return;
					}
				};
				runtime.block_on(serve(connection, inbox, outbox));
			})
			.map_err(|error| format!("the api thread cannot start: {error}"))?;
		Ok(Transport { commands, events })
	}
}

#[derive(Clone)]
struct Connection {
	base: String,
	token: Option<String>,
	client: reqwest::Client,
}

impl Connection {
	fn new(base: String, token: Option<String>) -> Result<Connection, String> {
		let client = reqwest::Client::builder()
			.connect_timeout(Duration::from_secs(10))
			.user_agent(concat!("anvil-client/", env!("CARGO_PKG_VERSION")))
			.build()
			.map_err(|error| format!("the http client cannot be built: {error}"))?;
		Ok(Connection { base: base.trim_end_matches('/').to_owned(), token, client })
	}

	fn url(&self, path: &str) -> String {
		format!("{}{path}", self.base)
	}

	fn authorize(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
		match &self.token {
			Some(token) => request.header("authorization", format!("Bearer {token}")),
			None => request,
		}
	}
}

async fn serve(connection: Connection, mut inbox: UnboundedReceiver<Command>, outbox: UnboundedSender<Event>) {
	let mut streams: HashMap<u64, AbortHandle> = HashMap::new();
	while let Some(command) = inbox.recv().await {
		match command {
			Command::Request { id, method, path, body } => {
				let connection = connection.clone();
				let outbox = outbox.clone();
				tokio::spawn(async move {
					let result = request(&connection, method, &path, body).await;
					let _ = outbox.send(Event::Response { id, result });
				});
			}
			Command::Stream { id, path, since, inclusive } => {
				let connection = connection.clone();
				let outbox = outbox.clone();
				let task = tokio::spawn(async move { stream(&connection, id, &path, since, inclusive, &outbox).await });
				streams.insert(id, task.abort_handle());
			}
			Command::Cancel { id } => {
				if let Some(task) = streams.remove(&id) {
					task.abort();
				}
			}
		}
	}
	for task in streams.values() {
		task.abort();
	}
}

async fn request(connection: &Connection, method: Method, path: &str, body: Option<String>) -> Result<String, String> {
	let request = match method {
		Method::Get => connection.client.get(connection.url(path)),
		Method::Post => connection.client.post(connection.url(path)),
	};
	let request = connection.authorize(request.header("accept", "application/json"));
	let request = match body {
		Some(body) => request.header("content-type", "application/json").body(body),
		None => request,
	};
	let response = request.send().await.map_err(|error| format!("{}: {error}", connection.url(path)))?;
	let status = response.status();
	let text = response.text().await.map_err(|error| format!("the answer of {} broke off: {error}", connection.url(path)))?;
	if status.is_success() {
		Ok(text)
	} else {
		Err(format!("{} {}", status.as_u16(), message_of(&text)))
	}
}

/// Follows one stream, and picks it up where it left off when the connection breaks.
async fn stream(
	connection: &Connection,
	id: u64,
	path: &str,
	mut since: u64,
	inclusive: bool,
	outbox: &UnboundedSender<Event>,
) {
	let mut attempt = 0_u32;
	let mut last: Option<u64> = None;
	loop {
		let separator = if path.contains('?') { '&' } else { '?' };
		let url = format!("{}{path}{separator}since={since}", connection.base);
		let request = connection.authorize(connection.client.get(&url).header("accept", "text/event-stream"));
		let mut response = match request.send().await {
			Ok(response) => response,
			Err(error) => {
				if attempt >= MAX_ATTEMPTS {
					let _ = outbox.send(Event::StreamEnded { id, error: Some(format!("{url}: {error}")) });
					return;
				}
				attempt += 1;
				tokio::time::sleep(backoff(attempt)).await;
				continue;
			}
		};

		let status = response.status();
		if !status.is_success() {
			let text = response.text().await.unwrap_or_default();
			let _ = outbox.send(Event::StreamEnded { id, error: Some(format!("{} {}", status.as_u16(), message_of(&text))) });
			return;
		}

		let mut parser = SseParser::new();
		let mut pending: Vec<u8> = Vec::new();
		let mut frames = 0_usize;
		let mut ended = false;
		let mut failure: Option<String> = None;
		loop {
			match response.chunk().await {
				Ok(Some(chunk)) => {
					pending.extend_from_slice(&chunk);
					if pending.len() > MAX_PENDING_BYTES {
						failure = Some(format!("{url} sent bytes that are not text"));
						break;
					}
					for frame in parser.push(&take_text(&mut pending)) {
						if frame.id >= 0 {
							last = Some(frame.id as u64);
						}
						frames += 1;
						if frame.event == "end" {
							ended = true;
						}
						let sent = outbox.send(Event::Frame { id, seq: frame.id, event: frame.event, data: frame.data });
						if sent.is_err() {
							return;
						}
					}
				}
				Ok(None) => break,
				Err(error) => {
					failure = Some(error.to_string());
					break;
				}
			}
		}

		if ended {
			let _ = outbox.send(Event::StreamEnded { id, error: None });
			return;
		}
		if frames > 0 {
			attempt = 0;
		}
		if attempt >= MAX_ATTEMPTS {
			let reason = failure.unwrap_or_else(|| format!("{url} ended"));
			let _ = outbox.send(Event::StreamEnded { id, error: Some(reason) });
			return;
		}
		attempt += 1;
		since = match last {
			Some(last) if inclusive => last + 1,
			Some(last) => last,
			None => since,
		};
		tokio::time::sleep(backoff(attempt)).await;
	}
}

/// The text of the bytes that are whole characters; what is left waits for the next chunk.
fn take_text(pending: &mut Vec<u8>) -> String {
	match std::str::from_utf8(pending) {
		Ok(text) => {
			let text = text.to_owned();
			pending.clear();
			text
		}
		Err(error) => {
			let whole = error.valid_up_to();
			let text = String::from_utf8_lossy(&pending[..whole]).into_owned();
			pending.drain(..whole);
			text
		}
	}
}

fn backoff(attempt: u32) -> Duration {
	Duration::from_millis(500 * 2_u64.pow(attempt.saturating_sub(1).min(4)))
}

/// What the server said when it refused: its `error`, or the body it sent.
fn message_of(body: &str) -> String {
	let trimmed = body.trim();
	if let Ok(Value::Object(answer)) = serde_json::from_str::<Value>(trimmed) {
		if let Some(message) = answer.get("error").and_then(Value::as_str) {
			return message.to_owned();
		}
	}
	if trimmed.is_empty() {
		"the server refused".to_owned()
	} else {
		trimmed.chars().take(400).collect()
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::api::testing::{path_of, response, serve};

	#[test]
	fn reads_a_body_and_the_message_of_a_refusal() {
		let (url, _) = serve(|request| {
			if path_of(request).starts_with("/api/runs") {
				response("200 OK", "application/json", r#"{"runId":"r1"}"#)
			} else {
				response("404 Not Found", "application/json", r#"{"error":"no route"}"#)
			}
		});
		let mut transport = Transport::start(url, None).unwrap();
		transport.commands.send(Command::Request { id: 1, method: Method::Get, path: "/api/runs".to_owned(), body: None }).unwrap();
		transport.commands.send(Command::Request { id: 2, method: Method::Get, path: "/api/nope".to_owned(), body: None }).unwrap();

		let mut answers = Vec::new();
		while answers.len() < 2 {
			if let Some(Event::Response { id, result }) = transport.events.blocking_recv() {
				answers.push((id, result));
			}
		}
		assert_eq!(answers[0].1, Ok(r#"{"runId":"r1"}"#.to_owned()));
		assert_eq!(answers[1].1, Err("404 no route".to_owned()));
	}

	#[test]
	fn sends_the_token_and_the_body_it_is_given() {
		let (url, asked) = serve(|_| response("200 OK", "application/json", "{}"));
		let mut transport = Transport::start(url, Some("secret".to_owned())).unwrap();
		transport
			.commands
			.send(Command::Request {
				id: 1,
				method: Method::Post,
				path: "/api/runs".to_owned(),
				body: Some(r#"{"prompt":"hi"}"#.to_owned()),
			})
			.unwrap();
		while !matches!(transport.events.blocking_recv(), Some(Event::Response { .. })) {}

		let asked = asked.lock().unwrap();
		let request = asked.first().expect("the server was asked");
		assert!(request.to_lowercase().contains("authorization: bearer secret"), "{request}");
		assert!(request.ends_with(r#"{"prompt":"hi"}"#), "{request}");
	}

	#[test]
	fn follows_a_stream_to_the_frame_that_ends_it() {
		let (url, _) = serve(|_| {
			response(
				"200 OK",
				"text/event-stream",
				"id: 1\nevent: text\ndata: {\"delta\":\"a\"}\n\nid: 2\nevent: end\ndata: {\"status\":\"done\"}\n\n",
			)
		});
		let mut transport = Transport::start(url, None).unwrap();
		transport.commands.send(Command::Stream { id: 1, path: "/api/runs/r1/stream".to_owned(), since: 0, inclusive: false }).unwrap();

		let mut events = Vec::new();
		while let Some(event) = transport.events.blocking_recv() {
			let over = matches!(event, Event::StreamEnded { .. });
			events.push(event);
			if over {
				break;
			}
		}
		assert!(matches!(&events[0], Event::Frame { seq: 1, event, data, .. } if event == "text" && data == r#"{"delta":"a"}"#));
		assert!(matches!(&events[1], Event::Frame { seq: 2, event, .. } if event == "end"));
		assert!(matches!(&events[2], Event::StreamEnded { id: 1, error: None }));
	}

	#[test]
	fn picks_a_stream_up_where_it_broke() {
		let (url, asked) = serve(|request| {
			if path_of(request).ends_with("since=0") {
				response("200 OK", "text/event-stream", "id: 1\nevent: text\ndata: {\"delta\":\"a\"}\n\n")
			} else {
				response("200 OK", "text/event-stream", "id: 2\nevent: end\ndata: {\"status\":\"done\"}\n\n")
			}
		});
		let mut transport = Transport::start(url, None).unwrap();
		transport.commands.send(Command::Stream { id: 7, path: "/api/runs/r1/stream".to_owned(), since: 0, inclusive: false }).unwrap();

		let mut seqs = Vec::new();
		let mut ended = None;
		while let Some(event) = transport.events.blocking_recv() {
			match event {
				Event::Frame { seq, .. } => seqs.push(seq),
				Event::StreamEnded { error, .. } => {
					ended = Some(error);
					break;
				}
				Event::Response { .. } => {}
			}
		}
		assert_eq!(seqs, vec![1, 2]);
		assert_eq!(ended, Some(None));
		let asked = asked.lock().unwrap();
		assert!(path_of(&asked[1]).ends_with("since=1"), "{:?}", asked[1]);
	}

	#[test]
	fn a_stream_that_counts_from_an_index_asks_for_the_next_one() {
		let (url, asked) = serve(|request| {
			if path_of(request).ends_with("since=0") {
				response("200 OK", "text/event-stream", "id: 0\nevent: domain\ndata: {\"type\":\"session.created\"}\n\n")
			} else {
				response("200 OK", "text/event-stream", "id: 1\nevent: domain\ndata: {\"type\":\"run.started\"}\n\n: ping\n\n")
			}
		});
		let mut transport = Transport::start(url, None).unwrap();
		transport.commands.send(Command::Stream { id: 3, path: "/api/sessions/s1/tail".to_owned(), since: 0, inclusive: true }).unwrap();

		let mut seqs = Vec::new();
		while seqs.len() < 2 {
			if let Some(Event::Frame { seq, .. }) = transport.events.blocking_recv() {
				seqs.push(seq);
			}
		}
		transport.commands.send(Command::Cancel { id: 3 }).unwrap();
		assert_eq!(seqs, vec![0, 1]);
		let asked = asked.lock().unwrap();
		assert!(path_of(&asked[1]).ends_with("since=1"), "{:?}", asked[1]);
	}

	#[test]
	fn ends_a_stream_the_server_refuses() {
		let (url, _) = serve(|_| response("401 Unauthorized", "application/json", r#"{"error":"a token is required"}"#));
		let mut transport = Transport::start(url, None).unwrap();
		transport.commands.send(Command::Stream { id: 1, path: "/api/runs/r1/stream".to_owned(), since: 0, inclusive: false }).unwrap();
		match transport.events.blocking_recv() {
			Some(Event::StreamEnded { id: 1, error: Some(error) }) => assert_eq!(error, "401 a token is required"),
			other => panic!("expected the stream to end, got {other:?}"),
		}
	}

	#[test]
	fn keeps_a_character_a_chunk_cut_in_half() {
		let bytes = "héllo".as_bytes();
		let mut pending = bytes[..2].to_vec();
		assert_eq!(take_text(&mut pending), "h");
		pending.extend_from_slice(&bytes[2..]);
		assert_eq!(take_text(&mut pending), "éllo");
		assert!(pending.is_empty());
	}

	#[test]
	fn reads_the_message_of_a_refusal() {
		assert_eq!(message_of(r#"{"error":"no run r1"}"#), "no run r1");
		assert_eq!(message_of("plain"), "plain");
		assert_eq!(message_of("  "), "the server refused");
	}
}
