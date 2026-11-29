//! sigrok's session file, `.sr`: a zip holding a `metadata` file, which says
//! the sample rate and the channels, and the samples themselves, in files of
//! `unitsize` bytes a sample. PulseView and sigrok-cli read and write it.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use super::{FileResult, parse_rate, rate_text, samples};
use crate::capture::{Capture, EdgeBuilder};

/// Samples in each data file written, as sigrok splits them.
const CHUNK: u64 = 4 * 1024 * 1024;

pub fn read(path: &Path) -> FileResult<Capture> {
    let file = File::open(path).map_err(|error| format!("could not open the file: {error}"))?;
    let mut zip = ZipArchive::new(BufReader::new(file))
        .map_err(|error| format!("this is not a sigrok session file: {error}"))?;

    let mut metadata = String::new();
    zip.by_name("metadata")
        .map_err(|_| "the file has no metadata, which every sigrok session file has".to_string())?
        .read_to_string(&mut metadata)
        .map_err(|error| format!("could not read the metadata: {error}"))?;
    let device =
        device_section(&metadata).ok_or_else(|| "the metadata names no device".to_string())?;

    let probes: usize = device
        .get("total probes")
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| "the metadata does not say how many channels there are".to_string())?;
    if probes == 0 || probes > 64 {
        return Err(format!("{probes} channels: sigNIMA reads 1 to 64"));
    }
    let unit: usize = device
        .get("unitsize")
        .and_then(|value| value.parse().ok())
        .unwrap_or(probes.div_ceil(8));
    let sample_rate = device
        .get("samplerate")
        .and_then(|value| parse_rate(value))
        .ok_or_else(|| "the metadata does not say the sample rate".to_string())?;
    let base = device
        .get("capturefile")
        .cloned()
        .unwrap_or_else(|| "logic-1".to_string());

    // A channel left out of the capture has no name, but keeps its bit.
    let names: Vec<Option<String>> = (1..=probes)
        .map(|number| device.get(&format!("probe{number}")).cloned())
        .collect();
    let mut builder = EdgeBuilder::new(
        names
            .iter()
            .enumerate()
            .map(|(index, name)| name.clone().unwrap_or_else(|| format!("D{index}")))
            .collect(),
    );

    // The samples are in logic-1-1, logic-1-2 and so on, or in one file in old ones.
    let parts: Vec<String> = if zip.by_name(&format!("{base}-1")).is_ok() {
        (1..)
            .map(|part| format!("{base}-{part}"))
            .take_while(|name| zip.by_name(name).is_ok())
            .collect()
    } else {
        vec![base.clone()]
    };
    let mut buffer = vec![0u8; 1 << 20];
    let mut carry: Vec<u8> = Vec::new();
    for part in &parts {
        let mut data = zip
            .by_name(part)
            .map_err(|_| format!("the samples are missing: no {part} in the file"))?;
        loop {
            let read = data
                .read(&mut buffer)
                .map_err(|error| format!("could not read {part}: {error}"))?;
            if read == 0 {
                break;
            }
            // A sample can be cut in two between reads.
            carry.extend_from_slice(&buffer[..read]);
            let whole = carry.len() / unit * unit;
            builder.push_bytes(&carry[..whole], unit);
            carry.drain(..whole);
        }
    }

    let samples = builder.len();
    let mut capture = builder.finish(sample_rate, samples);
    let kept: Vec<bool> = names.iter().map(Option::is_some).collect();
    let mut index = 0;
    capture.channels.retain(|_| {
        index += 1;
        kept[index - 1]
    });
    Ok(capture)
}

/// The first `[device N]` section of the metadata, as keys and values.
fn device_section(metadata: &str) -> Option<HashMap<String, String>> {
    let mut found: Option<HashMap<String, String>> = None;
    let mut inside = false;
    for line in metadata.lines().map(str::trim) {
        if line.starts_with('[') {
            if found.is_some() {
                break;
            }
            inside = line.starts_with("[device");
            if inside {
                found = Some(HashMap::new());
            }
        } else if inside && let Some((key, value)) = line.split_once('=') {
            found
                .as_mut()?
                .insert(key.trim().to_string(), value.trim().to_string());
        }
    }
    found
}

pub fn write(capture: &Capture, names: &[&str], path: &Path) -> FileResult<()> {
    let count = capture.channels.len();
    if count == 0 || count > 64 {
        return Err(format!("{count} channels: a session file holds 1 to 64"));
    }
    let unit = count.div_ceil(8);
    let file = File::create(path).map_err(|error| format!("could not write the file: {error}"))?;
    let mut zip = ZipWriter::new(BufWriter::new(file));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let failed = |error: &dyn std::fmt::Display| format!("could not write the file: {error}");

    zip.start_file("version", options)
        .map_err(|error| failed(&error))?;
    zip.write_all(b"2").map_err(|error| failed(&error))?;

    let mut metadata = format!(
        "[global]\n\n[device 1]\ncapturefile=logic-1\ntotal probes={count}\nsamplerate={}\ntotal analog=0\n",
        rate_text(capture.sample_rate)
    );
    for (index, name) in names.iter().enumerate() {
        metadata.push_str(&format!("probe{}={}\n", index + 1, name.replace('\n', " ")));
    }
    metadata.push_str(&format!("unitsize={unit}\n"));
    zip.start_file("metadata", options)
        .map_err(|error| failed(&error))?;
    zip.write_all(metadata.as_bytes())
        .map_err(|error| failed(&error))?;

    let mut values = Vec::new();
    let mut bytes = Vec::new();
    let mut part = 1;
    let mut from = 0;
    while from < capture.samples {
        let to = (from + CHUNK).min(capture.samples);
        samples(&capture.channels, from, to, &mut values);
        bytes.clear();
        for value in &values {
            bytes.extend_from_slice(&value.to_le_bytes()[..unit]);
        }
        zip.start_file(format!("logic-1-{part}"), options)
            .map_err(|error| failed(&error))?;
        zip.write_all(&bytes).map_err(|error| failed(&error))?;
        part += 1;
        from = to;
    }
    zip.finish().map_err(|error| failed(&error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tomlfile::tests::TempDir;

    /// A session file as PulseView writes one: channel 2 of 3 left out, and the
    /// samples in two parts, cut in the middle of nothing in particular.
    #[test]
    fn a_sigrok_session_with_a_channel_left_out_is_read() {
        let dir = TempDir::new("srzip-sigrok");
        let path = dir.file("pulseview.sr");
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        let options = SimpleFileOptions::default();
        zip.start_file("version", options).unwrap();
        zip.write_all(b"2").unwrap();
        zip.start_file("metadata", options).unwrap();
        zip.write_all(
            b"[global]\nsigrok version=0.5.2\n\n[device 1]\ncapturefile=logic-1\ntotal probes=3\n\
              samplerate=1 MHz\ntotal analog=0\nprobe1=SCL\nprobe3=SDA\nunitsize=1\n",
        )
        .unwrap();
        zip.start_file("logic-1-1", options).unwrap();
        zip.write_all(&[0b000, 0b001, 0b101]).unwrap();
        zip.start_file("logic-1-2", options).unwrap();
        zip.write_all(&[0b100, 0b000]).unwrap();
        zip.finish().unwrap();

        let capture = read(&path).unwrap();
        assert_eq!(capture.sample_rate, 1_000_000);
        assert_eq!(capture.samples, 5);
        let names: Vec<&str> = capture
            .channels
            .iter()
            .map(|channel| channel.name.as_str())
            .collect();
        assert_eq!(names, ["SCL", "SDA"]);
        assert_eq!(capture.channels[0].edges, [1, 3]);
        assert_eq!(capture.channels[1].edges, [2, 4]);
    }

    #[test]
    fn a_file_that_is_not_a_session_says_so() {
        let dir = TempDir::new("srzip-not");
        let path = dir.file("text.sr");
        std::fs::write(&path, "hello").unwrap();
        assert!(
            read(&path)
                .unwrap_err()
                .contains("not a sigrok session file")
        );
    }
}
