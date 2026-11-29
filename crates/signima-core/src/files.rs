//! Capture files: sigrok's `.sr`, VCD and CSV, read and written, picked by
//! the file's extension.

mod csv;
mod srzip;
mod vcd;

use std::path::Path;

use crate::capture::{Capture, Channel};

/// What went wrong with a capture file, in words for the user.
pub type FileResult<T> = Result<T, String>;

/// Reads a capture file: `.sr`, `.vcd` or `.csv`.
pub fn open(path: &Path) -> FileResult<Capture> {
    let capture = match extension(path).as_str() {
        "sr" => srzip::read(path),
        "vcd" => vcd::read(path),
        "csv" => csv::read(path),
        other => Err(format!(
            "sigNIMA reads .sr, .vcd and .csv files, not .{other} ones"
        )),
    }?;
    if capture.channels.is_empty() && capture.analog.is_empty() {
        return Err("the file has no channels".into());
    }
    Ok(capture)
}

/// Writes a capture to a file: `.sr`, `.vcd` or `.csv`.
pub fn save(capture: &Capture, path: &Path) -> FileResult<()> {
    save_named(capture, &[], path)
}

/// Writes a capture to a file, its channels named as `names` says: a channel
/// with no name there, or an empty one, keeps its own.
pub fn save_named(capture: &Capture, names: &[String], path: &Path) -> FileResult<()> {
    let names: Vec<&str> = capture
        .channels
        .iter()
        .enumerate()
        .map(|(index, channel)| {
            names
                .get(index)
                .filter(|name| !name.trim().is_empty())
                .map_or(channel.name.as_str(), |name| name.trim())
        })
        .collect();
    match extension(path).as_str() {
        "sr" => srzip::write(capture, &names, path),
        "vcd" => vcd::write(capture, &names, path),
        "csv" => csv::write(capture, &names, path),
        other => Err(format!(
            "sigNIMA writes .sr, .vcd and .csv files, not .{other} ones"
        )),
    }
}

fn extension(path: &Path) -> String {
    path.extension()
        .map(|extension| extension.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

/// A sample rate as sigrok writes it: "24 MHz", "500 kHz", "1 Hz".
pub fn rate_text(rate: u64) -> String {
    for (unit, size) in [("GHz", 1_000_000_000), ("MHz", 1_000_000), ("kHz", 1_000)] {
        if rate >= size && rate.is_multiple_of(size) {
            return format!("{} {unit}", rate / size);
        }
    }
    format!("{rate} Hz")
}

/// Reads a sample rate as sigrok writes it, with or without a space and a
/// unit: "24 MHz", "24MHz", "1.5 kHz", "24000000".
pub fn parse_rate(text: &str) -> Option<u64> {
    let text = text.trim();
    let split = text
        .find(|character: char| !(character.is_ascii_digit() || character == '.'))
        .unwrap_or(text.len());
    let number: f64 = text[..split].parse().ok()?;
    let scale = match text[split..].trim().to_ascii_lowercase().as_str() {
        "" | "hz" => 1.0,
        "khz" | "k" => 1e3,
        "mhz" | "m" => 1e6,
        "ghz" | "g" => 1e9,
        _ => return None,
    };
    let rate = (number * scale).round();
    (rate >= 1.0).then_some(rate as u64)
}

/// Each channel's level at every sample from `from` to `to`, bit `n` for
/// channel `n`, for a writer that needs whole samples.
fn samples(channels: &[Channel], from: u64, to: u64, out: &mut Vec<u64>) {
    out.clear();
    out.resize((to - from) as usize, 0);
    for (bit, channel) in channels.iter().enumerate().take(64) {
        let mut level = channel.level_at(from);
        let mut at = from;
        for &edge in channel.edges_in(from + 1, to) {
            if level {
                for value in &mut out[(at - from) as usize..(edge - from) as usize] {
                    *value |= 1 << bit;
                }
            }
            level = !level;
            at = edge;
        }
        if level {
            for value in &mut out[(at - from) as usize..] {
                *value |= 1 << bit;
            }
        }
    }
}

/// Every sample where some channel changes, in order, with sample 0 first.
fn change_points(channels: &[Channel]) -> Vec<u64> {
    let mut points: Vec<u64> = channels
        .iter()
        .flat_map(|channel| channel.edges.iter().copied())
        .collect();
    points.push(0);
    points.sort_unstable();
    points.dedup();
    points
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::EdgeBuilder;
    use crate::tomlfile::tests::TempDir;

    /// Three channels: a clock, a slower clock, and a burst.
    fn sample_capture() -> Capture {
        let mut builder = EdgeBuilder::new(vec!["CLK".into(), "SLOW".into(), "BURST".into()]);
        for index in 0..5000u64 {
            let burst = (1200..1300).contains(&index) && index % 7 < 3;
            builder.push(((index / 3) % 2) | (((index / 50) % 2) << 1) | (u64::from(burst) << 2));
        }
        builder.finish(24_000_000, 5000)
    }

    #[test]
    fn rates_are_written_and_read_as_sigrok_does() {
        assert_eq!(rate_text(24_000_000), "24 MHz");
        assert_eq!(rate_text(500_000), "500 kHz");
        assert_eq!(rate_text(1_500), "1500 Hz");
        assert_eq!(parse_rate("24 MHz"), Some(24_000_000));
        assert_eq!(parse_rate("24MHz"), Some(24_000_000));
        assert_eq!(parse_rate("1.5 kHz"), Some(1_500));
        assert_eq!(parse_rate("1000000"), Some(1_000_000));
        assert_eq!(parse_rate("fast"), None);
    }

    #[test]
    fn every_format_reads_back_what_it_wrote() {
        let dir = TempDir::new("files-round-trip");
        let capture = sample_capture();
        for name in ["capture.sr", "capture.vcd", "capture.csv"] {
            let path = dir.file(name);
            save(&capture, &path).unwrap();
            let back = open(&path).unwrap();
            assert_eq!(back.sample_rate, capture.sample_rate, "{name}");
            assert_eq!(back.channels, capture.channels, "{name}");
            // A file of changes ends at its last change, plus the one sample it holds.
            assert!(back.samples <= capture.samples, "{name}");
        }
        assert_eq!(open(&dir.file("capture.sr")).unwrap().samples, 5000);
    }

    #[test]
    fn channels_are_written_with_the_names_given() {
        let dir = TempDir::new("files-named");
        let capture = sample_capture();
        let names = ["D0 Clock".to_string(), String::new()];
        for (file, second) in [
            ("named.sr", "D0 Clock"),
            ("named.vcd", "D0_Clock"),
            ("named.csv", "D0 Clock"),
        ] {
            let path = dir.file(file);
            save_named(&capture, &names, &path).unwrap();
            let back = open(&path).unwrap();
            assert_eq!(back.channels[0].name, second, "{file}");
            // One with no name given keeps its own, and the edges are as they were.
            assert_eq!(back.channels[1].name, capture.channels[1].name, "{file}");
            assert_eq!(back.channels[0].edges, capture.channels[0].edges, "{file}");
        }
    }

    #[test]
    fn whole_samples_follow_the_edges() {
        let capture = sample_capture();
        let mut out = Vec::new();
        samples(&capture.channels, 1195, 1210, &mut out);
        for (offset, value) in out.iter().enumerate() {
            let index = 1195 + offset as u64;
            for (bit, channel) in capture.channels.iter().enumerate() {
                assert_eq!(
                    value >> bit & 1 == 1,
                    channel.level_at(index),
                    "sample {index} bit {bit}"
                );
            }
        }
    }

    #[test]
    fn another_extension_is_refused() {
        let error = open(Path::new("capture.bin")).unwrap_err();
        assert!(error.contains(".bin"), "{error}");
    }
}
