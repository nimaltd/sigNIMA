//! The captures open in tabs, kept here in Rust: the UI asks for what to draw,
//! a pixel column at a time, and never holds the samples itself.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use signima_core::capture::{Capture, ChannelView, Measure};
use signima_core::files;
use tauri::State;

#[derive(Default)]
pub struct Captures {
    next: AtomicU32,
    open: Mutex<HashMap<u32, Arc<Capture>>>,
}

impl Captures {
    fn get(&self, id: u32) -> Result<Arc<Capture>, String> {
        self.open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&id)
            .cloned()
            .ok_or_else(|| "this capture is closed".to_string())
    }
}

/// What a tab needs to know of a capture it opened.
#[derive(Serialize)]
pub struct CaptureInfo {
    id: u32,
    sample_rate: u64,
    samples: u64,
    channels: Vec<String>,
    /// Every channel's edges, together.
    edges: u64,
}

/// Opens a capture file, away from the window, and keeps it.
#[tauri::command]
pub async fn capture_open(
    path: String,
    captures: State<'_, Captures>,
) -> Result<CaptureInfo, String> {
    let capture = tauri::async_runtime::spawn_blocking(move || files::open(&PathBuf::from(path)))
        .await
        .map_err(|error| error.to_string())??;
    let id = captures.next.fetch_add(1, Ordering::Relaxed) + 1;
    let info = CaptureInfo {
        id,
        sample_rate: capture.sample_rate,
        samples: capture.samples,
        channels: capture
            .channels
            .iter()
            .map(|channel| channel.name.clone())
            .collect(),
        edges: capture
            .channels
            .iter()
            .map(|channel| channel.edges.len() as u64)
            .sum(),
    };
    captures
        .open
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(id, Arc::new(capture));
    Ok(info)
}

/// What every channel shows from sample `from` to sample `to`, `pixels` wide.
#[tauri::command]
pub async fn capture_view(
    id: u32,
    from: f64,
    to: f64,
    pixels: usize,
    captures: State<'_, Captures>,
) -> Result<Vec<ChannelView>, String> {
    Ok(captures.get(id)?.view(from, to, pixels.min(16_384)))
}

/// The pulse at a sample of a channel, and its period.
#[tauri::command]
pub async fn capture_measure(
    id: u32,
    channel: usize,
    at: u64,
    captures: State<'_, Captures>,
) -> Result<Option<Measure>, String> {
    let capture = captures.get(id)?;
    Ok(capture
        .channels
        .get(channel)
        .and_then(|channel| channel.measure(at)))
}

/// How many edges a channel has from sample `from` to sample `to`.
#[tauri::command]
pub async fn capture_count(
    id: u32,
    channel: usize,
    from: u64,
    to: u64,
    captures: State<'_, Captures>,
) -> Result<usize, String> {
    let capture = captures.get(id)?;
    Ok(capture.channels.get(channel).map_or(0, |channel| {
        channel.edges_in(from.min(to), from.max(to)).len()
    }))
}

/// Writes a capture to a file, away from the window: `.sr`, `.vcd` or `.csv`.
#[tauri::command]
pub async fn capture_save(
    id: u32,
    path: String,
    captures: State<'_, Captures>,
) -> Result<(), String> {
    let capture = captures.get(id)?;
    tauri::async_runtime::spawn_blocking(move || files::save(&capture, &PathBuf::from(path)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn capture_close(id: u32, captures: State<Captures>) {
    captures
        .open
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(&id);
}
