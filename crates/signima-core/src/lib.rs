//! Everything in sigNIMA that does not draw on the screen.
//!
//! The devices, capture files, sample data, config and decoders' data live
//! here, apart from the window, so they can be tested on their own.

pub mod analog;
pub mod capture;
pub mod files;
pub mod fx2;
pub mod pico;
pub mod settings;
pub mod sigrok;
pub mod sump;
mod tomlfile;
pub mod trigger;
pub mod workspace;

/// The version of sigNIMA, from the workspace's `Cargo.toml`.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
