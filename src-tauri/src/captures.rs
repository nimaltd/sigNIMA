//! The captures open in tabs, kept here in Rust: the UI asks for what to draw,
//! a pixel column at a time, and never holds the samples itself. A capture an
//! analyzer is taking is kept from its start, growing, so it is drawn as it comes.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, PoisonError, RwLock, RwLockReadGuard};

use serde::Serialize;
use signima_core::analog::{AnalogView, Stats};
use signima_core::capture::{Capture, Channel, ChannelView, Measure};
use signima_core::files;
use tauri::State;

#[derive(Default)]
pub struct Captures {
    next: AtomicU32,
    open: Mutex<HashMap<u32, Arc<RwLock<Capture>>>>,
}

/// A capture, read while it may still be growing.
fn read(capture: &RwLock<Capture>) -> RwLockReadGuard<'_, Capture> {
    capture.read().unwrap_or_else(PoisonError::into_inner)
}

impl CaptureInfo {
    pub fn id(&self) -> u32 {
        self.id
    }

    fn of(id: u32, capture: &Capture) -> Self {
        CaptureInfo {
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
            analog: capture
                .analog
                .iter()
                .map(|channel| {
                    let bounds = channel.bounds();
                    AnalogInfo {
                        name: channel.name.clone(),
                        unit: channel.unit.clone(),
                        low: bounds.map(|(low, _)| low),
                        high: bounds.map(|(_, high)| high),
                    }
                })
                .collect(),
        }
    }
}

/// An analog channel, as a tab needs to know it: its name, its unit, and the
/// lowest and highest it goes, for its scale.
#[derive(Clone, Serialize)]
pub struct AnalogInfo {
    name: String,
    unit: String,
    low: Option<f32>,
    high: Option<f32>,
}

impl Captures {
    /// Keeps a capture, from a file or an analyzer, and says what it is.
    pub fn keep(&self, capture: Capture) -> CaptureInfo {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let info = CaptureInfo::of(id, &capture);
        self.open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id, Arc::new(RwLock::new(capture)));
        info
    }

    /// Keeps a capture an analyzer is about to take, empty, for it to fill as the samples come.
    pub fn live(
        &self,
        sample_rate: u64,
        names: Vec<String>,
    ) -> (CaptureInfo, Arc<RwLock<Capture>>) {
        let capture = Capture {
            sample_rate,
            samples: 0,
            channels: names
                .into_iter()
                .map(|name| Channel {
                    name,
                    ..Channel::default()
                })
                .collect(),
            analog: Vec::new(),
        };
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let info = CaptureInfo::of(id, &capture);
        let shared = Arc::new(RwLock::new(capture));
        self.open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id, shared.clone());
        (info, shared)
    }

    /// Puts a capture taken in the place of its live copy, under the same id, and says what it is.
    pub fn replace(&self, id: u32, capture: Capture) -> CaptureInfo {
        let info = CaptureInfo::of(id, &capture);
        self.open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id, Arc::new(RwLock::new(capture)));
        info
    }

    /// Lets a capture go: a live one whose run failed.
    pub fn forget(&self, id: u32) {
        self.open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id);
    }

    fn get(&self, id: u32) -> Result<Arc<RwLock<Capture>>, String> {
        self.open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&id)
            .cloned()
            .ok_or_else(|| "this capture is closed".to_string())
    }
}

/// What a tab needs to know of a capture it opened.
#[derive(Clone, Serialize)]
pub struct CaptureInfo {
    id: u32,
    sample_rate: u64,
    samples: u64,
    channels: Vec<String>,
    /// Every channel's edges, together.
    edges: u64,
    /// The analog channels, after the digital ones.
    analog: Vec<AnalogInfo>,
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
    Ok(captures.keep(capture))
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
    let capture = captures.get(id)?;
    let view = read(&capture).view(from, to, pixels.min(16_384));
    Ok(view)
}

/// What every analog channel shows from sample `from` to sample `to`, `pixels` wide.
#[tauri::command]
pub async fn capture_analog_view(
    id: u32,
    from: f64,
    to: f64,
    pixels: usize,
    captures: State<'_, Captures>,
) -> Result<Vec<AnalogView>, String> {
    let capture = captures.get(id)?;
    let capture = read(&capture);
    let pixels = pixels.min(16_384);
    Ok(capture
        .analog
        .iter()
        .map(|channel| channel.view(from, to, pixels))
        .collect())
}

/// An analog channel's value at a sample, when it has one.
#[tauri::command]
pub async fn capture_analog_value(
    id: u32,
    channel: usize,
    at: u64,
    captures: State<'_, Captures>,
) -> Result<Option<f32>, String> {
    let capture = captures.get(id)?;
    let capture = read(&capture);
    Ok(capture
        .analog
        .get(channel)
        .and_then(|channel| channel.value_at(at)))
}

/// What an analog channel did from sample `from` to sample `to`, away from the
/// window: a long stretch reads every sample in it.
#[tauri::command]
pub async fn capture_analog_stats(
    id: u32,
    channel: usize,
    from: u64,
    to: u64,
    captures: State<'_, Captures>,
) -> Result<Option<Stats>, String> {
    let capture = captures.get(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        read(&capture)
            .analog
            .get(channel)
            .and_then(|channel| channel.stats(from.min(to), from.max(to) + 1))
    })
    .await
    .map_err(|error| error.to_string())
}

/// Makes a digital channel of an analog one, high above `level` and low below
/// it, with `hysteresis` to spare, so decoders read it. It comes after the
/// digital channels, or takes the place of one made of the same analog channel
/// before, and is named for it: "A0 at 1.65 V". Says what the capture is now.
#[tauri::command]
pub async fn capture_threshold(
    id: u32,
    channel: usize,
    level: f32,
    hysteresis: f32,
    captures: State<'_, Captures>,
) -> Result<CaptureInfo, String> {
    let shared = captures.get(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut capture = shared.write().unwrap_or_else(PoisonError::into_inner);
        let analog = capture
            .analog
            .get(channel)
            .ok_or("the capture has no such analog channel")?;
        let unit = if analog.unit.is_empty() {
            String::new()
        } else {
            format!(" {}", analog.unit)
        };
        let made_of = format!("{} at ", analog.name);
        let digital = analog.to_channel(format!("{made_of}{level}{unit}"), level, hysteresis);
        match capture
            .channels
            .iter()
            .position(|known| known.name.starts_with(&made_of))
        {
            Some(place) => capture.channels[place] = digital,
            None => capture.channels.push(digital),
        }
        Ok(CaptureInfo::of(id, &capture))
    })
    .await
    .map_err(|error| error.to_string())?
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
    let capture = read(&capture);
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
    let capture = read(&capture);
    Ok(capture.channels.get(channel).map_or(0, |channel| {
        channel.edges_in(from.min(to), from.max(to)).len()
    }))
}

/// Writes a capture to a file, away from the window: `.sr`, `.vcd` or `.csv`,
/// its channels named as shown, where they were given names.
#[tauri::command]
pub async fn capture_save(
    id: u32,
    path: String,
    names: Option<Vec<String>>,
    captures: State<'_, Captures>,
) -> Result<(), String> {
    let capture = captures.get(id)?;
    let names = names.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        files::save_named(&read(&capture), &names, &PathBuf::from(path))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// A channel's level at sample 0 and its edges, as numbers of 8 bytes, little
/// endian: what a decoder reads, sent as bytes rather than as text.
#[tauri::command]
pub async fn capture_edges(
    id: u32,
    channel: usize,
    captures: State<'_, Captures>,
) -> Result<tauri::ipc::Response, String> {
    let capture = captures.get(id)?;
    let capture = read(&capture);
    let channel = capture
        .channels
        .get(channel)
        .ok_or("the capture has no such channel")?;
    let mut bytes = Vec::with_capacity((channel.edges.len() + 1) * 8);
    bytes.extend_from_slice(&f64::from(u8::from(channel.initial)).to_le_bytes());
    for &edge in &channel.edges {
        bytes.extend_from_slice(&(edge as f64).to_le_bytes());
    }
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn capture_close(id: u32, captures: State<Captures>) {
    captures
        .open
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(&id);
}
