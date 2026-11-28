//! Captures from logic analyzers: FX2 boards with fx2lafw, for now. Each runs
//! on a thread of its own, tells the window how it goes, and, once done, is kept
//! as any capture is, for the waveforms and the decoders.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use signima_core::fx2;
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

#[tauri::command]
pub async fn analyzers_scan() -> Result<Vec<fx2::Found>, String> {
    tauri::async_runtime::spawn_blocking(fx2::scan)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn analyzers_rates() -> Vec<u64> {
    fx2::RATES.to_vec()
}

/// Starts a capture for a tab; its reports come as "capture-progress" events.
#[tauri::command]
pub fn capture_start(
    app: AppHandle,
    running: State<Running>,
    tab: u32,
    device: String,
    rate: u64,
    samples: u64,
    channels: usize,
) -> Result<(), String> {
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut all = running.0.lock().unwrap_or_else(PoisonError::into_inner);
        if all.contains_key(&tab) {
            return Err("this tab is capturing already".into());
        }
        all.insert(tab, stop.clone());
    }
    let setup = fx2::Setup {
        device,
        rate,
        samples,
        channels,
        firmware: firmware_folder(&app),
    };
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
        let report = match fx2::capture(&setup, &stop, &tell) {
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
