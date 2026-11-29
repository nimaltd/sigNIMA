//! CSV: one column a channel, of 0 and 1. A row is one sample, or, with a
//! `Sample` column first, the sample from which on the row's levels hold, so
//! a long capture takes a row a change rather than a row a sample. The sample
//! rate is in a comment, as sigrok writes it: `; Samplerate: 24 MHz`.
//!
//! A column with any other number in it is an analog channel, such as a
//! scope's export, its value held from one row to the next.

use std::fs;
use std::io::{BufWriter, Write};
use std::path::Path;

use super::{FileResult, change_points, parse_rate, rate_text};
use crate::analog::Analog;
use crate::capture::{Capture, EdgeBuilder};

/// The most samples an analog column is made of: each takes 4 bytes.
const MOST_ANALOG_SAMPLES: u64 = 100_000_000;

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
        if header.is_none()
            && rows.is_empty()
            && fields.iter().any(|field| field.parse::<f64>().is_err())
        {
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
    // A column of 0 and 1 alone is a digital channel; any other number in it makes it analog.
    let analog: Vec<bool> = (0..names.len())
        .map(|column| {
            rows.iter()
                .any(|row| row.get(column + skip).is_some_and(|field| !is_level(field)))
        })
        .collect();
    let digital_names: Vec<String> = names
        .iter()
        .zip(&analog)
        .filter(|(_, is_analog)| !**is_analog)
        .map(|(name, _)| name.clone())
        .collect();
    // Where each column goes: its place among the digital channels, or among the analog ones.
    let mut places = Vec::new();
    let (mut digital_count, mut analog_count) = (0, 0);
    for &is_analog in &analog {
        if is_analog {
            places.push(Err(analog_count));
            analog_count += 1;
        } else {
            places.push(Ok(digital_count));
            digital_count += 1;
        }
    }
    let mut changes: Vec<Vec<(u64, f32)>> = vec![Vec::new(); analog_count];
    let mut builder = EdgeBuilder::new(digital_names);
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
        for (column, value) in row.iter().skip(skip).enumerate().take(names.len()) {
            match places[column] {
                Ok(channel) => builder.set(channel, sample, *value == "1"),
                Err(channel) => changes[channel].push((sample, value.parse().unwrap_or(f32::NAN))),
            }
        }
        last = sample;
    }
    let samples = (last + 1).max(samples_said);
    let mut capture = builder.finish(sample_rate, samples);
    if analog_count > 0 && samples > MOST_ANALOG_SAMPLES {
        return Err(format!(
            "its analog columns would take {samples} samples each: sigNIMA makes up to {MOST_ANALOG_SAMPLES}"
        ));
    }
    let analog_names = names
        .iter()
        .zip(&analog)
        .filter(|(_, is_analog)| **is_analog);
    for ((name, _), changed) in analog_names.zip(changes) {
        // Each value holds until the next row's.
        let mut values = vec![f32::NAN; samples as usize];
        for (place, &(from, value)) in changed.iter().enumerate() {
            let to = changed.get(place + 1).map_or(samples, |next| next.0);
            if from < to {
                values[from as usize..to as usize].fill(value);
            }
        }
        capture.analog.push(Analog::new(name.clone(), "", values));
    }
    Ok(capture)
}

fn is_level(field: &str) -> bool {
    field == "0" || field == "1"
}

pub fn write(capture: &Capture, names: &[&str], path: &Path) -> FileResult<()> {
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
    let names: Vec<String> = names
        .iter()
        .take(capture.channels.len())
        .map(|name| name.as_ref())
        .chain(capture.analog.iter().map(|channel| channel.name.as_str()))
        .map(|name| name.replace([',', '\n'], " "))
        .collect();
    writeln!(out, "Sample,{}", names.join(",")).map_err(failed)?;
    // A row where any channel changes: an analog one wherever its value is not the one before.
    let mut points = change_points(&capture.channels);
    if !capture.analog.is_empty() {
        points.push(0);
        for channel in &capture.analog {
            for (place, pair) in channel.values.windows(2).enumerate() {
                if pair[0].to_bits() != pair[1].to_bits() {
                    points.push(place as u64 + 1);
                }
            }
        }
        points.sort_unstable();
        points.dedup();
    }
    let mut line = String::new();
    for at in points {
        line.clear();
        line.push_str(&at.to_string());
        for channel in &capture.channels {
            line.push(',');
            line.push(if channel.level_at(at) { '1' } else { '0' });
        }
        for channel in &capture.analog {
            line.push(',');
            if let Some(value) = channel.value_at(at) {
                line.push_str(&value.to_string());
            }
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
    fn a_column_of_other_numbers_is_analog() {
        let dir = TempDir::new("csv-analog");
        let path = dir.file("scope.csv");
        // As a scope exports it: a time column, a channel in volts, and a digital one.
        fs::write(
            &path,
            "Time [s],CH1,EN\n0,0.10,0\n0.001,1.65,1\n0.002,3.30,1\n0.003,1.65,0\n",
        )
        .unwrap();
        let capture = read(&path).unwrap();
        assert_eq!(capture.sample_rate, 1000);
        assert_eq!(capture.channels.len(), 1);
        assert_eq!(capture.channels[0].name, "EN");
        assert_eq!(capture.channels[0].edges, [1, 3]);
        assert_eq!(capture.analog[0].name, "CH1");
        assert_eq!(capture.analog[0].values, [0.10, 1.65, 3.30, 1.65]);

        // Written and read again: the digital channel, then the analog one.
        let again = dir.file("again.csv");
        write(&capture, &["EN"], &again).unwrap();
        let back = read(&again).unwrap();
        assert_eq!(back.channels, capture.channels);
        assert_eq!(back.analog[0].values, capture.analog[0].values);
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
