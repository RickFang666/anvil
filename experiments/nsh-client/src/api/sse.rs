//! Server-sent events as they arrive: the parser turns the text of a stream into whole frames and
//! keeps what a chunk cut in half until the rest of it comes.

/// One event of a stream: the id the server gave it (`-1` when it gave none), its name and its data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseFrame {
	pub id: i64,
	pub event: String,
	pub data: String,
}

/// Reads a stream chunk by chunk.
#[derive(Debug, Default)]
pub struct SseParser {
	rest: String,
	id: Option<i64>,
	event: Option<String>,
	data: Vec<String>,
}

impl SseParser {
	pub fn new() -> Self {
		Self::default()
	}

	/// Feeds the next piece of the stream and answers the frames it completed.
	pub fn push(&mut self, chunk: &str) -> Vec<SseFrame> {
		self.rest.push_str(chunk);
		let mut frames = Vec::new();
		while let Some(end) = self.rest.find('\n') {
			let mut line = self.rest[..end].to_owned();
			self.rest.drain(..=end);
			if line.ends_with('\r') {
				line.pop();
			}
			if line.is_empty() {
				if let Some(frame) = self.take() {
					frames.push(frame);
				}
				continue;
			}
			// A line that starts with a colon is a comment: the heartbeat of a stream that is idle.
			if line.starts_with(':') {
				continue;
			}
			let (field, value) = match line.split_once(':') {
				Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
				None => (line.as_str(), ""),
			};
			match field {
				"data" => self.data.push(value.to_owned()),
				"event" => self.event = Some(value.to_owned()),
				"id" => self.id = value.parse::<i64>().ok(),
				_ => {}
			}
		}
		frames
	}

	/// Whether a frame is still half read.
	pub fn is_partial(&self) -> bool {
		!self.rest.is_empty() || !self.data.is_empty()
	}

	/// Ends the frame the last blank line opened, when it carries data.
	fn take(&mut self) -> Option<SseFrame> {
		let frame = if self.data.is_empty() {
			None
		} else {
			Some(SseFrame {
				id: self.id.take().unwrap_or(-1),
				event: self.event.take().unwrap_or_else(|| "message".to_owned()),
				data: self.data.join("\n"),
			})
		};
		self.id = None;
		self.event = None;
		self.data.clear();
		frame
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn frame(id: i64, event: &str, data: &str) -> SseFrame {
		SseFrame { id, event: event.to_owned(), data: data.to_owned() }
	}

	#[test]
	fn reads_a_frame_the_server_sends_whole() {
		let mut parser = SseParser::new();
		let frames = parser.push("id: 7\nevent: text\ndata: {\"delta\":\"hi\"}\n\n");
		assert_eq!(frames, vec![frame(7, "text", "{\"delta\":\"hi\"}")]);
		assert!(!parser.is_partial());
	}

	#[test]
	fn reads_every_frame_of_one_chunk() {
		let mut parser = SseParser::new();
		let frames = parser.push("id: 1\nevent: a\ndata: 1\n\nid: 2\nevent: b\ndata: 2\n\n");
		assert_eq!(frames, vec![frame(1, "a", "1"), frame(2, "b", "2")]);
	}

	#[test]
	fn keeps_a_frame_a_chunk_cut_in_half() {
		let mut parser = SseParser::new();
		assert_eq!(parser.push("id: 3\nevent: te"), Vec::new());
		assert!(parser.is_partial());
		assert_eq!(parser.push("xt\ndata: {}\n"), Vec::new());
		assert_eq!(parser.push("\n"), vec![frame(3, "text", "{}")]);
		assert!(!parser.is_partial());
	}

	#[test]
	fn skips_a_comment_and_a_frame_without_data() {
		let mut parser = SseParser::new();
		assert_eq!(parser.push(": ping\n\n"), Vec::new());
		assert_eq!(parser.push("id: 4\nevent: end\n\n"), Vec::new());
		assert_eq!(parser.push("data: x\n\n"), vec![frame(-1, "message", "x")]);
	}

	#[test]
	fn joins_data_lines_and_takes_carriage_returns() {
		let mut parser = SseParser::new();
		let frames = parser.push("id: 5\r\nevent: domain\r\ndata: one\r\ndata: two\r\n\r\n");
		assert_eq!(frames, vec![frame(5, "domain", "one\ntwo")]);
	}

	#[test]
	fn reads_an_id_that_is_not_a_number_as_none() {
		let mut parser = SseParser::new();
		assert_eq!(parser.push("id: abc\ndata: x\n\n"), vec![frame(-1, "message", "x")]);
	}

	#[test]
	fn reads_a_value_that_follows_the_colon_at_once() {
		let mut parser = SseParser::new();
		assert_eq!(parser.push("event:tool\ndata:{}\n\n"), vec![frame(-1, "tool", "{}")]);
	}
}
