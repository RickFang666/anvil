//! The control API of `anvil ui`, as the client speaks it: what it sends and takes, the transport
//! that carries it without holding the thread of the UI, and the client that drives both.

pub mod client;
pub mod endpoints;
pub mod model;
pub mod sse;
pub mod transport;

#[cfg(test)]
mod testing;

pub use client::{Answer, Client};
