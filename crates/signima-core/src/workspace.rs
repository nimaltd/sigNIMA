//! What is open in the window, kept in `workspace.toml`, so the app opens the
//! way it was left: the same tabs, in the same window.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::tomlfile;

const HEADER: &str =
    "# sigNIMA workspace: the tabs that were open. sigNIMA writes it on every change.

";

/// The smallest window size kept, inside its frame. A smaller one is from a
/// window that was minimized or not drawn yet, not one the user made.
const WINDOW_MIN: (u32, u32) = (320, 200);

/// Where a tab's capture comes from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TabKind {
    /// Captured from a logic analyzer.
    #[default]
    Device,
    /// Opened from a capture file: sigrok's `.sr`, VCD, CSV or Saleae's export.
    File,
}

/// A decoder on a tab: which one, the channels it reads, and its options.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DecoderSetup {
    /// The decoder's id, as its file says it.
    pub id: String,
    /// Each of its pins and the capture's channel it reads, counted from 0.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub channels: BTreeMap<String, u32>,
    /// The options chosen; the rest take their defaults.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub options: BTreeMap<String, toml::Value>,
    /// For a decoder on top of another: that one's place in the tab's list.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on: Option<usize>,
}

/// One open tab: where its capture comes from, and how it was set up.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TabSetup {
    pub name: String,
    pub kind: TabKind,
    /// The analyzer, as the driver names it, such as "fx2lafw:1-4"; empty for a file.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub device: String,
    /// The capture file, for a file tab.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub path: String,
    /// Samples a second; 0 for the device's own default.
    #[serde(skip_serializing_if = "is_zero")]
    pub sample_rate: u64,
    /// Samples a capture takes; 0 for until stopped.
    #[serde(skip_serializing_if = "is_zero")]
    pub samples: u64,
    /// The channels captured, counted from 0; empty for all of them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub channels: Vec<u8>,
    /// A SUMP analyzer's baud rate; 0 for 115200.
    #[serde(skip_serializing_if = "is_zero_u32")]
    pub baud: u32,
    /// The trigger: each channel's edge or level, all at once, as "D0 rise, D3 high"; empty for none.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub trigger: String,
    /// Whether a run is followed by another, until stopped.
    #[serde(skip_serializing_if = "is_false")]
    pub again: bool,
    /// While running again: decoded text that stops the runs where it is found; empty for none.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub stop_on: String,
    /// The channels shown double height, counted from 0.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tall: Vec<usize>,
    /// The channels left out of the view, by the name each came with: "D3", "A1". Decoders still read them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hidden: Vec<String>,
    /// The names given to channels, by the name each came with: "D1" = "UART TX".
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub names: BTreeMap<String, String>,
    /// While a capture runs, the seconds of the newest samples the view shows; 0 for the whole capture.
    #[serde(skip_serializing_if = "is_zero_f64")]
    pub follow: f64,
    /// Whether a sigrok-cli device's analog channels are taken too.
    #[serde(skip_serializing_if = "is_false")]
    pub analog: bool,
    /// Analog channels made digital, by name: the level, and the hysteresis around it.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub thresholds: BTreeMap<String, Threshold>,
    /// The decoders on it, in the order they were added.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub decoders: Vec<DecoderSetup>,
}

fn is_zero(value: &u64) -> bool {
    *value == 0
}

/// Where an analog channel is made digital: high above `level`, low below it,
/// changing only once past it by half of `hysteresis`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Threshold {
    pub level: f32,
    pub hysteresis: f32,
}

fn is_zero_f64(value: &f64) -> bool {
    *value == 0.0
}

fn is_zero_u32(value: &u32) -> bool {
    *value == 0
}

fn is_false(value: &bool) -> bool {
    !*value
}

/// The window's place and size.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowState {
    /// The window's top left corner, its frame included.
    pub x: i32,
    pub y: i32,
    /// The size of the window's inside, its frame not included.
    pub width: u32,
    pub height: u32,
    /// Whether it filled the screen. The place and size above are then the
    /// ones it goes back to.
    #[serde(default)]
    pub maximized: bool,
}

/// The part of a screen windows can use, without the taskbar or the Dock.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl WindowState {
    /// Whether enough of the window's title bar is on one of `screens` to
    /// grab it, so a window whose screen was unplugged is not put out of reach.
    pub fn reachable(&self, screens: &[Area]) -> bool {
        // The top 30 pixels of the window: at least 100 by 20 of them on one screen.
        screens.iter().any(|screen| {
            let left = self.x.max(screen.x);
            let right = (self.x + self.width as i32).min(screen.x + screen.width as i32);
            let top = self.y.max(screen.y);
            let bottom = (self.y + 30).min(screen.y + screen.height as i32);
            right - left >= 100 && bottom - top >= 20
        })
    }
}

/// Everything in `workspace.toml`. A value missing from the file takes its default.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Workspace {
    /// The tab in front, counted from 0.
    pub active: usize,
    /// The window's place and size when it last moved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window: Option<WindowState>,
    pub tabs: Vec<TabSetup>,
}

impl Workspace {
    /// Reads the workspace from `path`; see [`tomlfile::load`] for missing and broken files.
    pub fn load(path: &Path) -> Self {
        tomlfile::load::<Workspace>(path).checked()
    }

    /// Writes the workspace to `path`, safely; see [`tomlfile::save`].
    pub fn save(&self, path: &Path) -> io::Result<()> {
        tomlfile::save(self, path, HEADER)
    }

    /// The same workspace with the tab in front pointing at a tab that
    /// exists, and without a window size too small to be real.
    pub fn checked(mut self) -> Self {
        self.active = self.active.min(self.tabs.len().saturating_sub(1));
        self.window = self
            .window
            .filter(|window| window.width >= WINDOW_MIN.0 && window.height >= WINDOW_MIN.1);
        self
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::tomlfile::tests::TempDir;

    fn tab(name: &str, kind: TabKind) -> TabSetup {
        TabSetup {
            name: name.into(),
            kind,
            ..TabSetup::default()
        }
    }

    #[test]
    fn missing_file_gives_an_empty_workspace() {
        let dir = TempDir::new("workspace-missing");
        assert_eq!(
            Workspace::load(&dir.file("workspace.toml")),
            Workspace::default()
        );
    }

    #[test]
    fn saved_workspace_loads_back_the_same() {
        let dir = TempDir::new("workspace-round-trip");
        let path = dir.file("workspace.toml");
        let workspace = Workspace {
            active: 1,
            window: Some(WindowState {
                x: -1200,
                y: 40,
                width: 1200,
                height: 760,
                maximized: true,
            }),
            tabs: vec![
                TabSetup {
                    device: "fx2lafw:1-4".into(),
                    sample_rate: 24_000_000,
                    samples: 10_000_000,
                    channels: vec![0, 1, 2, 3],
                    names: [("D1".to_string(), "UART TX".to_string())].into(),
                    follow: 0.01,
                    hidden: vec!["D3".into(), "A1".into()],
                    thresholds: [(
                        "A0".to_string(),
                        Threshold {
                            level: 1.65,
                            hysteresis: 0.25,
                        },
                    )]
                    .into(),
                    ..tab("Board UART", TabKind::Device)
                },
                TabSetup {
                    path: "E:/captures/i2c.sr".into(),
                    decoders: vec![
                        DecoderSetup {
                            id: "uart".into(),
                            channels: [("rx".to_string(), 1)].into(),
                            options: [
                                ("baud".to_string(), toml::Value::Integer(115_200)),
                                ("parity".to_string(), toml::Value::String("even".into())),
                                ("stop".to_string(), toml::Value::Float(1.5)),
                            ]
                            .into(),
                            on: None,
                        },
                        DecoderSetup {
                            id: "my-protocol".into(),
                            on: Some(0),
                            ..DecoderSetup::default()
                        },
                    ],
                    ..tab("i2c.sr", TabKind::File)
                },
            ],
        };
        workspace.save(&path).unwrap();
        assert_eq!(Workspace::load(&path), workspace);
    }

    #[test]
    fn kinds_are_written_as_words_and_empty_values_left_out() {
        let dir = TempDir::new("workspace-words");
        let path = dir.file("workspace.toml");
        let workspace = Workspace {
            tabs: vec![tab("Logic", TabKind::Device), tab("Saved", TabKind::File)],
            ..Workspace::default()
        };
        workspace.save(&path).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("# sigNIMA workspace"));
        assert!(text.contains("kind = \"device\""));
        assert!(text.contains("kind = \"file\""));
        assert!(!text.contains("sample_rate"));
        assert!(!text.contains("path ="));
    }

    #[test]
    fn the_tab_in_front_is_one_that_exists() {
        let workspace = Workspace {
            active: 7,
            tabs: vec![tab("A", TabKind::Device), tab("B", TabKind::File)],
            ..Workspace::default()
        };
        assert_eq!(workspace.checked().active, 1);
        let empty = Workspace {
            active: 3,
            ..Workspace::default()
        };
        assert_eq!(empty.checked().active, 0);
    }

    #[test]
    fn a_window_too_small_to_be_real_is_dropped() {
        let workspace = Workspace {
            window: Some(WindowState {
                x: 0,
                y: 0,
                width: 160,
                height: 28,
                maximized: false,
            }),
            ..Workspace::default()
        };
        assert_eq!(workspace.checked().window, None);
    }

    #[test]
    fn a_window_is_reachable_only_with_its_title_bar_on_a_screen() {
        let screen = Area {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let window = WindowState {
            x: 100,
            y: 100,
            width: 1200,
            height: 760,
            maximized: false,
        };
        assert!(window.reachable(&[screen]));
        // On a screen to the left that is not there any more.
        let gone = WindowState { x: -1500, ..window };
        assert!(!gone.reachable(&[screen]));
        // Only its bottom edge shows at the top of the screen.
        let above = WindowState { y: -740, ..window };
        assert!(!above.reachable(&[screen]));
    }
}
