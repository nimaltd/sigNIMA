//! SUMP: the open protocol of the Open Bench Logic Sniffer, which many FPGA,
//! Arduino, ESP32 and Pico logic analyzers speak over a serial port. The
//! analyzer fills its own memory, at a rate of 100 MHz divided, then sends it
//! all back, the newest sample first, a byte for each group of 8 channels.
//!
//! Short commands are one byte: reset, run, ID ("1ALS" back), metadata. Long
//! ones are a byte and 4 bytes of data, little endian: the divider, how many
//! samples to read and to take after the trigger, the flags, and each trigger
//! stage's mask, values and configuration.

use std::collections::VecDeque;
use std::io::{ErrorKind, Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::capture::{Capture, EdgeBuilder};
use crate::fx2::Progress;
use crate::trigger::{Trigger, When};

const RESET: u8 = 0x00;
const RUN: u8 = 0x01;
const ID: u8 = 0x02;
const METADATA: u8 = 0x04;
const SET_DIVIDER: u8 = 0x80;
const SET_COUNTS: u8 = 0x81;
const SET_FLAGS: u8 = 0x82;
const SET_TRIGGER_MASK: u8 = 0xc0;
const SET_TRIGGER_VALUES: u8 = 0xc1;
const SET_TRIGGER_CONFIG: u8 = 0xc2;
/// A trigger stage's configuration: when it matches, the capture starts.
const TRIGGER_START: u32 = 1 << 27;
/// The clock the divider divides.
pub const CLOCK: u64 = 100_000_000;
/// The most samples the counts can say: 16 bits of fours.
pub const MOST_SAMPLES: u64 = 4 * 0x1_0000;

/// The rates offered: the clock divided by whole numbers.
pub const RATES: &[u64] = &[
    100_000_000,
    50_000_000,
    20_000_000,
    10_000_000,
    5_000_000,
    2_000_000,
    1_000_000,
    500_000,
    200_000,
    100_000,
    50_000,
    20_000,
    10_000,
    5_000,
    2_000,
    1_000,
];

/// What an analyzer says of itself; what its metadata leaves out takes a default.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Info {
    pub name: String,
    pub channels: u32,
    /// Its memory, in bytes.
    pub memory: u32,
    pub max_rate: u64,
}

impl Default for Info {
    fn default() -> Self {
        Self {
            name: "SUMP analyzer".into(),
            channels: 8,
            memory: 0,
            max_rate: CLOCK,
        }
    }
}

impl Info {
    /// Bytes a sample takes: one for each group of 8 channels.
    pub fn groups(&self) -> usize {
        (self.channels as usize).div_ceil(8).clamp(1, 4)
    }

    /// The most samples its memory holds, or the protocol's most when it did not say.
    pub fn most_samples(&self) -> u64 {
        if self.memory == 0 {
            MOST_SAMPLES
        } else {
            (u64::from(self.memory) / self.groups() as u64).min(MOST_SAMPLES)
        }
    }
}

/// What a capture is to do.
#[derive(Clone, Debug)]
pub struct Setup {
    pub rate: u64,
    pub samples: u64,
    /// Levels only: a SUMP analyzer's trigger stage matches a pattern of levels, not edges.
    pub trigger: Option<Trigger>,
}

fn long(command: u8, data: u32) -> [u8; 5] {
    let bytes = data.to_le_bytes();
    [command, bytes[0], bytes[1], bytes[2], bytes[3]]
}

/// The bytes that set a capture up and run it, for an analyzer with `groups` groups of channels.
pub fn commands(setup: &Setup, groups: usize) -> Result<Vec<u8>, String> {
    if setup.rate == 0 || !CLOCK.is_multiple_of(setup.rate) || CLOCK / setup.rate > 1 << 24 {
        return Err(format!(
            "a SUMP analyzer cannot sample at {} a second",
            setup.rate
        ));
    }
    let divider = (CLOCK / setup.rate - 1) as u32;
    // Counts are in fours of samples, less one; with a trigger, a tenth of the capture comes before it.
    let samples = setup.samples.clamp(4, MOST_SAMPLES) / 4 * 4;
    let triggered = setup
        .trigger
        .as_ref()
        .is_some_and(|trigger| !trigger.is_empty());
    let after = if triggered {
        (samples * 9 / 10).max(4) / 4 * 4
    } else {
        samples
    };
    let counts = ((after / 4 - 1) << 16 | (samples / 4 - 1)) as u32;
    // Groups not used are turned off: bits 2 to 5.
    let off = (!((1u32 << groups) - 1) & 0xf) << 2;
    let (mut mask, mut values) = (0u32, 0u32);
    for condition in setup.trigger.iter().flat_map(|trigger| &trigger.conditions) {
        let bit = u32::try_from(condition.channel)
            .ok()
            .and_then(|channel| 1u32.checked_shl(channel))
            .ok_or_else(|| format!("a SUMP analyzer has no channel D{}", condition.channel))?;
        match condition.when {
            When::High => values |= bit,
            When::Low => {}
            _ => {
                return Err("a SUMP analyzer triggers on levels, high or low, not on edges".into());
            }
        }
        mask |= bit;
    }
    let mut out = Vec::new();
    out.extend_from_slice(&long(SET_DIVIDER, divider));
    out.extend_from_slice(&long(SET_COUNTS, counts));
    out.extend_from_slice(&long(SET_FLAGS, off));
    out.extend_from_slice(&long(SET_TRIGGER_MASK, mask));
    out.extend_from_slice(&long(SET_TRIGGER_VALUES, values));
    out.extend_from_slice(&long(SET_TRIGGER_CONFIG, TRIGGER_START));
    out.push(RUN);
    Ok(out)
}

/// Reads what came within `wait`, up to `wanted` bytes.
fn read_for<P: Read>(port: &mut P, wanted: usize, wait: Duration) -> Vec<u8> {
    let deadline = Instant::now() + wait;
    let mut out = Vec::new();
    let mut buffer = [0u8; 256];
    while out.len() < wanted && Instant::now() < deadline {
        match port.read(&mut buffer[..(wanted - out.len()).min(256)]) {
            Ok(0) => std::thread::sleep(Duration::from_millis(5)),
            Ok(count) => out.extend_from_slice(&buffer[..count]),
            Err(error) if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) => {}
            Err(_) => break,
        }
    }
    out
}

/// Resets the analyzer, as the protocol says, five times, and drops what it still sends.
fn reset<P: Read + Write>(port: &mut P) -> Result<(), String> {
    port.write_all(&[RESET; 5])
        .and_then(|()| port.flush())
        .map_err(|error| format!("could not write to the serial port: {error}"))?;
    let _ = read_for(port, usize::MAX, Duration::from_millis(100));
    Ok(())
}

/// The analyzer's metadata: keys with strings, 32-bit numbers (big endian) or bytes, up to key 0.
fn parse_metadata(bytes: &[u8]) -> Info {
    let mut info = Info::default();
    let mut at = 0;
    while at < bytes.len() {
        let key = bytes[at];
        at += 1;
        match key {
            0x00 => break,
            0x01..=0x1f => {
                let end = bytes[at..]
                    .iter()
                    .position(|&byte| byte == 0)
                    .map_or(bytes.len(), |end| at + end);
                if key == 0x01 {
                    info.name = String::from_utf8_lossy(&bytes[at..end]).trim().to_string();
                }
                at = end + 1;
            }
            0x20..=0x3f => {
                let Some(value) = bytes.get(at..at + 4) else {
                    break;
                };
                let value = u32::from_be_bytes([value[0], value[1], value[2], value[3]]);
                match key {
                    0x20 => info.channels = value,
                    0x21 => info.memory = value,
                    0x23 => info.max_rate = u64::from(value),
                    _ => {}
                }
                at += 4;
            }
            0x40..=0x5f => {
                let Some(&value) = bytes.get(at) else { break };
                if key == 0x40 {
                    info.channels = u32::from(value);
                }
                at += 1;
            }
            _ => break,
        }
    }
    if info.channels == 0 {
        info.channels = 8;
    }
    info
}

/// Asks the analyzer what it is: "1ALS" to ID, then its metadata, when it has any.
pub fn identify<P: Read + Write>(port: &mut P) -> Result<Info, String> {
    reset(port)?;
    port.write_all(&[ID])
        .and_then(|()| port.flush())
        .map_err(|error| format!("could not write to the serial port: {error}"))?;
    let id = read_for(port, 4, Duration::from_millis(1000));
    if id != b"1ALS" && id != b"1SLO" {
        return Err(if id.is_empty() {
            "nothing answered SUMP's ID: is a SUMP analyzer on this port, at this baud rate?".into()
        } else {
            format!(
                "this port answered SUMP's ID with {id:02X?}, not 1ALS: it is not a SUMP analyzer"
            )
        });
    }
    port.write_all(&[METADATA])
        .and_then(|()| port.flush())
        .map_err(|error| format!("could not write to the serial port: {error}"))?;
    let metadata = read_for(port, 1024, Duration::from_millis(500));
    Ok(parse_metadata(&metadata))
}

/// Captures once: sets the analyzer up, runs it, waits for its trigger, and reads its memory back.
pub fn capture<P: Read + Write>(
    port: &mut P,
    setup: &Setup,
    stop: &Arc<AtomicBool>,
    progress: &dyn Fn(&Progress),
) -> Result<(Capture, Progress), String> {
    let info = identify(port)?;
    if setup.rate > info.max_rate {
        return Err(format!(
            "{} samples at most {} a second",
            info.name, info.max_rate
        ));
    }
    let most = info.most_samples();
    let samples = setup.samples.min(most).max(4) / 4 * 4;
    let groups = info.groups();
    port.write_all(&commands(
        &Setup {
            samples,
            ..setup.clone()
        },
        groups,
    )?)
    .and_then(|()| port.flush())
    .map_err(|error| format!("could not write to the serial port: {error}"))?;

    let wanted = samples as usize * groups;
    let mut now = Progress {
        state: if setup
            .trigger
            .as_ref()
            .is_some_and(|trigger| !trigger.is_empty())
        {
            format!("{}: waiting for the trigger", info.name)
        } else {
            format!("{}: capturing", info.name)
        },
        ..Progress::default()
    };
    progress(&now);
    let started = Instant::now();
    let mut data: Vec<u8> = Vec::with_capacity(wanted);
    let mut told = Instant::now();
    while data.len() < wanted {
        if stop.load(Ordering::Relaxed) {
            let _ = reset(port);
            return Err("stopped before the analyzer sent its samples".into());
        }
        data.extend(read_for(
            port,
            wanted - data.len(),
            Duration::from_millis(100),
        ));
        if told.elapsed() >= Duration::from_millis(250) && !data.is_empty() {
            told = Instant::now();
            now.state = format!("{}: receiving", info.name);
            now.samples = (data.len() / groups) as u64;
            now.seconds = started.elapsed().as_secs_f64();
            progress(&now);
        }
    }

    // The newest sample comes first: the capture reads them oldest first.
    let mut ordered = Vec::with_capacity(wanted);
    for sample in data.chunks_exact(groups).rev() {
        ordered.extend_from_slice(sample);
    }
    let names: Vec<String> = (0..info.channels.min(32))
        .map(|index| format!("D{index}"))
        .collect();
    let mut builder = EdgeBuilder::new(names);
    builder.push_bytes(&ordered, groups);
    let capture = builder.finish(setup.rate, samples);
    now.state = format!("{}: done", info.name);
    now.samples = samples;
    now.seconds = started.elapsed().as_secs_f64();
    now.edges = capture
        .channels
        .iter()
        .map(|channel| channel.edges.len() as u64)
        .sum();
    Ok((capture, now))
}

/// A SUMP analyzer in memory, for tests: it answers as the protocol says, and
/// fills its memory with sample `index` = `index` for each group.
pub struct FakeAnalyzer {
    pub info: Info,
    received: Vec<u8>,
    out: VecDeque<u8>,
    counts: u32,
    pub flags: u32,
    pub divider: u32,
    pub trigger: (u32, u32),
}

impl FakeAnalyzer {
    pub fn new(info: Info) -> Self {
        Self {
            info,
            received: Vec::new(),
            out: VecDeque::new(),
            counts: 0,
            flags: 0,
            divider: 0,
            trigger: (0, 0),
        }
    }

    fn metadata(&self) -> Vec<u8> {
        let mut out = vec![0x01];
        out.extend_from_slice(self.info.name.as_bytes());
        out.push(0);
        out.push(0x21);
        out.extend_from_slice(&self.info.memory.to_be_bytes());
        out.push(0x23);
        out.extend_from_slice(&(self.info.max_rate as u32).to_be_bytes());
        out.push(0x40);
        out.push(self.info.channels as u8);
        out.push(0);
        out
    }
}

impl Read for FakeAnalyzer {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = buffer.len().min(self.out.len());
        for (place, byte) in buffer.iter_mut().zip(self.out.drain(..count)) {
            *place = byte;
        }
        Ok(count)
    }
}

impl Write for FakeAnalyzer {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.received.extend_from_slice(bytes);
        while let Some(&command) = self.received.first() {
            if command & 0x80 != 0 {
                if self.received.len() < 5 {
                    break;
                }
                let data = u32::from_le_bytes([
                    self.received[1],
                    self.received[2],
                    self.received[3],
                    self.received[4],
                ]);
                match command {
                    SET_DIVIDER => self.divider = data,
                    SET_COUNTS => self.counts = data,
                    SET_FLAGS => self.flags = data,
                    SET_TRIGGER_MASK => self.trigger.0 = data,
                    SET_TRIGGER_VALUES => self.trigger.1 = data,
                    _ => {}
                }
                self.received.drain(..5);
                continue;
            }
            self.received.remove(0);
            match command {
                ID => self.out.extend(b"1ALS"),
                METADATA => self.out.extend(self.metadata()),
                RUN => {
                    let samples = ((self.counts & 0xffff) + 1) * 4;
                    let groups = 4 - (self.flags >> 2 & 0xf).count_ones() as usize;
                    for index in (0..samples).rev() {
                        for group in 0..groups {
                            self.out
                                .push_back((index as u8).wrapping_add(group as u8 * 0x55));
                        }
                    }
                }
                _ => {}
            }
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::trigger::Condition;

    fn fake() -> FakeAnalyzer {
        FakeAnalyzer::new(Info {
            name: "Fake SUMP".into(),
            channels: 8,
            memory: 8192,
            max_rate: 4_000_000,
        })
    }

    #[test]
    fn an_analyzer_says_what_it_is() {
        let info = identify(&mut fake()).unwrap();
        assert_eq!(info.name, "Fake SUMP");
        assert_eq!(
            (info.channels, info.memory, info.max_rate),
            (8, 8192, 4_000_000)
        );
        assert_eq!(info.most_samples(), 8192);
    }

    #[test]
    fn something_else_on_the_port_is_told_apart() {
        struct Echo(VecDeque<u8>);
        impl Read for Echo {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                let count = buffer.len().min(self.0.len());
                for (place, byte) in buffer.iter_mut().zip(self.0.drain(..count)) {
                    *place = byte;
                }
                Ok(count)
            }
        }
        impl Write for Echo {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0.extend(bytes.iter().map(|byte| byte.wrapping_add(1)));
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let error = identify(&mut Echo(VecDeque::new())).unwrap_err();
        assert!(error.contains("not a SUMP analyzer"), "{error}");
    }

    #[test]
    fn the_commands_are_the_protocol_s() {
        let bytes = commands(
            &Setup {
                rate: 1_000_000,
                samples: 1024,
                trigger: None,
            },
            1,
        )
        .unwrap();
        // Divider 99, read 1024 and after 1024 as fours less one, groups 1 to 3 off.
        assert_eq!(&bytes[..5], &[0x80, 99, 0, 0, 0]);
        assert_eq!(&bytes[5..10], &[0x81, 0xff, 0x00, 0xff, 0x00]);
        assert_eq!(&bytes[10..15], &[0x82, 0b0011_1000, 0, 0, 0]);
        assert_eq!(bytes.last(), Some(&RUN));
        let triggered = commands(
            &Setup {
                rate: 1_000_000,
                samples: 1000,
                trigger: Some(Trigger {
                    conditions: vec![
                        Condition {
                            channel: 3,
                            when: When::High,
                        },
                        Condition {
                            channel: 5,
                            when: When::Low,
                        },
                    ],
                    analog: None,
                }),
            },
            1,
        )
        .unwrap();
        // A pattern: D3 high and D5 low.
        assert_eq!(&triggered[15..20], &[0xc0, 0x28, 0, 0, 0]);
        assert_eq!(&triggered[20..25], &[0xc1, 0x08, 0, 0, 0]);
        let edge = Setup {
            rate: 1_000_000,
            samples: 1000,
            trigger: Some(Trigger {
                conditions: vec![Condition {
                    channel: 0,
                    when: When::Rise,
                }],
                analog: None,
            }),
        };
        assert!(commands(&edge, 1).unwrap_err().contains("levels"));
        assert!(
            commands(
                &Setup {
                    rate: 3_000_000,
                    samples: 1024,
                    trigger: None
                },
                1
            )
            .is_err()
        );
    }

    #[test]
    fn a_capture_comes_back_oldest_first() {
        let mut analyzer = fake();
        let stop = Arc::new(AtomicBool::new(false));
        let setup = Setup {
            rate: 1_000_000,
            samples: 256,
            trigger: None,
        };
        let (capture, done) = capture(&mut analyzer, &setup, &stop, &|_| {}).unwrap();
        assert_eq!(analyzer.divider, 99);
        assert_eq!(capture.samples, 256);
        assert_eq!(done.samples, 256);
        // Sample n is n: D0 changes every sample, D1 every second one.
        assert!(!capture.channels[0].initial);
        assert_eq!(capture.channels[0].edges.len(), 255);
        assert_eq!(&capture.channels[1].edges[..3], &[2, 4, 6]);
    }

    #[test]
    fn a_capture_too_fast_or_too_long_is_held_to_what_the_analyzer_can() {
        let mut analyzer = fake();
        let stop = Arc::new(AtomicBool::new(false));
        let fast = Setup {
            rate: 10_000_000,
            samples: 256,
            trigger: None,
        };
        assert!(
            capture(&mut analyzer, &fast, &stop, &|_| {})
                .unwrap_err()
                .contains("4000000")
        );
        let long = Setup {
            rate: 1_000_000,
            samples: 1_000_000,
            trigger: None,
        };
        let (capture, _) = capture(&mut fake(), &long, &stop, &|_| {}).unwrap();
        assert_eq!(capture.samples, 8192);
    }

    #[test]
    fn sixteen_channels_take_two_bytes_a_sample() {
        let mut analyzer = FakeAnalyzer::new(Info {
            channels: 16,
            memory: 4096,
            ..Info::default()
        });
        let stop = Arc::new(AtomicBool::new(false));
        let setup = Setup {
            rate: 1_000_000,
            samples: 64,
            trigger: None,
        };
        let (capture, _) = capture(&mut analyzer, &setup, &stop, &|_| {}).unwrap();
        assert_eq!(capture.channels.len(), 16);
        assert_eq!(analyzer.flags, 0b0011_0000);
        // The second group is the first plus 0x55: D8 starts high.
        assert!(capture.channels[8].initial);
    }
}
