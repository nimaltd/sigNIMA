//! Value Change Dump, `.vcd`: the text format of logic simulators, which
//! sigrok, PulseView and GTKWave read and write. Only the changes are in it,
//! at times counted in its timescale. A `real` variable is an analog channel,
//! its value held from one change to the next.

use std::fs;
use std::io::{BufWriter, Write};
use std::path::Path;

use super::{FileResult, change_points, parse_rate, rate_text};
use crate::analog::Analog;
use crate::capture::{Capture, EdgeBuilder};

/// The most samples an analog channel of a dump is made of: each takes 4 bytes.
const MOST_ANALOG_SAMPLES: u64 = 100_000_000;

/// A variable of the dump: which channels its bits are.
struct Var {
    first: usize,
    width: usize,
}

pub fn read(path: &Path) -> FileResult<Capture> {
    let text =
        fs::read_to_string(path).map_err(|error| format!("could not read the file: {error}"))?;
    let mut words = text.split_ascii_whitespace().peekable();

    let mut timescale = 1e-9;
    let mut rate_said: Option<u64> = None;
    let mut ids: Vec<(String, Var)> = Vec::new();
    let mut names: Vec<String> = Vec::new();
    // Real variables: each one's id and name.
    let mut reals: Vec<(String, String)> = Vec::new();

    // The header, up to $enddefinitions.
    while let Some(word) = words.next() {
        match word {
            "$timescale" => {
                let mut said = String::new();
                for part in words.by_ref() {
                    if part == "$end" {
                        break;
                    }
                    said.push_str(part);
                }
                timescale = parse_timescale(&said)
                    .ok_or_else(|| format!("a timescale of {said} cannot be read"))?;
            }
            "$var" => {
                let fields: Vec<&str> = words.by_ref().take_while(|part| *part != "$end").collect();
                if fields.len() < 4 {
                    return Err("a $var line is too short".into());
                }
                let width: usize = fields[1].parse().unwrap_or(1).max(1);
                let name = fields[3];
                if fields[0] == "real" {
                    reals.push((fields[2].to_string(), name.to_string()));
                    continue;
                }
                let first = names.len();
                if width == 1 {
                    names.push(name.to_string());
                } else {
                    names.extend((0..width).map(|bit| format!("{name}[{bit}]")));
                }
                ids.push((fields[2].to_string(), Var { first, width }));
            }
            "$comment" => {
                let said: Vec<&str> = words.by_ref().take_while(|part| *part != "$end").collect();
                // sigrok says its sample rate here: "Acquisition with 8/8 channels at 24 MHz".
                if let Some(at) = said.iter().position(|part| *part == "at") {
                    rate_said = parse_rate(&said[at + 1..].join(" "));
                }
            }
            "$enddefinitions" => {
                words.find(|part| *part == "$end");
                break;
            }
            other if other.starts_with('$') => {
                words.find(|part| *part == "$end");
            }
            _ => {}
        }
    }
    if names.is_empty() && reals.is_empty() {
        return Err("the file declares no wires".into());
    }
    if names.len() > 4096 {
        return Err(format!("{} wires: sigNIMA reads up to 4096", names.len()));
    }
    let body: Vec<&str> = words.collect();

    // The times are counted in the timescale; a sample is the sample rate's
    // period, when the file says it, or else the largest step all times share.
    let times = body
        .iter()
        .filter_map(|word| word.strip_prefix('#'))
        .filter_map(|time| time.parse::<u64>().ok());
    let (per_sample, sample_rate) = match rate_said {
        Some(rate) => (rate as f64 * timescale, rate),
        None => {
            let step = times.fold(0, gcd).max(1);
            (
                1.0 / step as f64,
                (1.0 / (step as f64 * timescale)).round().max(1.0) as u64,
            )
        }
    };

    let mut builder = EdgeBuilder::new(names);
    // Each real variable's changes: the sample, and its value from there on.
    let mut changes: Vec<Vec<(u64, f32)>> = vec![Vec::new(); reals.len()];
    let mut sample = 0u64;
    let find = |id: &str| {
        ids.iter()
            .find(|(known, _)| known == id)
            .map(|(_, var)| var)
    };
    let mut index = 0;
    while index < body.len() {
        let word = body[index];
        index += 1;
        if let Some(time) = word.strip_prefix('#') {
            let time: u64 = time
                .parse()
                .map_err(|_| format!("a time of {time} cannot be read"))?;
            sample = (time as f64 * per_sample).round() as u64;
        } else if let Some(bits) = word.strip_prefix(['b', 'B']) {
            let Some(id) = body.get(index) else { break };
            index += 1;
            if let Some(var) = find(id) {
                // The rightmost bit is bit 0; bits not given are 0.
                for bit in 0..var.width {
                    let value = bits.len() > bit && bits.as_bytes()[bits.len() - 1 - bit] == b'1';
                    builder.set(var.first + bit, sample, value);
                }
            }
        } else if let Some(value) = word.strip_prefix(['r', 'R']) {
            let Some(id) = body.get(index) else { break };
            index += 1;
            if let Some(place) = reals.iter().position(|(known, _)| known == id) {
                let value: f32 = value.parse().unwrap_or(f32::NAN);
                changes[place].push((sample, value));
            }
        } else if let Some(value @ ('0' | '1' | 'x' | 'X' | 'z' | 'Z')) = word.chars().next() {
            if let Some(var) = find(&word[1..]) {
                builder.set(var.first, sample, value == '1');
            }
        } else if word == "$comment" {
            while index < body.len() && body[index] != "$end" {
                index += 1;
            }
            index += 1;
        }
    }
    let samples = sample + 1;
    let mut capture = builder.finish(sample_rate, samples);
    if !reals.is_empty() && samples > MOST_ANALOG_SAMPLES {
        return Err(format!(
            "its real variables would take {samples} samples each: sigNIMA makes up to {MOST_ANALOG_SAMPLES}"
        ));
    }
    for ((_, name), changed) in reals.into_iter().zip(changes) {
        // Each value holds until the next change; before the first there is none.
        let mut values = vec![f32::NAN; samples as usize];
        for (place, &(from, value)) in changed.iter().enumerate() {
            let to = changed.get(place + 1).map_or(samples, |next| next.0);
            values[from as usize..to as usize].fill(value);
        }
        capture.analog.push(Analog::new(name, "", values));
    }
    Ok(capture)
}

fn gcd(a: u64, b: u64) -> u64 {
    if b == 0 { a } else { gcd(b, a % b) }
}

/// "1ns", "10us", "100ps" as seconds.
fn parse_timescale(text: &str) -> Option<f64> {
    let split = text.find(|character: char| !character.is_ascii_digit())?;
    let number: f64 = text[..split].parse().ok()?;
    let unit = match &text[split..] {
        "s" => 1.0,
        "ms" => 1e-3,
        "us" => 1e-6,
        "ns" => 1e-9,
        "ps" => 1e-12,
        "fs" => 1e-15,
        _ => return None,
    };
    Some(number * unit)
}

/// A short id for wire `index`, from the printable characters VCD allows.
fn wire_id(mut index: usize) -> String {
    let mut id = String::new();
    loop {
        id.push(char::from(b'!' + (index % 94) as u8));
        index /= 94;
        if index == 0 {
            return id;
        }
        index -= 1;
    }
}

pub fn write(capture: &Capture, names: &[&str], path: &Path) -> FileResult<()> {
    let file =
        fs::File::create(path).map_err(|error| format!("could not write the file: {error}"))?;
    let mut out = BufWriter::new(file);
    let failed = |error: std::io::Error| format!("could not write the file: {error}");

    // Times in picoseconds, and the sample rate said as sigrok says it, so it comes back exact.
    writeln!(out, "$date sigNIMA capture $end").map_err(failed)?;
    writeln!(
        out,
        "$comment\n  Acquisition with {count}/{count} channels at {} \n$end",
        rate_text(capture.sample_rate),
        count = capture.channels.len()
    )
    .map_err(failed)?;
    writeln!(out, "$timescale 1 ps $end\n$scope module sigNIMA $end").map_err(failed)?;
    let word = |name: &str| -> String {
        name.chars()
            .map(|character| {
                if character.is_whitespace() {
                    '_'
                } else {
                    character
                }
            })
            .collect()
    };
    let wires = capture.channels.len();
    for (index, name) in names.iter().enumerate().take(wires) {
        writeln!(out, "$var wire 1 {} {} $end", wire_id(index), word(name)).map_err(failed)?;
    }
    for (index, channel) in capture.analog.iter().enumerate() {
        writeln!(
            out,
            "$var real 64 {} {} $end",
            wire_id(wires + index),
            word(&channel.name)
        )
        .map_err(failed)?;
    }
    writeln!(out, "$upscope $end\n$enddefinitions $end").map_err(failed)?;

    let picoseconds =
        |sample: u64| (sample as f64 * 1e12 / capture.sample_rate as f64).round() as u64;
    let mut next: Vec<usize> = vec![0; capture.channels.len()];
    let mut points = change_points(&capture.channels);
    if !capture.analog.is_empty() {
        // An analog channel changes wherever its value is not the one before.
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
    for at in points {
        writeln!(out, "#{}", picoseconds(at)).map_err(failed)?;
        for (index, channel) in capture.analog.iter().enumerate() {
            let place = at as usize;
            let changed = place == 0
                || channel.values.get(place).map(|value| value.to_bits())
                    != channel.values.get(place - 1).map(|value| value.to_bits());
            if let Some(value) = channel.value_at(at).filter(|_| changed) {
                writeln!(out, "r{value} {}", wire_id(wires + index)).map_err(failed)?;
            }
        }
        for (index, channel) in capture.channels.iter().enumerate() {
            let changed = channel.edges.get(next[index]) == Some(&at);
            if at == 0 || changed {
                if changed {
                    next[index] += 1;
                }
                writeln!(out, "{}{}", u8::from(channel.level_at(at)), wire_id(index))
                    .map_err(failed)?;
            }
        }
    }
    if capture.samples > 0 {
        writeln!(out, "#{}", picoseconds(capture.samples - 1)).map_err(failed)?;
    }
    out.flush().map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tomlfile::tests::TempDir;

    #[test]
    fn a_dump_from_a_simulator_is_read() {
        let dir = TempDir::new("vcd-simulator");
        let path = dir.file("sim.vcd");
        fs::write(
            &path,
            "$timescale 10ns $end\n$scope module top $end\n$var wire 1 ! clk $end\n\
             $var wire 2 \" bus [1:0] $end\n$upscope $end\n$enddefinitions $end\n\
             $dumpvars\n0!\nb00 \"\n$end\n#0\n#5\n1!\nb10 \"\n#10\n0!\n#15\n1!\nb1 \"\n",
        )
        .unwrap();
        let capture = read(&path).unwrap();
        // Every change is 5 units of 10 ns apart: a sample of 50 ns.
        assert_eq!(capture.sample_rate, 20_000_000);
        let names: Vec<&str> = capture
            .channels
            .iter()
            .map(|channel| channel.name.as_str())
            .collect();
        assert_eq!(names, ["clk", "bus[0]", "bus[1]"]);
        assert_eq!(capture.channels[0].edges, [1, 2, 3]);
        assert_eq!(capture.channels[1].edges, [3]);
        assert_eq!(capture.channels[2].edges, [1, 3]);
    }

    #[test]
    fn real_variables_are_analog_channels() {
        let dir = TempDir::new("vcd-real");
        let path = dir.file("real.vcd");
        fs::write(
            &path,
            "$timescale 1us $end\n$var wire 1 ! en $end\n$var real 64 % vout $end\n$enddefinitions $end\n\
             #0\n0!\nr0 %\n#2\n1!\nr1.5 %\n#5\nr3.3 %\n#6\n0!\n",
        )
        .unwrap();
        let capture = read(&path).unwrap();
        assert_eq!(capture.channels.len(), 1);
        assert_eq!(capture.analog.len(), 1);
        assert_eq!(capture.analog[0].name, "vout");
        assert_eq!(
            capture.analog[0].values,
            [0.0, 0.0, 1.5, 1.5, 1.5, 3.3, 3.3]
        );

        // Written and read again: the same values, held from change to change.
        let again = dir.file("again.vcd");
        write(&capture, &["en"], &again).unwrap();
        let back = read(&again).unwrap();
        assert_eq!(back.analog[0].values, capture.analog[0].values);
        assert_eq!(back.channels[0].edges, capture.channels[0].edges);
    }

    #[test]
    fn wire_ids_are_short_and_never_the_same() {
        let ids: std::collections::HashSet<String> = (0..10_000).map(wire_id).collect();
        assert_eq!(ids.len(), 10_000);
        assert_eq!(wire_id(0), "!");
    }
}
