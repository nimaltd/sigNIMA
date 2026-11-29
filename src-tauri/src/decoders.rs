//! The decoders folder, `Documents/sigNIMA/decoders`: made on first start, its
//! files read for the UI, and watched, so a decoder saved there shows at once.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

/// What a new decoder starts from: JavaScript, or a packet description.
const TEMPLATE: &str = include_str!("decoder_template.js");
const PACKET_TEMPLATE: &str = include_str!("packet_template.yaml");

/// The files the folder's decoders are in: JavaScript, and packet descriptions in YAML or JSON.
const EXTENSIONS: [&str; 4] = ["js", "yaml", "yml", "json"];

/// The largest decoder file read: anything bigger is not a decoder.
const LARGEST: u64 = 1024 * 1024;

pub struct DecodersFolder {
    path: PathBuf,
    /// Kept for as long as the app runs: dropping it stops the watching.
    _watcher: Mutex<Option<RecommendedWatcher>>,
}

/// A folder of sigNIMA's in the user's Documents, outside the app: installing, updating or taking the app out
/// never touches it. Documents itself, or ~/Documents where the OS names none, as on some Linux setups.
pub fn documents_folder(app: &AppHandle, name: &str) -> PathBuf {
    app.path()
        .document_dir()
        .or_else(|_| app.path().home_dir().map(|home| home.join("Documents")))
        .map(|documents| documents.join("sigNIMA").join(name))
        .or_else(|_| app.path().app_config_dir().map(|config| config.join(name)))
        .unwrap_or_else(|_| PathBuf::from(name))
}

impl DecodersFolder {
    /// Makes the folder when it is missing, and watches it: every change tells the UI, which reads it again.
    pub fn new(app: &AppHandle) -> Self {
        let path = documents_folder(app, "decoders");
        let _ = fs::create_dir_all(&path);
        let handle = app.clone();
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if event.is_ok() {
                let _ = handle.emit("decoders-changed", ());
            }
        })
        .ok()
        .and_then(|mut watcher| {
            watcher
                .watch(&path, RecursiveMode::NonRecursive)
                .ok()
                .map(|()| watcher)
        });
        Self {
            path,
            _watcher: Mutex::new(watcher),
        }
    }
}

/// A decoder file and what it holds.
#[derive(Serialize)]
pub struct DecoderFile {
    file: String,
    path: String,
    text: String,
}

impl DecoderFile {
    pub fn new(file: String, path: &std::path::Path, text: String) -> Self {
        Self {
            file,
            path: path.to_string_lossy().into_owned(),
            text,
        }
    }
}

#[tauri::command]
pub fn decoders_folder(folder: State<DecodersFolder>) -> String {
    folder.path.to_string_lossy().into_owned()
}

/// The decoders in the folder, by name.
#[tauri::command]
pub fn decoders_list(folder: State<DecodersFolder>) -> Result<Vec<DecoderFile>, String> {
    let entries = fs::read_dir(&folder.path)
        .map_err(|error| format!("could not read {}: {error}", folder.path.display()))?;
    let mut files: Vec<DecoderFile> = entries
        .flatten()
        .filter(|entry| {
            let path = entry.path();
            path.extension().is_some_and(|extension| {
                EXTENSIONS
                    .iter()
                    .any(|known| extension.eq_ignore_ascii_case(known))
            }) && entry
                .metadata()
                .is_ok_and(|meta| meta.is_file() && meta.len() <= LARGEST)
        })
        .filter_map(|entry| {
            let path = entry.path();
            Some(DecoderFile {
                file: entry.file_name().to_string_lossy().into_owned(),
                text: fs::read_to_string(&path).ok()?,
                path: path.to_string_lossy().into_owned(),
            })
        })
        .collect();
    files.sort_by_key(|file| file.file.to_lowercase());
    Ok(files)
}

/// Opens the folder in the OS's file manager.
#[tauri::command]
pub fn decoders_open_folder(app: AppHandle, folder: State<DecodersFolder>) -> Result<(), String> {
    app.opener()
        .open_path(folder.path.to_string_lossy(), None::<&str>)
        .map_err(|error| error.to_string())
}

/// Writes a new decoder to start from, under a name not taken, and shows it in
/// the file manager: JavaScript, or with `packet`, a packet description in
/// YAML. Not opened itself: Windows runs a `.js` file it is asked to open,
/// rather than showing it.
#[tauri::command]
pub fn decoders_new(
    app: AppHandle,
    folder: State<DecodersFolder>,
    packet: Option<bool>,
) -> Result<String, String> {
    let (stem, extension, template) = if packet.unwrap_or(false) {
        ("my-packet", "yaml", PACKET_TEMPLATE)
    } else {
        ("my-decoder", "js", TEMPLATE)
    };
    let (name, path) = (1..1000)
        .map(|number| {
            let name = if number == 1 {
                stem.to_string()
            } else {
                format!("{stem}-{number}")
            };
            let path = folder.path.join(format!("{name}.{extension}"));
            (name, path)
        })
        .find(|(_, path)| !path.exists())
        .ok_or(format!("there are too many {stem} files already"))?;
    fs::write(&path, template.replace("NAME", &name))
        .map_err(|error| format!("could not write {}: {error}", path.display()))?;
    let _ = app.opener().reveal_item_in_dir(&path);
    Ok(path.to_string_lossy().into_owned())
}
