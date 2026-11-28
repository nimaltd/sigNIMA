//! Captures from logic analyzers: FX2 boards with fx2lafw, and SUMP analyzers on
//! serial ports. Each runs
//! on a thread of its own, tells the window how it goes, and, once done, is kept
//! as any capture is, for the waveforms and the decoders.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use signima_core::{fx2, sump};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::captures::{CaptureInfo, Captures};

/// The captures running, by the window's tab, each with the flag that stops it.
#[derive(Default)]
pub struct Running(Mutex<HashMap<u32, Arc<AtomicBool>>>);

/// How a capture of a tab is going, or how it ended.
#[derive(Clone, Serialize)]
struct Report {
    tab: u32,
    progress: fx2::Progress,
    /// Once it is done: the capture, kept.
    #[serde(skip_serializing_if = "Option::is_none")]
    info: Option<CaptureInfo>,
    /// Why it failed, if it did.
    #[serde(skip_serializing_if = "Option::is_none")]
    problem: Option<String>,
    done: bool,
}

/// Where the fx2lafw files are: beside the app once installed, or in the sources while it is built.
fn firmware_folder(app: &AppHandle) -> PathBuf {
    let installed = app
        .path()
        .resource_dir()
        .map(|folder| folder.join("fx2lafw"));
    match installed {
        Ok(folder) if folder.join("fx2lafw-saleae-logic.fw").is_file() => folder,
        _ => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../firmware/fx2lafw"),
    }
}

/// An analyzer to offer: an FX2 board found, or a serial port a SUMP analyzer may be on.
#[derive(Clone, Serialize)]
pub struct Analyzer {
    id: String,
    name: String,
    /// "fx2" or "sump".
    kind: &'static str,
    wide: bool,
}

/// The FX2 boards plugged in, and every serial port, as a place a SUMP analyzer may be. Nothing is sent to a
/// port until a capture on it is run.
#[tauri::command]
pub async fn analyzers_scan() -> Result<Vec<Analyzer>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut out: Vec<Analyzer> = fx2::scan()?
            .into_iter()
            .map(|found| Analyzer {
                id: found.id,
                name: found.name,
                kind: "fx2",
                wide: found.wide,
            })
            .collect();
        for port in serialport::available_ports().unwrap_or_default() {
            // Windows names the port in the product too: "STLink Virtual COM Port (COM6)".
            let about = match &port.port_type {
                serialport::SerialPortType::UsbPort(usb) => usb.product.as_ref().map(|product| {
                    product
                        .trim_end_matches(&format!(" ({})", port.port_name))
                        .to_string()
                }),
                _ => None,
            };
            out.push(Analyzer {
                id: format!("sump:{}", port.port_name),
                name: match about {
                    Some(product) => format!("SUMP on {} ({product})", port.port_name),
                    None => format!("SUMP on {}", port.port_name),
                },
                kind: "sump",
                wide: false,
            });
        }
        Ok(out)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The sample rates an analyzer of a kind can take.
#[tauri::command]
pub fn analyzers_rates(kind: String) -> Vec<u64> {
    if kind == "sump" {
        sump::RATES.to_vec()
    } else {
        fx2::RATES.to_vec()
    }
}

/// A SUMP trigger, as the window says it: a channel and the level that starts the capture.
#[derive(Clone, Copy, serde::Deserialize)]
pub struct TriggerArg {
    channel: u8,
    high: bool,
}

/// Starts a capture for a tab; its reports come as "capture-progress" events.
#[tauri::command]
#[allow(clippy::too_many_arguments, reason = "each is a key the window sends")]
pub fn capture_start(
    app: AppHandle,
    running: State<Running>,
    tab: u32,
    device: String,
    rate: u64,
    samples: u64,
    channels: usize,
    baud: Option<u32>,
    trigger: Option<TriggerArg>,
) -> Result<(), String> {
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut all = running.0.lock().unwrap_or_else(PoisonError::into_inner);
        if all.contains_key(&tab) {
            return Err("this tab is capturing already".into());
        }
        all.insert(tab, stop.clone());
    }
    let firmware = firmware_folder(&app);
    std::thread::spawn(move || {
        let tell = |progress: &fx2::Progress| {
            let _ = app.emit(
                "capture-progress",
                Report {
                    tab,
                    progress: progress.clone(),
                    info: None,
                    problem: None,
                    done: false,
                },
            );
        };
        let result = match device.strip_prefix("sump:") {
            Some(port) => serialport::new(port, baud.unwrap_or(115_200))
                .timeout(std::time::Duration::from_millis(100))
                .open()
                .map_err(|error| format!("could not open {port}: {error}"))
                .and_then(|mut port| {
                    let setup = sump::Setup {
                        rate,
                        samples,
                        trigger: trigger.map(|trigger| sump::Trigger {
                            channel: trigger.channel,
                            high: trigger.high,
                        }),
                    };
                    sump::capture(&mut port, &setup, &stop, &tell)
                }),
            None => {
                let setup = fx2::Setup {
                    device,
                    rate,
                    samples,
                    channels,
                    firmware,
                };
                fx2::capture(&setup, &stop, &tell)
            }
        };
        let report = match result {
            Ok((capture, progress)) => Report {
                tab,
                progress,
                info: Some(app.state::<Captures>().keep(capture)),
                problem: None,
                done: true,
            },
            Err(problem) => Report {
                tab,
                progress: fx2::Progress::default(),
                info: None,
                problem: Some(problem),
                done: true,
            },
        };
        app.state::<Running>()
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&tab);
        let _ = app.emit("capture-progress", report);
    });
    Ok(())
}

/// Stops a tab's capture: what came so far is kept.
#[tauri::command]
pub fn capture_stop(running: State<Running>, tab: u32) {
    if let Some(stop) = running
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(&tab)
    {
        stop.store(true, Ordering::Relaxed);
    }
}
