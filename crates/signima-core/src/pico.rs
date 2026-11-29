//! The Raspberry Pi Pico and Pico 2 with gusmanb's LogicAnalyzer firmware,
//! flashed from that project's own releases: 24 channels, up to 100 MHz (200
//! MHz with its turbo build), into the Pico's memory, sent back once the
//! capture is done. It is a USB serial port, 1209:3020. sigNIMA ships none of
//! its firmware, which is GPL-3.0: it speaks its protocol, read from its source.
//!
//! Each command is a frame: 0x55 0xAA, a command byte and its data, then 0xAA
//! 0x55, with any 0xAA, 0x55 or 0xF0 inside sent as 0xF0 and the byte XOR 0xF0.
//! The Pico answers in lines of text. Command 0 asks what it is: its name and
//! version, then `FREQ:`, `BLASTFREQ:`, `BUFFER:` and `CHANNELS:`. Command 1
//! starts a capture with a request of 48 bytes, laid out as its C struct is. It
//! says `CAPTURE_STARTED`, waits for its trigger, then sends how many samples
//! there are, a u32, the samples, one, two or four bytes each for 8, 16 or 24
//! channels, bit n the nth channel asked for, and a byte saying how many
//! timestamps follow. A byte sent while it waits stops it: it looks every two
//! seconds or so.
//!
//! Its trigger is a level, not an edge: one channel's, which starts the capture
//! at once when the channel already has it; or a pattern of levels on channels
//! next to each other among the first 16, which a bare Pico reads with GPIO 0
//! and GPIO 1 joined, as LogicAnalyzer's own instructions say. With no trigger,
//! the capture starts on its trigger input, GPIO 1, being low, as it is with
//! nothing driving it.

use std::collections::VecDeque;
use std::io::{ErrorKind, Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::capture::{Capture, EdgeBuilder};
use crate::files::rate_text;
use crate::fx2::Progress;
use crate::trigger::{Trigger, When};

/// The USB vendor and product its firmware says it is.
pub const VID: u16 = 0x1209;
pub const PID: u16 = 0x3020;

/// The rates offered, fastest first: 200 MHz only with its turbo firmware.
pub const RATES: &[u64] = &[
    200_000_000,
    100_000_000,
    50_000_000,
    25_000_000,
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
];

/// The oldest firmware sigNIMA speaks to: 6.0, whose request is the one written here.
const LOWEST_MAJOR: u32 = 6;

/// How long it may take to answer: once plugged in, it waits up to two seconds
/// before it listens, and after a stop it hears nothing until it next looks for
/// one, up to two seconds later.
const ANSWER_WAIT: Duration = Duration::from_millis(4000);

/// What a Pico says of itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Info {
    /// As its firmware names its board: "PICO", "PICO_2", "W".
    pub board: String,
    /// Its firmware's version: (6, 5) for V6_5.
    pub version: (u32, u32),
    pub max_rate: u64,
    /// Its memory for samples, in bytes.
    pub buffer: u64,
    pub channels: u32,
}

impl Info {
    /// "Pico 2 with LogicAnalyzer 6.5".
    pub fn name(&self) -> String {
        let board = match self.board.as_str() {
            "PICO" => "Pico".to_string(),
            "PICO_2" => "Pico 2".to_string(),
            "W" | "WIFI" => "Pico W".to_string(),
            other => other.replace('_', " "),
        };
        format!(
            "{board} with LogicAnalyzer {}.{}",
            self.version.0, self.version.1
        )
    }

    /// The most samples its memory holds for `channels` channels.
    pub fn most_samples(&self, channels: usize) -> u64 {
        self.buffer / bytes_per_sample(channels) as u64
    }

    /// The slowest rate its clock divider reaches.
    pub fn min_rate(&self) -> u64 {
        (self.max_rate * 2).div_ceil(65535)
    }
}

/// What a capture is to do.
#[derive(Clone, Debug)]
pub struct Setup {
    pub rate: u64,
    pub samples: u64,
    /// 8, 16 or 24: the first so many channels, from D0. Fewer take less memory a sample.
    pub channels: usize,
    /// Levels only.
    pub trigger: Option<Trigger>,
}

/// Bytes a sample takes: one for 8 channels, two for 16, four for 24.
pub fn bytes_per_sample(channels: usize) -> usize {
    match channels {
        0..=8 => 1,
        9..=16 => 2,
        _ => 4,
    }
}

/// A command as a frame, its bytes escaped.
pub fn frame(command: &[u8]) -> Vec<u8> {
    let mut out = vec![0x55, 0xAA];
    for &byte in command {
        if matches!(byte, 0xAA | 0x55 | 0xF0) {
            out.extend_from_slice(&[0xF0, byte ^ 0xF0]);
        } else {
            out.push(byte);
        }
    }
    out.extend_from_slice(&[0xAA, 0x55]);
    out
}

/// How a capture starts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Start {
    /// At once: on its trigger input being low.
    Now,
    /// When one channel is high, or low.
    Level { channel: u8, high: bool },
    /// When `count` channels from `base` have the levels of `value`'s bits, bit 0 for `base`.
    Pattern { base: u8, count: u8, value: u16 },
}

/// How a trigger is had on a Pico, or why it cannot be.
pub fn start_of(trigger: Option<&Trigger>) -> Result<Start, String> {
    let mut conditions = trigger.map_or(Vec::new(), |trigger| trigger.conditions.clone());
    if conditions.is_empty() {
        return Ok(Start::Now);
    }
    if conditions.iter().any(|condition| condition.when.is_edge()) {
        return Err(
            "a Pico with LogicAnalyzer triggers on levels, high or low, not on edges".into(),
        );
    }
    conditions.sort_by_key(|condition| condition.channel);
    if conditions.len() == 1 {
        let condition = conditions[0];
        return match u8::try_from(condition.channel) {
            Ok(channel) if channel < 24 => Ok(Start::Level {
                channel,
                high: condition.when == When::High,
            }),
            _ => Err(format!("a Pico has no channel D{}", condition.channel)),
        };
    }
    let base = conditions[0].channel;
    let next_to_each_other = conditions
        .iter()
        .enumerate()
        .all(|(index, condition)| condition.channel == base + index);
    if !next_to_each_other || base + conditions.len() > 16 {
        return Err("a Pico with LogicAnalyzer triggers on one channel's level, or on the levels of channels next to each other among D0 to D15".into());
    }
    let value = conditions
        .iter()
        .enumerate()
        .filter(|(_, condition)| condition.when == When::High)
        .fold(0u16, |value, (index, _)| value | 1 << index);
    Ok(Start::Pattern {
        base: base as u8,
        count: conditions.len() as u8,
        value,
    })
}

/// The capture request, as the firmware's `CAPTURE_REQUEST` lays it out: 48 bytes.
pub fn request(
    start: Start,
    info: &Info,
    rate: u64,
    channels: usize,
    before: u32,
    after: u32,
) -> [u8; 48] {
    let mut out = [0u8; 48];
    let (kind, trigger, count_or_inverted, value) = match start {
        // Its trigger input, after its channels, read as low.
        Start::Now => (0, info.channels.min(24) as u8, 1, 0),
        Start::Level { channel, high } => (0, channel, u8::from(!high), 0),
        // The fast trigger takes up to five channels, the complex one up to 16.
        Start::Pattern { base, count, value } => {
            (if count <= 5 { 2 } else { 1 }, base, count, value)
        }
    };
    out[0] = kind;
    out[1] = trigger;
    out[2] = count_or_inverted;
    out[4..6].copy_from_slice(&value.to_le_bytes());
    for (index, place) in out[6..6 + channels.min(24)].iter_mut().enumerate() {
        *place = index as u8;
    }
    out[30] = channels.min(24) as u8;
    out[32..36].copy_from_slice(&(rate as u32).to_le_bytes());
    out[36..40].copy_from_slice(&before.to_le_bytes());
    out[40..44].copy_from_slice(&after.to_le_bytes());
    // No loops, no burst timestamps; the mode by bytes a sample.
    out[46] = match bytes_per_sample(channels) {
        1 => 0,
        2 => 1,
        _ => 2,
    };
    out
}

/// A port, with what was read past a line kept for the next read.
struct Link<'a, P> {
    port: &'a mut P,
    kept: VecDeque<u8>,
}

impl<P: Read + Write> Link<'_, P> {
    fn send(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.port
            .write_all(bytes)
            .and_then(|()| self.port.flush())
            .map_err(|error| format!("could not write to the Pico: {error}"))
    }

    /// Reads what comes, for at most until `deadline`, into what is kept: false when nothing came.
    fn fill(&mut self, deadline: Instant) -> Result<bool, String> {
        let mut buffer = [0u8; 4096];
        while Instant::now() < deadline {
            match self.port.read(&mut buffer) {
                Ok(0) => std::thread::sleep(Duration::from_millis(2)),
                Ok(count) => {
                    self.kept.extend(&buffer[..count]);
                    return Ok(true);
                }
                Err(error)
                    if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) => {}
                Err(error) => return Err(format!("could not read from the Pico: {error}")),
            }
        }
        Ok(false)
    }

    /// The next line, by `deadline`.
    fn line(&mut self, deadline: Instant) -> Option<String> {
        loop {
            if let Some(end) = self.kept.iter().position(|&byte| byte == b'\n') {
                let line: Vec<u8> = self.kept.drain(..=end).collect();
                return Some(String::from_utf8_lossy(&line).trim().to_string());
            }
            if Instant::now() >= deadline || self.fill(deadline).is_err() {
                return None;
            }
        }
    }

    /// Up to `count` bytes of what was kept.
    fn take(&mut self, count: usize) -> Vec<u8> {
        let count = count.min(self.kept.len());
        self.kept.drain(..count).collect()
    }
}

/// "FREQ:100000000" read as 100000000, given "FREQ".
fn value_of(line: Option<&String>, key: &str) -> Result<u64, String> {
    line.and_then(|line| line.strip_prefix(key)?.strip_prefix(':')?.parse().ok())
        .ok_or_else(|| format!("the Pico did not say its {key}"))
}

/// "LOGIC_ANALYZER_PICO_2_V6_5" read as the board and the version.
fn board_and_version(line: &str) -> Option<(String, (u32, u32))> {
    let rest = line.strip_prefix("LOGIC_ANALYZER_")?;
    let (board, version) = rest.rsplit_once("_V")?;
    let (major, minor) = version.split_once('_')?;
    Some((
        board.to_string(),
        (major.parse().ok()?, minor.parse().ok()?),
    ))
}

fn identify_with<P: Read + Write>(link: &mut Link<P>) -> Result<Info, String> {
    // What is left from before goes. Two zero bytes first: one stops a capture
    // still waiting, the other ends a frame begun, and the request then reads whole.
    link.fill(Instant::now() + Duration::from_millis(50))?;
    link.kept.clear();
    let mut ask = vec![0, 0];
    ask.extend(frame(&[0]));
    link.send(&ask)?;
    let deadline = Instant::now() + ANSWER_WAIT;
    let mut lines: Vec<String> = Vec::new();
    // What comes before its name is passed over: the samples of a capture that
    // was done as it was stopped, still on their way.
    let mut other = None;
    while lines.len() < 5 {
        match link.line(deadline) {
            Some(line) if lines.is_empty() => match line.find("LOGIC_ANALYZER_") {
                Some(at) => lines.push(line[at..].to_string()),
                None if !line.is_empty() => {
                    other.get_or_insert_with(|| line.chars().take(40).collect::<String>());
                }
                None => {}
            },
            Some(line) if line.is_empty() => {}
            Some(line) => lines.push(line),
            None => break,
        }
    }
    let Some(first) = lines.first() else {
        return Err(match other {
            Some(other) => format!(
                "the port answered \"{other}\": it is not a Pico with LogicAnalyzer's firmware"
            ),
            None => "nothing answered: is the Pico running LogicAnalyzer's firmware?".into(),
        });
    };
    let (board, version) = board_and_version(first).ok_or_else(|| {
        format!("the port answered \"{first}\": it is not a Pico with LogicAnalyzer's firmware")
    })?;
    if version.0 < LOWEST_MAJOR {
        return Err(format!(
            "its LogicAnalyzer firmware is {}.{}: sigNIMA speaks to {LOWEST_MAJOR}.0 and later, flashed from LogicAnalyzer's releases",
            version.0, version.1
        ));
    }
    let find = |key: &str| lines.iter().find(|line| line.starts_with(key));
    Ok(Info {
        board,
        version,
        max_rate: value_of(find("FREQ:"), "FREQ")?,
        buffer: value_of(find("BUFFER:"), "BUFFER")?,
        channels: value_of(find("CHANNELS:"), "CHANNELS")? as u32,
    })
}

/// Asks the Pico what it is.
pub fn identify<P: Read + Write>(port: &mut P) -> Result<Info, String> {
    identify_with(&mut Link {
        port,
        kept: VecDeque::new(),
    })
}

/// Captures once: asks the Pico what it is, starts it, waits for its trigger and reads its memory back.
pub fn capture<P: Read + Write>(
    port: &mut P,
    setup: &Setup,
    stop: &Arc<AtomicBool>,
    progress: &dyn Fn(&Progress),
) -> Result<(Capture, Progress), String> {
    let mut link = Link {
        port,
        kept: VecDeque::new(),
    };
    let info = identify_with(&mut link)?;
    let name = info.name();
    if setup.rate > info.max_rate {
        let turbo = if setup.rate <= info.max_rate * 2 {
            ", twice that with its turbo firmware"
        } else {
            ""
        };
        return Err(format!(
            "{name} samples at {} at most{turbo}",
            rate_text(info.max_rate)
        ));
    }
    if setup.rate < info.min_rate() {
        return Err(format!(
            "{name} samples at {} at least",
            rate_text(info.min_rate())
        ));
    }
    let channels = match setup.channels {
        0..=8 => 8,
        9..=16 => 16,
        _ => 24,
    }
    .min(info.channels as usize);
    let start = start_of(setup.trigger.as_ref())?;
    let most = info.most_samples(channels);
    // With no trigger, the two samples taken before the start are left out: its
    // firmware clears its memory first, so they may be nothing it read. They take room too.
    let samples = setup
        .samples
        .clamp(16, if start == Start::Now { most - 2 } else { most });
    // A tenth before the trigger, as far as its firmware keeps; with none, two samples it leaves out.
    let (mut before, mut after) = match start {
        Start::Now => (2, samples),
        _ => {
            let before = (samples / 10).clamp(2, most / 10);
            (before, samples - before)
        }
    };
    // A pattern is seen a few of its clock's cycles late: its own app takes them from after into before.
    if let Start::Pattern { count, .. } = start {
        let cycles = if count <= 5 { 3.0 } else { 5.0 };
        let late = (setup.rate as f64 / info.max_rate as f64 * cycles + 0.3).round() as u64;
        before += late;
        after = after.saturating_sub(late).max(2);
    }
    let mut command = vec![1];
    command.extend_from_slice(&request(
        start,
        &info,
        setup.rate,
        channels,
        before as u32,
        after as u32,
    ));
    link.send(&frame(&command))?;
    match link.line(Instant::now() + ANSWER_WAIT).as_deref() {
        Some("CAPTURE_STARTED") => {}
        Some("CAPTURE_ERROR") => {
            return Err(format!(
                "{name} would not take this capture: {} samples of {channels} channels at {} a second",
                before + after,
                setup.rate
            ));
        }
        Some(other) => return Err(format!("{name} answered \"{other}\" to the capture")),
        None => return Err(format!("{name} did not answer the capture")),
    }

    let mut now = Progress {
        state: if start == Start::Now {
            format!("{name}: capturing")
        } else {
            format!("{name}: waiting for the trigger")
        },
        ..Progress::default()
    };
    progress(&now);
    let started = Instant::now();
    // How many samples come: the four bytes it sends once it is done.
    while link.kept.len() < 4 {
        if stop.load(Ordering::Relaxed) {
            // Any byte stops it.
            let _ = link.send(&[0xFF]);
            return Err(if start == Start::Now {
                "stopped before the Pico sent its samples".into()
            } else {
                "stopped before the trigger came".into()
            });
        }
        if !link.fill(Instant::now() + Duration::from_millis(100))? {
            now.seconds = started.elapsed().as_secs_f64();
            progress(&now);
        }
    }
    let count = link.take(4);
    let length = u64::from(u32::from_le_bytes([count[0], count[1], count[2], count[3]]));
    if length != before + after {
        return Err(format!(
            "{name} sent {length} samples, not the {} asked for",
            before + after
        ));
    }
    let unit = bytes_per_sample(channels);
    let wanted = length as usize * unit;
    let mut data: Vec<u8> = Vec::with_capacity(wanted);
    let mut told = Instant::now();
    now.state = format!("{name}: receiving");
    while data.len() < wanted {
        if stop.load(Ordering::Relaxed) {
            return Err("stopped before the Pico sent all its samples".into());
        }
        if link.kept.is_empty() && !link.fill(Instant::now() + Duration::from_millis(2000))? {
            return Err(format!(
                "{name} stopped sending, at {} of {length} samples",
                data.len() / unit
            ));
        }
        data.extend(link.take(wanted - data.len()));
        if told.elapsed() >= Duration::from_millis(250) {
            told = Instant::now();
            now.samples = (data.len() / unit) as u64;
            now.seconds = started.elapsed().as_secs_f64();
            progress(&now);
        }
    }
    // With no trigger, the samples before the start are left out.
    let skip = if start == Start::Now {
        before as usize
    } else {
        0
    };
    let names: Vec<String> = (0..channels).map(|index| format!("D{index}")).collect();
    let mut builder = EdgeBuilder::new(names);
    builder.push_bytes(&data[skip * unit..], unit);
    let kept = length - skip as u64;
    let capture = builder.finish(setup.rate, kept);
    now.state = if setup.samples > samples {
        format!("{name}: done, as many samples as it holds for {channels} channels")
    } else {
        format!("{name}: done")
    };
    now.samples = kept;
    now.seconds = started.elapsed().as_secs_f64();
    now.edges = capture
        .channels
        .iter()
        .map(|channel| channel.edges.len() as u64)
        .sum();
    Ok((capture, now))
}

/// A Pico in memory, for tests: it answers as its firmware does, and its samples
/// are each one's place, from 0. One that never triggers waits until a byte comes.
pub struct FakePico {
    pub info: Info,
    pub triggers: bool,
    received: Vec<u8>,
    out: VecDeque<u8>,
    /// The last capture request.
    pub request: Option<[u8; 48]>,
    /// Whether a byte stopped a capture.
    pub stopped: bool,
    waiting: bool,
    /// Bytes it sends before its next answer, as the end of a capture stopped as it was done.
    pub late: Vec<u8>,
}

impl FakePico {
    pub fn new(info: Info, triggers: bool) -> Self {
        Self {
            info,
            triggers,
            received: Vec::new(),
            out: VecDeque::new(),
            request: None,
            stopped: false,
            waiting: false,
            late: Vec::new(),
        }
    }

    fn answer(&mut self, command: &[u8]) {
        self.out.extend(std::mem::take(&mut self.late));
        let line = |out: &mut VecDeque<u8>, text: String| out.extend(text.into_bytes());
        match command.first() {
            Some(0) => {
                let info = &self.info;
                line(
                    &mut self.out,
                    format!(
                        "LOGIC_ANALYZER_{}_V{}_{}\nFREQ:{}\nBLASTFREQ:{}\nBUFFER:{}\nCHANNELS:{}\n",
                        info.board,
                        info.version.0,
                        info.version.1,
                        info.max_rate,
                        info.max_rate * 2,
                        info.buffer,
                        info.channels
                    ),
                );
            }
            Some(1) if command.len() == 49 => {
                let mut request = [0u8; 48];
                request.copy_from_slice(&command[1..]);
                self.request = Some(request);
                line(&mut self.out, "CAPTURE_STARTED\n".into());
                if !self.triggers {
                    self.waiting = true;
                    return;
                }
                let word = |at: usize| {
                    u32::from_le_bytes([
                        request[at],
                        request[at + 1],
                        request[at + 2],
                        request[at + 3],
                    ])
                };
                let length = word(36) + word(40);
                let unit = [1, 2, 4][usize::from(request[46].min(2))];
                self.out.extend(length.to_le_bytes());
                for index in 0..length {
                    self.out.extend(&index.to_le_bytes()[..unit]);
                }
                self.out.push_back(0);
            }
            _ => line(&mut self.out, "ERR_UNKNOWN_MSG\n".into()),
        }
    }
}

impl Read for FakePico {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = buffer.len().min(self.out.len());
        for (place, byte) in buffer.iter_mut().zip(self.out.drain(..count)) {
            *place = byte;
        }
        Ok(count)
    }
}

impl Write for FakePico {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        for &byte in bytes {
            if self.waiting {
                // Any byte stops a capture waiting for its trigger.
                self.waiting = false;
                self.stopped = true;
                continue;
            }
            self.received.push(byte);
            if self.received.len() == 1 && byte != 0x55 || self.received.len() == 2 && byte != 0xAA
            {
                self.received.clear();
            } else if self.received.len() > 3 && self.received.ends_with(&[0xAA, 0x55]) {
                let inside = &self.received[2..self.received.len() - 2];
                let mut command = Vec::new();
                let mut bytes = inside.iter();
                while let Some(&byte) = bytes.next() {
                    command.push(if byte == 0xF0 {
                        bytes.next().map_or(0, |&next| next ^ 0xF0)
                    } else {
                        byte
                    });
                }
                self.received.clear();
                self.answer(&command);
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

    fn pico() -> Info {
        Info {
            board: "PICO_2".into(),
            version: (6, 5),
            max_rate: 100_000_000,
            buffer: 128 * 3 * 1024,
            channels: 24,
        }
    }

    fn levels(conditions: &[(usize, When)]) -> Trigger {
        Trigger {
            conditions: conditions
                .iter()
                .map(|&(channel, when)| Condition { channel, when })
                .collect(),
            analog: None,
        }
    }

    #[test]
    fn a_frame_escapes_its_own_bytes() {
        assert_eq!(
            frame(&[0, 0x55, 0xAA, 0xF0, 7]),
            [
                0x55, 0xAA, 0, 0xF0, 0xA5, 0xF0, 0x5A, 0xF0, 0x00, 7, 0xAA, 0x55
            ]
        );
        assert_eq!(frame(&[0]), [0x55, 0xAA, 0, 0xAA, 0x55]);
    }

    #[test]
    fn a_pico_says_what_it_is() {
        let info = identify(&mut FakePico::new(pico(), true)).unwrap();
        assert_eq!(info, pico());
        assert_eq!(info.name(), "Pico 2 with LogicAnalyzer 6.5");
        assert_eq!(info.most_samples(8), 393_216);
        assert_eq!(info.most_samples(24), 98_304);
        assert_eq!(info.min_rate(), 3052);
        assert_eq!(
            board_and_version("LOGIC_ANALYZER_W_V6_0"),
            Some(("W".into(), (6, 0)))
        );
        // The samples of a capture done as it was stopped, still coming: passed over.
        let mut late = FakePico::new(pico(), true);
        late.late = vec![0x00, 0xFF, b'\n', 0x13, 0x0A, 0x7F, 0x80];
        assert_eq!(identify(&mut late).unwrap(), pico());
        let mut old = pico();
        old.version = (5, 1);
        assert!(
            identify(&mut FakePico::new(old, true))
                .unwrap_err()
                .contains("6.0 and later")
        );
    }

    #[test]
    fn triggers_are_levels_on_one_channel_or_next_to_each_other() {
        assert_eq!(start_of(None), Ok(Start::Now));
        assert_eq!(
            start_of(Some(&levels(&[(20, When::Low)]))),
            Ok(Start::Level {
                channel: 20,
                high: false
            })
        );
        // D4 high, D5 low, D6 high: a pattern of three from D4.
        assert_eq!(
            start_of(Some(&levels(&[
                (6, When::High),
                (4, When::High),
                (5, When::Low)
            ]))),
            Ok(Start::Pattern {
                base: 4,
                count: 3,
                value: 0b101
            })
        );
        assert!(
            start_of(Some(&levels(&[(0, When::Rise)])))
                .unwrap_err()
                .contains("not on edges")
        );
        assert!(start_of(Some(&levels(&[(0, When::High), (2, When::High)]))).is_err());
        assert!(start_of(Some(&levels(&[(15, When::High), (16, When::High)]))).is_err());
    }

    #[test]
    fn a_request_is_laid_out_as_the_firmware_s_struct() {
        let bytes = request(
            Start::Pattern {
                base: 2,
                count: 8,
                value: 0x00A5,
            },
            &pico(),
            10_000_000,
            16,
            100,
            900,
        );
        assert_eq!(&bytes[..6], &[1, 2, 8, 0, 0xA5, 0]);
        assert_eq!(&bytes[6..22], &(0..16).collect::<Vec<u8>>()[..]);
        assert_eq!(bytes[22..30], [0; 8]);
        assert_eq!(bytes[30], 16);
        assert_eq!(&bytes[32..36], &10_000_000u32.to_le_bytes());
        assert_eq!(&bytes[36..40], &100u32.to_le_bytes());
        assert_eq!(&bytes[40..44], &900u32.to_le_bytes());
        assert_eq!(&bytes[44..48], &[0, 0, 1, 0]);
        // No trigger: its trigger input, low.
        let now = request(Start::Now, &pico(), 1_000_000, 8, 2, 1000);
        assert_eq!(&now[..3], &[0, 24, 1]);
        assert_eq!(now[46], 0);
        // Up to five channels take the fast trigger.
        let fast = request(
            Start::Pattern {
                base: 0,
                count: 5,
                value: 1,
            },
            &pico(),
            1_000_000,
            24,
            2,
            1000,
        );
        assert_eq!((fast[0], fast[46]), (2, 2));
    }

    #[test]
    fn a_capture_with_no_trigger_starts_at_once() {
        let mut fake = FakePico::new(pico(), true);
        let setup = Setup {
            rate: 1_000_000,
            samples: 1000,
            channels: 16,
            trigger: None,
        };
        let stop = Arc::new(AtomicBool::new(false));
        let (capture, progress) = capture(&mut fake, &setup, &stop, &|_| {}).unwrap();
        assert_eq!(progress.state, "Pico 2 with LogicAnalyzer 6.5: done");
        assert_eq!(capture.samples, 1000);
        assert_eq!(capture.channels.len(), 16);
        // The two samples before the start are left out: the first kept is 2, so D1 starts high.
        assert!(!capture.channels[0].initial && capture.channels[1].initial);
        assert_eq!(&capture.channels[0].edges[..3], &[1, 2, 3]);
        assert_eq!(fake.request.unwrap()[46], 1);
    }

    #[test]
    fn a_triggered_capture_keeps_a_tenth_before_it() {
        let mut fake = FakePico::new(pico(), true);
        let setup = Setup {
            rate: 1_000_000,
            samples: 1000,
            channels: 8,
            trigger: Some(levels(&[(3, When::High)])),
        };
        let stop = Arc::new(AtomicBool::new(false));
        let (capture, _) = capture(&mut fake, &setup, &stop, &|_| {}).unwrap();
        assert_eq!(capture.samples, 1000);
        let request = fake.request.unwrap();
        assert_eq!(&request[..3], &[0, 3, 0]);
        assert_eq!(&request[36..44], &[100, 0, 0, 0, 132, 3, 0, 0]);
        // More than its memory holds for 24 channels: as many as it does.
        let mut fake = FakePico::new(pico(), true);
        let wide = Setup {
            samples: 1_000_000,
            channels: 24,
            trigger: None,
            ..setup
        };
        let (capture, progress) = super::capture(&mut fake, &wide, &stop, &|_| {}).unwrap();
        assert_eq!(capture.samples, 98_304 - 2);
        assert!(progress.state.contains("as many samples as it holds"));
        // With a trigger, all its memory: nothing is left out.
        let mut fake = FakePico::new(pico(), true);
        let triggered = Setup {
            trigger: Some(levels(&[(3, When::High)])),
            ..wide
        };
        let (capture, progress) = super::capture(&mut fake, &triggered, &stop, &|_| {}).unwrap();
        assert_eq!(capture.samples, 98_304);
        assert!(progress.state.contains("as many samples as it holds"));
    }

    #[test]
    fn a_stop_while_it_waits_is_sent_to_it() {
        let mut fake = FakePico::new(pico(), false);
        let setup = Setup {
            rate: 1_000_000,
            samples: 1000,
            channels: 8,
            trigger: Some(levels(&[(0, When::High)])),
        };
        let stop = Arc::new(AtomicBool::new(true));
        let problem = capture(&mut fake, &setup, &stop, &|_| {}).unwrap_err();
        assert_eq!(problem, "stopped before the trigger came");
        assert!(fake.stopped);
        // Rates it cannot take are said before anything starts.
        let fast = Setup {
            rate: 200_000_000,
            ..setup
        };
        assert_eq!(
            capture(&mut FakePico::new(pico(), true), &fast, &stop, &|_| {}).unwrap_err(),
            "Pico 2 with LogicAnalyzer 6.5 samples at 100 MHz at most, twice that with its turbo firmware"
        );
    }
}
