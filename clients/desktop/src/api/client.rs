//! The client the engine's thread drives. It hands the network a request or a stream and never waits
//! for either: what comes back is drained on the thread that draws the UI, and handed to the
//! callback that asked for it.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};

use super::transport::{Command, Event, Method, Transport};

/// What a request came back with: the answer, or why there is none.
pub type Answer<T> = Result<T, String>;

type OnFrame = Box<dyn FnMut(i64, &str, &str)>;
type OnEnd = Box<dyn FnOnce(Option<String>)>;

enum Waiting {
	Request(Box<dyn FnOnce(Answer<String>)>),
	Stream { frame: Option<OnFrame>, ended: Option<OnEnd> },
}

struct Inner {
	commands: UnboundedSender<Command>,
	events: RefCell<UnboundedReceiver<Event>>,
	waiting: RefCell<HashMap<u64, Waiting>>,
	last_id: Cell<u64>,
}

/// A connection to one `anvil ui`. A clone shares the connection, and every clone belongs to the
/// thread that drains it.
#[derive(Clone)]
pub struct Client {
	inner: Rc<Inner>,
}

impl Client {
	/// Opens a connection to the server at `base`. Nothing is sent until something is asked for.
	pub fn connect(base: &str, token: Option<String>) -> Answer<Client> {
		let base = base.trim();
		if !base.starts_with("http://") && !base.starts_with("https://") {
			return Err("the address of the server must start with http:// or https://".to_owned());
		}
		let transport = Transport::start(base.trim_end_matches('/').to_owned(), token)?;
		Ok(Client::from_transport(transport))
	}

	fn from_transport(transport: Transport) -> Client {
		Client {
			inner: Rc::new(Inner {
				commands: transport.commands,
				events: RefCell::new(transport.events),
				waiting: RefCell::new(HashMap::new()),
				last_id: Cell::new(0),
			}),
		}
	}

	fn next_id(&self) -> u64 {
		let id = self.inner.last_id.get() + 1;
		self.inner.last_id.set(id);
		id
	}

	/// Sends a request and calls `done` with the body of its answer.
	pub fn send(&self, method: Method, path: &str, body: Option<String>, done: impl FnOnce(Answer<String>) + 'static) {
		let id = self.next_id();
		self.inner.waiting.borrow_mut().insert(id, Waiting::Request(Box::new(done)));
		if self.inner.commands.send(Command::Request { id, method, path: path.to_owned(), body }).is_err() {
			self.fail(id, "the connection to the server is gone".to_owned());
		}
	}

	pub fn get<T: DeserializeOwned + 'static>(&self, path: &str, done: impl FnOnce(Answer<T>) + 'static) {
		self.send(Method::Get, path, None, move |result| done(read(result)));
	}

	pub fn post<T: DeserializeOwned + 'static>(&self, path: &str, body: &impl Serialize, done: impl FnOnce(Answer<T>) + 'static) {
		match serde_json::to_string(body) {
			Ok(body) => self.send(Method::Post, path, Some(body), move |result| done(read(result))),
			Err(error) => done(Err(format!("the request cannot be written: {error}"))),
		}
	}

	/// A request that changes something and carries nothing.
	pub fn post_empty<T: DeserializeOwned + 'static>(&self, path: &str, done: impl FnOnce(Answer<T>) + 'static) {
		self.send(Method::Post, path, None, move |result| done(read(result)));
	}

	/// Follows a stream: `on_frame` for every frame it sends, `on_end` once when it is over, with why
	/// when it broke. `inclusive` is how the route counts what `since` names.
	pub fn stream(
		&self,
		path: &str,
		since: u64,
		inclusive: bool,
		on_frame: impl FnMut(i64, &str, &str) + 'static,
		on_end: impl FnOnce(Option<String>) + 'static,
	) -> u64 {
		let id = self.next_id();
		self.inner
			.waiting
			.borrow_mut()
			.insert(id, Waiting::Stream { frame: Some(Box::new(on_frame)), ended: Some(Box::new(on_end)) });
		if self.inner.commands.send(Command::Stream { id, path: path.to_owned(), since, inclusive }).is_err() {
			self.fail(id, "the connection to the server is gone".to_owned());
		}
		id
	}

	/// Stops following a stream. Its callbacks are dropped without being called.
	pub fn cancel(&self, id: u64) {
		self.inner.waiting.borrow_mut().remove(&id);
		let _ = self.inner.commands.send(Command::Cancel { id });
	}

	/// Hands every event that arrived to the callback that waits for it. Call it on the thread of the
	/// UI, as often as it takes; a callback may ask for more.
	pub fn drain(&self) {
		let mut events = match self.inner.events.try_borrow_mut() {
			Ok(events) => events,
			Err(_) => return,
		};
		while let Ok(event) = events.try_recv() {
			self.dispatch(event);
		}
	}

	fn dispatch(&self, event: Event) {
		match event {
			Event::Response { id, result } => {
				let waiting = self.inner.waiting.borrow_mut().remove(&id);
				if let Some(Waiting::Request(done)) = waiting {
					done(result);
				}
			}
			Event::Frame { id, seq, event, data } => {
				// The callback is taken out of the map first, so that it may start or stop a stream.
				let frame = match self.inner.waiting.borrow_mut().get_mut(&id) {
					Some(Waiting::Stream { frame, .. }) => frame.take(),
					_ => None,
				};
				if let Some(mut on_frame) = frame {
					on_frame(seq, &event, &data);
					if let Some(Waiting::Stream { frame: slot, .. }) = self.inner.waiting.borrow_mut().get_mut(&id) {
						*slot = Some(on_frame);
					}
				}
			}
			Event::StreamEnded { id, error } => {
				let waiting = self.inner.waiting.borrow_mut().remove(&id);
				if let Some(Waiting::Stream { ended: Some(ended), .. }) = waiting {
					ended(error);
				}
			}
		}
	}

	/// Tells whoever waits for `id` that nothing will come.
	fn fail(&self, id: u64, message: String) {
		let waiting = self.inner.waiting.borrow_mut().remove(&id);
		match waiting {
			Some(Waiting::Request(done)) => done(Err(message)),
			Some(Waiting::Stream { ended: Some(ended), .. }) => ended(Some(message)),
			_ => {}
		}
	}
}

fn read<T: DeserializeOwned>(result: Answer<String>) -> Answer<T> {
	let text = result?;
	serde_json::from_str(&text).map_err(|error| format!("the answer of the server is not what it should be: {error}"))
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::api::model::{RunStarted, RunSummary, StartRun};
	use crate::api::testing::{path_of, response, serve};
	use std::time::{Duration, Instant};

	/// Drains until `done` holds, and gives up rather than hang.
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
	fn answers_a_request_with_what_it_read() {
		let (url, _) = serve(|_| {
			response(
				"200 OK",
				"application/json",
				r#"[{"id":"r1","prompt":"hi","status":"done","startedAt":1,"firstSeq":1,"lastSeq":2}]"#,
			)
		});
		let client = Client::connect(&url, None).unwrap();
		let seen = Rc::new(RefCell::new(None));
		let slot = seen.clone();
		client.get::<Vec<RunSummary>>("/api/runs", move |answer| *slot.borrow_mut() = Some(answer));
		until(&client, || seen.borrow().is_some());

		let runs = seen.borrow_mut().take().unwrap().unwrap();
		assert_eq!(runs.len(), 1);
		assert_eq!(runs[0].id, "r1");
	}

	#[test]
	fn tells_why_a_request_was_refused_and_when_an_answer_is_not_one() {
		let (url, _) = serve(|request| {
			if path_of(request) == "/api/runs" {
				response("200 OK", "application/json", r#"{"not":"a list"}"#)
			} else {
				response("404 Not Found", "application/json", r#"{"error":"no route"}"#)
			}
		});
		let client = Client::connect(&url, None).unwrap();
		let refused = Rc::new(RefCell::new(None));
		let slot = refused.clone();
		client.get::<Vec<RunSummary>>("/api/nope", move |answer| *slot.borrow_mut() = Some(answer));
		until(&client, || refused.borrow().is_some());
		assert_eq!(refused.borrow_mut().take().unwrap(), Err("404 no route".to_owned()));

		let broken = Rc::new(RefCell::new(None));
		let slot = broken.clone();
		client.get::<Vec<RunSummary>>("/api/runs", move |answer| *slot.borrow_mut() = Some(answer));
		until(&client, || broken.borrow().is_some());
		let answer = broken.borrow_mut().take().unwrap().unwrap_err();
		assert!(answer.starts_with("the answer of the server is not what it should be"), "{answer}");
	}

	#[test]
	fn sends_the_body_of_a_request() {
		let (url, asked) = serve(|_| response("201 Created", "application/json", r#"{"runId":"r1"}"#));
		let client = Client::connect(&url, None).unwrap();
		let seen = Rc::new(RefCell::new(None));
		let slot = seen.clone();
		client.post::<RunStarted>("/api/runs", &StartRun { prompt: "hi".to_owned(), ..StartRun::default() }, move |answer| {
			*slot.borrow_mut() = Some(answer)
		});
		until(&client, || seen.borrow().is_some());

		assert_eq!(seen.borrow_mut().take().unwrap().unwrap().run_id, "r1");
		let asked = asked.lock().unwrap();
		assert!(asked[0].starts_with("POST /api/runs "), "{}", asked[0]);
		assert!(asked[0].ends_with(r#"{"prompt":"hi"}"#), "{}", asked[0]);
	}

	#[test]
	fn hands_the_frames_of_a_stream_to_its_callbacks() {
		let (url, _) = serve(|_| {
			response(
				"200 OK",
				"text/event-stream",
				"id: 1\nevent: text\ndata: {\"delta\":\"hi\"}\n\nid: 2\nevent: end\ndata: {\"status\":\"done\"}\n\n",
			)
		});
		let client = Client::connect(&url, None).unwrap();
		let frames = Rc::new(RefCell::new(Vec::new()));
		let ended = Rc::new(RefCell::new(None));
		let seen = frames.clone();
		let over = ended.clone();
		client.stream(
			"/api/runs/r1/stream",
			0,
			false,
			move |seq, event, data| seen.borrow_mut().push((seq, event.to_owned(), data.to_owned())),
			move |error| *over.borrow_mut() = Some(error),
		);
		until(&client, || ended.borrow().is_some());

		assert_eq!(
			*frames.borrow(),
			vec![(1, "text".to_owned(), r#"{"delta":"hi"}"#.to_owned()), (2, "end".to_owned(), r#"{"status":"done"}"#.to_owned())]
		);
		assert_eq!(*ended.borrow(), Some(None));
	}

	#[test]
	fn a_frame_may_ask_for_something_of_its_own() {
		let (url, _) = serve(|request| {
			if path_of(request).starts_with("/api/runs/r1/stream") {
				response("200 OK", "text/event-stream", "id: 1\nevent: text\ndata: {\"delta\":\"hi\"}\n\n")
			} else {
				response("200 OK", "application/json", r#"{"runId":"r2"}"#)
			}
		});
		let client = Client::connect(&url, None).unwrap();
		let started = Rc::new(RefCell::new(None));
		let frames = Rc::new(RefCell::new(0));
		let slot = started.clone();
		let count = frames.clone();
		let inner = client.clone();
		client.stream(
			"/api/runs/r1/stream",
			0,
			false,
			move |_, _, _| {
				*count.borrow_mut() += 1;
				let slot = slot.clone();
				inner.post::<RunStarted>(
					"/api/runs",
					&StartRun { prompt: "next".to_owned(), ..StartRun::default() },
					move |answer| *slot.borrow_mut() = Some(answer),
				);
			},
			|_| {},
		);
		until(&client, || started.borrow().is_some());

		assert_eq!(*frames.borrow(), 1);
		assert_eq!(started.borrow_mut().take().unwrap().unwrap().run_id, "r2");
	}

	#[test]
	fn says_nothing_about_a_stream_that_was_cancelled() {
		let (url, _) = serve(|_| response("200 OK", "text/event-stream", "id: 1\nevent: text\ndata: {}\n\n"));
		let client = Client::connect(&url, None).unwrap();
		let called = Rc::new(RefCell::new(false));
		let seen_frame = called.clone();
		let seen_end = called.clone();
		let id = client.stream(
			"/api/runs/r1/stream",
			0,
			false,
			move |_, _, _| *seen_frame.borrow_mut() = true,
			move |_| *seen_end.borrow_mut() = true,
		);
		client.cancel(id);

		let start = Instant::now();
		while start.elapsed() < Duration::from_millis(200) {
			client.drain();
			std::thread::sleep(Duration::from_millis(5));
		}
		assert!(!*called.borrow(), "a cancelled stream must stay silent");
	}

	#[test]
	fn refuses_an_address_that_is_not_one() {
		assert!(Client::connect("127.0.0.1:8788", None).is_err());
		assert!(Client::connect("", None).is_err());
	}
}
