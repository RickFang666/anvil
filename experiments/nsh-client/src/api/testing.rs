//! A server for the tests of the client: it answers every request with what a closure makes of it and
//! keeps what it was asked, so a test can read back the path, the headers and the body it sent.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

/// One answer, with a body of the length it says it has.
pub fn response(status: &str, content_type: &str, body: &str) -> Vec<u8> {
	format!(
		"HTTP/1.1 {status}\r\ncontent-type: {content_type}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
		body.len()
	)
	.into_bytes()
}

/// What a request asked for: its headers, and the body it carried.
pub fn read_request(stream: &mut TcpStream) -> String {
	let mut buffer = Vec::new();
	let mut byte = [0_u8; 1];
	while stream.read(&mut byte).unwrap_or(0) == 1 {
		buffer.push(byte[0]);
		if buffer.ends_with(b"\r\n\r\n") {
			break;
		}
	}
	let headers = String::from_utf8_lossy(&buffer).into_owned();
	let length = headers
		.lines()
		.find_map(|line| {
			let (name, value) = line.split_once(':')?;
			if name.eq_ignore_ascii_case("content-length") { value.trim().parse::<usize>().ok() } else { None }
		})
		.unwrap_or(0);
	let mut body = vec![0_u8; length];
	if length > 0 {
		let _ = stream.read_exact(&mut body);
	}
	format!("{headers}{}", String::from_utf8_lossy(&body))
}

/// Answers every request with `answer`, and hands back the address and what was asked.
pub fn serve(answer: impl Fn(&str) -> Vec<u8> + Send + Sync + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
	let listener = TcpListener::bind("127.0.0.1:0").unwrap();
	let url = format!("http://{}", listener.local_addr().unwrap());
	let asked = Arc::new(Mutex::new(Vec::new()));
	let seen = asked.clone();
	std::thread::spawn(move || {
		for stream in listener.incoming() {
			let Ok(mut stream) = stream else { continue };
			let request = read_request(&mut stream);
			seen.lock().unwrap().push(request.clone());
			let _ = stream.write_all(&answer(&request));
			let _ = stream.flush();
		}
	});
	(url, asked)
}

/// The path of a request, with its query.
pub fn path_of(request: &str) -> String {
	request.lines().next().unwrap_or_default().split_whitespace().nth(1).unwrap_or_default().to_owned()
}
