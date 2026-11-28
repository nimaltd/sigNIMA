//! CSV: one column a channel, of 0 and 1. A row is one sample, or, with a
//! `Sample` column first, the sample from which on the row's levels hold, so
//! a long capture takes a row a change rather than a row a sample. The sample
//! rate is in a comment, as sigrok writes it: `; Samplerate: 24 MHz`.

use std::fs;
use std::io::{BufWriter, Write};
use std::path::Path;

use super::{FileResult, change_points, parse_rate, rate_text};
use crate::capture::{Capture, EdgeBuilder};

/// The sample rate taken when a file without one has no time column either.
const RATE_UNKNOWN: u64 = 1_000_000;

pub fn read(path: &Path) -> FileResult<Capture> {
    let text =
        fs::read_to_string(path).map_err(|error| format!("could not read the file: {error}"))?;
    let mut rate: Option<u64> = None;
    let mut samples_said = 0;
    let mut header: Option<Vec<String>> = None;
    let mut rows: Vec<Vec<&str>> = Vec::new();
    for line in text.lines().map(str::trim) {
        if line.is_empty() {
            continue;
        }
        if let Some(comment) = line.strip_prefix(';').or_else(|| line.strip_prefix('#')) {
            if let Some((key, value)) = comment.split_once(':')
                && key.trim().eq_ignore_ascii_case("samplerate")
            {
                rate = parse_rate(value);
            }
            if let Some((key, value)) = comment.split_once(':')
                && key.trim().eq_ignore_ascii_case("samples")
            {
                samples_said = value.trim().parse().unwrap_or(0);
            }
            continue;
        }
        let fields: Vec<&str> = line.split([',', ';', '\t']).map(str::trim).collect();
        if header.is_none() && rows.is_empty() && fields.iter().any(|field| !is_level(field)) {
            header = Some(fields.iter().map(|field| field.to_string()).collect());
            continue;
        }
        rows.push(fields);
    }
    let width = rows
        .first()
        .map(Vec::len)
        .ok_or("the file holds no rows of samples")?;
    let header = header.unwrap_or_else(|| (0..width).map(|index| format!("D{index}")).collect());
    let first = header
        .first()
        .map(|name| name.to_ascii_lowercase())
        .unwrap_or_default();
    let by_sample = first == "sample" || first == "samples";
    let by_time = first.starts_with("time");
    let skip = usize::from(by_sample || by_time);

    // A time column gives the rate when no comment did: one row a sample, to start.
    if by_time && rate.is_none() && rows.len() >= 2 {
        let t0: f64 = rows[0][0].parse().unwrap_or(0.0);
        let t1: f64 = rows[1][0].parse().unwrap_or(0.0);
        if t1 > t0 {
            rate = Some((1.0 / (t1 - t0)).round() as u64);
        }
    }
    let sample_rate = rate.unwrap_or(RATE_UNKNOWN);
    let names: Vec<String> = header.iter().skip(skip).cloned().collect();
    let mut builder = EdgeBuilder::new(names.clone());
    let mut last = 0;
    for (number, row) in rows.iter().enumerate() {
        let sample = if by_sample {
            row[0]
                .parse::<u64>()
                .map_err(|_| format!("row {} has no sample number", number + 1))?
        } else if by_time {
            let time: f64 = row[0]
                .parse()
                .map_err(|_| format!("row {} has no time", number + 1))?;
            (time * sample_rate as f64).round() as u64
        } else {
            number as u64
        };
        for (channel, value) in row.iter().skip(skip).enumerate().take(names.len()) {
            builder.set(channel, sample, *value == "1");
        }
        last = sample;
    }
    Ok(builder.finish(sample_rate, (last + 1).max(samples_said)))
}

fn is_level(field: &str) -> bool {
    field == "0" || field == "1"
}

pub fn write(capture: &Capture, path: &Path) -> FileResult<()> {
    let file =
        fs::File::create(path).map_err(|error| format!("could not write the file: {error}"))?;
    let mut out = BufWriter::new(file);
    let failed = |error: std::io::Error| format!("could not write the file: {error}");
    writeln!(
        out,
        "; CSV written by sigNIMA: a row is the sample from which its levels hold"
    )
    .map_err(failed)?;
    writeln!(out, "; Samplerate: {}", rate_text(capture.sample_rate)).map_err(failed)?;
    writeln!(out, "; Samples: {}", capture.samples).map_err(failed)?;
    let names: Vec<String> = capture
        .channels
        .iter()
        .map(|channel| channel.name.replace([',', '\n'], " "))
        .collect();
    writeln!(out, "Sample,{}", names.join(",")).map_err(failed)?;
    let mut line = String::new();
    for at in change_points(&capture.channels) {
        line.clear();
        line.push_str(&at.to_string());
        for channel in &capture.channels {
            line.push(',');
            line.push(if channel.level_at(at) { '1' } else { '0' });
        }
        writeln!(out, "{line}").map_err(failed)?;
    }
    out.flush().map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tomlfile::tests::TempDir;

    #[test]
    fn a_row_a_sample_with_no_rate_takes_one_megahertz() {
        let dir = TempDir::new("csv-plain");
        let path = dir.file("plain.csv");
        fs::write(&path, "TX,RX\n1,1\n0,1\n0,1\n1,0\n").unwrap();
        let capture = read(&path).unwrap();
        assert_eq!(capture.sample_rate, RATE_UNKNOWN);
        assert_eq!(capture.samples, 4);
        assert_eq!(capture.channels[0].edges, [1, 3]);
        assert_eq!(capture.channels[1].edges, [3]);
    }

    #[test]
    fn a_time_column_gives_the_rate() {
        let dir = TempDir::new("csv-time");
        let path = dir.file("time.csv");
        fs::write(&path, "Time (s),A\n0,0\n0.000001,1\n0.000002,0\n").unwrap();
        let capture = read(&path).unwrap();
        assert_eq!(capture.sample_rate, 1_000_000);
        assert_eq!(capture.channels[0].edges, [1, 2]);
    }
}
