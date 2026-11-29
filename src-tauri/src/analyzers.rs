//! Captures from logic analyzers: FX2 boards with fx2lafw, SUMP analyzers on
//! serial ports, the Pico with LogicAnalyzer's firmware, and everything
//! sigrok-cli supports, when it is installed. Each runs
//! on a thread of its own, tells the window how it goes, and, once done, is kept
//! as any capture is, for the waveforms and the decoders.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use signima_core::trigger::Trigger;
use signima_core::{fx2, pico, sigrok, sump};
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
    /// While it runs: the capture as it grows, to draw it as it comes. A SUMP analyzer's comes all at the end.
    #[serde(skip_serializing_if = "Option::is_none")]
    live: Option<CaptureInfo>,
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

/// An analyzer to offer: an FX2 board found, a serial port a SUMP analyzer may be on, or a device sigrok-cli found.
#[derive(Clone, Serialize)]
pub struct Analyzer {
    id: String,
    name: String,
    /// "fx2", "sump", "pico" or "sigrok".
    kind: &'static str,
    wide: bool,
    /// A sigrok-cli device's logic channels, by name.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    channels: Vec<String>,
    /// A sigrok-cli device's analog channels, by name.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    analog: Vec<String>,
    /// The rates a sigrok-cli device takes.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    rates: Vec<u64>,
}

/// Whether sigrok-cli is installed, where, and which version.
#[derive(Clone, Serialize)]
pub struct SigrokCli {
    path: String,
    version: String,
}

/// sigrok-cli, when it is installed and answers as sigrok-cli.
#[tauri::command]
pub async fn sigrok_cli() -> Option<SigrokCli> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = sigrok::find()?;
        let version = sigrok::version(&path).ok()?;
        Some(SigrokCli {
            path: path.display().to_string(),
            version,
        })
    })
    .await
    .ok()
    .flatten()
}

/// The FX2 boards plugged in, every serial port, as a place a SUMP analyzer may be, the Picos with LogicAnalyzer's
/// firmware, by the USB ID it gives them, and what sigrok-cli finds. Nothing is sent to a port until a capture on it
/// is run. sigrok-cli's own fx2lafw boards are left out when sigNIMA's driver found them already.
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
                channels: Vec::new(),
                analog: Vec::new(),
                rates: Vec::new(),
            })
            .collect();
        let boards = !out.is_empty();
        for port in serialport::available_ports().unwrap_or_default() {
            if let serialport::SerialPortType::UsbPort(usb) = &port.port_type
                && usb.vid == pico::VID
                && usb.pid == pico::PID
            {
                out.push(Analyzer {
                    id: format!("pico:{}", port.port_name),
                    name: format!("Pico on {} (LogicAnalyzer)", port.port_name),
                    kind: "pico",
                    wide: true,
                    channels: Vec::new(),
                    analog: Vec::new(),
                    rates: Vec::new(),
                });
                continue;
            }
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
                channels: Vec::new(),
                analog: Vec::new(),
                rates: Vec::new(),
            });
        }
        if let Some(cli) = sigrok::find() {
            // A scan that fails leaves the others: sigrok-cli is only one way among three.
            for device in sigrok::scan(&cli).unwrap_or_default() {
                if boards && device.driver() == "fx2lafw" {
                    continue;
                }
                out.push(Analyzer {
                    id: format!("sigrok:{}", device.spec),
                    name: format!("{}, through sigrok-cli", device.name),
                    kind: "sigrok",
                    wide: device.channels.len() > 8,
                    channels: device.channels,
                    analog: device.analog,
                    rates: device.rates,
                });
            }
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
    } else if kind == "pico" {
        pico::RATES.to_vec()
    } else {
        fx2::RATES.to_vec()
    }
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
    trigger: Option<Trigger>,
    names: Option<Vec<String>>,
    analog: Option<Vec<String>>,
) -> Result<(), String> {
    let analog = analog.unwrap_or_default();
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut all = running.0.lock().unwrap_or_else(PoisonError::into_inner);
        if all.contains_key(&tab) {
            return Err("this tab is capturing already".into());
        }
        all.insert(tab, stop.clone());
    }
    let firmware = firmware_folder(&app);
    // FX2 boards and sigrok-cli send their samples as they take them: the capture is kept from its start,
    // growing, and drawn as it comes. A SUMP analyzer and a Pico send theirs at the end.
    // With analog channels, sigrok-cli writes a file, read at the end: nothing shows while it runs.
    let at_the_end = device.starts_with("sump:") || device.starts_with("pico:");
    let live = (!at_the_end && analog.is_empty()).then(|| {
        let shown = match &names {
            Some(names) if device.starts_with("sigrok:") => names.clone(),
            _ => (0..channels).map(|index| format!("D{index}")).collect(),
        };
        app.state::<Captures>().live(rate, shown)
    });
    std::thread::spawn(move || {
        let live_info = live.as_ref().map(|(info, _)| info.clone());
        let live_capture = live.as_ref().map(|(_, capture)| capture.as_ref());
        let tell = |progress: &fx2::Progress| {
            let _ = app.emit(
                "capture-progress",
                Report {
                    tab,
                    progress: progress.clone(),
                    info: None,
                    live: live_info.clone(),
                    problem: None,
                    done: false,
                },
            );
        };
        let sump_port = device.strip_prefix("sump:").map(str::to_string);
        let sigrok_device = device.strip_prefix("sigrok:").map(str::to_string);
        let pico_port = device.strip_prefix("pico:").map(str::to_string);
        let result = if let Some(port) = pico_port {
            serialport::new(&port, 115_200)
                .timeout(std::time::Duration::from_millis(100))
                .open()
                .map_err(|error| format!("could not open {port}: {error}"))
                .and_then(|mut port| {
                    // Its USB serial port sends nothing until the computer says it is there.
                    let _ = port.write_data_terminal_ready(true);
                    let _ = port.write_request_to_send(true);
                    let setup = pico::Setup {
                        rate,
                        samples,
                        channels,
                        trigger: trigger.clone(),
                    };
                    pico::capture(&mut port, &setup, &stop, &tell)
                })
        } else {
            match (sump_port, sigrok_device) {
                (_, Some(spec)) => match sigrok::find() {
                    Some(cli) => sigrok::capture(
                        &cli,
                        &sigrok::Setup {
                            device: spec,
                            rate,
                            samples,
                            channels: names.unwrap_or_default(),
                            analog,
                            trigger: trigger.clone(),
                        },
                        &stop,
                        &tell,
                        live_capture,
                    ),
                    None => Err("sigrok-cli is not installed, or not where sigNIMA looks".into()),
                },
                (Some(port), None) => serialport::new(&port, baud.unwrap_or(115_200))
                    .timeout(std::time::Duration::from_millis(100))
                    .open()
                    .map_err(|error| format!("could not open {port}: {error}"))
                    .and_then(|mut port| {
                        let setup = sump::Setup {
                            rate,
                            samples,
                            trigger: trigger.clone(),
                        };
                        sump::capture(&mut port, &setup, &stop, &tell)
                    }),
                (None, None) => {
                    let setup = fx2::Setup {
                        device,
                        rate,
                        samples,
                        channels,
                        firmware,
                        trigger: trigger.clone(),
                    };
                    fx2::capture(&setup, &stop, &tell, live_capture)
                }
            }
        };
        let captures = app.state::<Captures>();
        let report = match result {
            Ok((capture, progress)) => Report {
                tab,
                progress,
                // The capture takes its live copy's place, under its id, so the tab goes on showing it.
                info: Some(match &live_info {
                    Some(info) => captures.replace(info.id(), capture),
                    None => captures.keep(capture),
                }),
                live: None,
                problem: None,
                done: true,
            },
            Err(problem) => {
                if let Some(info) = &live_info {
                    captures.forget(info.id());
                }
                Report {
                    tab,
                    progress: fx2::Progress::default(),
                    info: None,
                    live: None,
                    problem: Some(problem),
                    done: true,
                }
            }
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
