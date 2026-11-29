//! The protocols from sigNIMA-addon, kept in `Documents/sigNIMA/addons`, apart
//! from the user's own decoders folder. On start, the copy the installer holds
//! is installed where nothing newer is, unless the user took that protocol out.
//! The UI fetches newer ones from GitHub, checks them, and hands them here.
//!
//! `addons.json` in the folder says which are installed, at which version, and
//! which the user took out.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::decoders::{DecoderFile, documents_folder};

/// The list sigNIMA-addon's `index.json` holds.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Index {
    format: String,
    protocols: Vec<Protocol>,
}

/// A protocol, as `index.json` lists it.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Protocol {
    id: String,
    name: String,
    #[serde(default)]
    description: String,
    version: String,
    /// The lowest sigNIMA it works with.
    signima: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    on: Option<String>,
    /// Where it is in the repository: `protocols/uart/uart.js`.
    file: String,
    sha256: String,
}

/// What is installed: each protocol's version and file, and those the user took out.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
struct Manifest {
    #[serde(default)]
    installed: BTreeMap<String, Installed>,
    #[serde(default)]
    removed: BTreeSet<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Installed {
    version: String,
    file: String,
    sha256: String,
}

pub struct AddonsFolder {
    path: PathBuf,
    /// The copy the installer holds, read once.
    bundled: Option<Index>,
    /// One change at a time to the folder and its manifest.
    lock: Mutex<()>,
}

const MANIFEST: &str = "addons.json";
/// The kinds of file a protocol is.
const EXTENSIONS: [&str; 4] = ["js", "yaml", "yml", "json"];

/// A version as three numbers, to compare: 1.2.3. Anything else is 0.0.0.
pub fn version_of(text: &str) -> (u64, u64, u64) {
    let mut parts = text.trim().split('.').map(|part| part.parse::<u64>().ok());
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(Some(major)), Some(Some(minor)), Some(Some(patch)), None) => (major, minor, patch),
        _ => (0, 0, 0),
    }
}

/// The name a protocol's file has in the folder: its id and its kind, as `uart.js`. None for a name that is not
/// that, so nothing from the index can write outside the folder.
fn file_name(id: &str, file: &str) -> Option<String> {
    let id_ok = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
    let name = file.rsplit('/').next()?;
    let (stem, extension) = name.rsplit_once('.')?;
    (id_ok && stem == id && EXTENSIONS.contains(&extension)).then(|| name.to_string())
}

impl AddonsFolder {
    /// Makes the folder, and installs the installer's copy where nothing newer is there.
    pub fn new(app: &AppHandle) -> Self {
        let path = documents_folder(app, "addons");
        let _ = fs::create_dir_all(&path);
        let bundled = bundled_folder(app).and_then(|folder| {
            let text = fs::read_to_string(folder.join("index.json")).ok()?;
            serde_json::from_str::<Index>(&text)
                .ok()
                .filter(|index| index.format == "sigNIMA addons")
        });
        let folder = Self {
            path,
            bundled,
            lock: Mutex::new(()),
        };
        if let Some(source) = bundled_folder(app) {
            folder.install_bundled(&source, &app.package_info().version.to_string());
        }
        folder
    }

    fn manifest(&self) -> Manifest {
        fs::read_to_string(self.path.join(MANIFEST))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    fn save(&self, manifest: &Manifest) -> Result<(), String> {
        let text = serde_json::to_string_pretty(manifest).map_err(|error| error.to_string())?;
        write(&self.path.join(MANIFEST), text.as_bytes())
    }

    /// Installs each protocol of the installer's copy that this sigNIMA can run, where none is installed, or an
    /// older one is: one the user took out stays out.
    fn install_bundled(&self, source: &Path, app_version: &str) {
        let Some(index) = &self.bundled else { return };
        let _guard = self.lock.lock();
        let mut manifest = self.manifest();
        let mut changed = false;
        for protocol in &index.protocols {
            if manifest.removed.contains(&protocol.id)
                || version_of(&protocol.signima) > version_of(app_version)
            {
                continue;
            }
            let newer = manifest
                .installed
                .get(&protocol.id)
                .is_none_or(|installed| {
                    version_of(&protocol.version) > version_of(&installed.version)
                        || !self.path.join(&installed.file).is_file()
                });
            let Some(name) = file_name(&protocol.id, &protocol.file) else {
                continue;
            };
            if !newer {
                continue;
            }
            let Ok(bytes) = fs::read(source.join(&protocol.file)) else {
                continue;
            };
            if self.put(&mut manifest, protocol, &name, &bytes).is_ok() {
                changed = true;
            }
        }
        if changed {
            let _ = self.save(&manifest);
        }
    }

    /// Writes a protocol's file, takes out the one it had of another kind, and notes it as installed.
    fn put(
        &self,
        manifest: &mut Manifest,
        protocol: &Protocol,
        name: &str,
        bytes: &[u8],
    ) -> Result<(), String> {
        write(&self.path.join(name), bytes)?;
        if let Some(old) = manifest.installed.get(&protocol.id)
            && old.file != name
        {
            let _ = fs::remove_file(self.path.join(&old.file));
        }
        manifest.installed.insert(
            protocol.id.clone(),
            Installed {
                version: protocol.version.clone(),
                file: name.to_string(),
                sha256: protocol.sha256.clone(),
            },
        );
        manifest.removed.remove(&protocol.id);
        Ok(())
    }
}

/// Writes a file whole: to a file beside it first, then in its place.
fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let temporary = path.with_extension("new");
    fs::write(&temporary, bytes)
        .and_then(|()| fs::rename(&temporary, path))
        .map_err(|error| format!("could not write {}: {error}", path.display()))
}

/// Where the installer's copy is: beside the app once installed, or in the sources while it is built.
fn bundled_folder(app: &AppHandle) -> Option<PathBuf> {
    let installed = app
        .path()
        .resource_dir()
        .ok()
        .map(|folder| folder.join("addons"));
    installed
        .filter(|folder| folder.join("index.json").is_file())
        .or_else(|| {
            let built = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../addons");
            built.join("index.json").is_file().then_some(built)
        })
}

/// What the Protocols window shows of what is here: the folder, what is installed and taken out, and the copy
/// the installer holds.
#[derive(Serialize)]
pub struct AddonsState {
    folder: String,
    installed: BTreeMap<String, String>,
    removed: BTreeSet<String>,
    bundled: Vec<Protocol>,
}

#[tauri::command]
pub fn addons_state(folder: State<AddonsFolder>) -> AddonsState {
    let manifest = folder.manifest();
    AddonsState {
        folder: folder.path.to_string_lossy().into_owned(),
        installed: manifest
            .installed
            .into_iter()
            .map(|(id, installed)| (id, installed.version))
            .collect(),
        removed: manifest.removed,
        bundled: folder
            .bundled
            .as_ref()
            .map(|index| index.protocols.clone())
            .unwrap_or_default(),
    }
}

/// The installed protocols' files, for the decoders' catalog.
#[tauri::command]
pub fn addons_files(folder: State<AddonsFolder>) -> Vec<DecoderFile> {
    folder
        .manifest()
        .installed
        .values()
        .filter_map(|installed| {
            let path = folder.path.join(&installed.file);
            let text = fs::read_to_string(&path).ok()?;
            Some(DecoderFile::new(installed.file.clone(), &path, text))
        })
        .collect()
}

/// Installs a protocol the UI fetched and checked against its SHA-256, in place of the one installed.
#[tauri::command]
pub fn addons_install(
    folder: State<AddonsFolder>,
    protocol: Protocol,
    text: String,
) -> Result<(), String> {
    let name = file_name(&protocol.id, &protocol.file)
        .ok_or_else(|| format!("{} is not a protocol's file", protocol.file))?;
    let _guard = folder.lock.lock();
    let mut manifest = folder.manifest();
    folder.put(&mut manifest, &protocol, &name, text.as_bytes())?;
    folder.save(&manifest)
}

/// Takes a protocol out: it stays out, also when the installer's copy has it, until it is installed again.
#[tauri::command]
pub fn addons_remove(folder: State<AddonsFolder>, id: String) -> Result<(), String> {
    let _guard = folder.lock.lock();
    let mut manifest = folder.manifest();
    if let Some(installed) = manifest.installed.remove(&id) {
        let _ = fs::remove_file(folder.path.join(&installed.file));
    }
    manifest.removed.insert(id);
    folder.save(&manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_as_numbers() {
        assert!(version_of("1.10.0") > version_of("1.9.9"));
        assert!(version_of("0.0.1") < version_of("0.1.0"));
        assert_eq!(version_of("1.2"), (0, 0, 0));
        assert_eq!(version_of("1.2.3.4"), (0, 0, 0));
    }

    #[test]
    fn only_a_protocol_s_own_file_name_is_written() {
        assert_eq!(
            file_name("uart", "protocols/uart/uart.js").as_deref(),
            Some("uart.js")
        );
        assert_eq!(
            file_name("modbus-rtu", "protocols/modbus-rtu/modbus-rtu.yaml").as_deref(),
            Some("modbus-rtu.yaml")
        );
        assert_eq!(file_name("uart", "protocols/uart/spi.js"), None);
        assert_eq!(file_name("uart", "protocols/uart/uart.exe"), None);
        assert_eq!(file_name("../x", "protocols/x/../x.js"), None);
        assert_eq!(file_name("Uart", "protocols/uart/Uart.js"), None);
    }
}
