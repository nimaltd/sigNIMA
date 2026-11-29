//! Every analyzer sigrok supports, through `sigrok-cli`, run as a program of
//! its own when the user has it installed: sigNIMA does not link libsigrok.
//!
//! `sigrok-cli --scan` lists what is plugged in, `-d <device> --show` says a
//! device's logic channels and sample rates, and a capture runs it with the
//! rate, the length and the logic channels, writing raw samples to its output
//! (`-O binary`), which are turned into edges as they come. A capture until
//! stopped runs `--continuous` and is ended by stopping the program.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError, RwLock};
use std::time::{Duration, Instant};

use crate::capture::{Capture, EdgeBuilder};
use crate::files::parse_rate;
use crate::fx2::Progress;
use crate::trigger::{Level, Trigger, Waiting, When};

/// How long a scan or a look at a device may take: some drivers wait on their hardware.
const ASK_TIMEOUT: Duration = Duration::from_secs(20);

/// The lowest rate offered for a device that takes any rate in a range.
const RANGE_LOWEST: u64 = 1_000;

/// An analyzer `sigrok-cli` found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Device {
    /// What `-d` takes: the driver, and where it is, as `fx2lafw:conn=1.5`.
    pub spec: String,
    /// As the driver names it: "Saleae Logic", "Demo device".
    pub name: String,
    /// Its logic channels, by their names, in their order.
    pub channels: Vec<String>,
    /// Its analog channels, by their names: its other channels.
    pub analog: Vec<String>,
    /// The sample rates it takes, slowest first.
    pub rates: Vec<u64>,
}

impl Device {
    /// The driver: the spec up to its first colon, as "fx2lafw".
    pub fn driver(&self) -> &str {
        self.spec.split(':').next().unwrap_or(&self.spec)
    }
}

/// Where `sigrok-cli` is: `SIGROK_CLI` when it is set, then the folders in
/// PATH, then where its installers and PulseView's put it on each OS.
pub fn find() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("SIGROK_CLI").map(PathBuf::from)
        && path.is_file()
    {
        return Some(path);
    }
    let name = if cfg!(windows) {
        "sigrok-cli.exe"
    } else {
        "sigrok-cli"
    };
    let in_path = std::env::var_os("PATH")
        .map(|paths| {
            std::env::split_paths(&paths)
                .map(|folder| folder.join(name))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let known: Vec<PathBuf> = if cfg!(windows) {
        ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"]
            .iter()
            .filter_map(std::env::var_os)
            .map(|folder| {
                PathBuf::from(folder)
                    .join("sigrok")
                    .join("sigrok-cli")
                    .join(name)
            })
            .collect()
    } else if cfg!(target_os = "macos") {
        [
            "/opt/homebrew/bin/sigrok-cli",
            "/usr/local/bin/sigrok-cli",
            "/Applications/sigrok-cli.app/Contents/MacOS/sigrok-cli",
            "/Applications/PulseView.app/Contents/MacOS/sigrok-cli",
        ]
        .iter()
        .map(PathBuf::from)
        .collect()
    } else {
        ["/usr/bin/sigrok-cli", "/usr/local/bin/sigrok-cli"]
            .iter()
            .map(PathBuf::from)
            .collect()
    };
    in_path.into_iter().chain(known).find(|path| path.is_file())
}

/// `sigrok-cli` started as a program of its own: no window of its own on Windows, nothing to read.
fn command(cli: &Path) -> Command {
    let mut command = Command::new(cli);
    command.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: no console flashes up beside the app.
        command.creation_flags(0x0800_0000);
    }
    command
}

/// Runs `sigrok-cli` with `args` and gives what it wrote, stopping it after `ASK_TIMEOUT`.
fn ask(cli: &Path, args: &[&str]) -> Result<String, String> {
    let mut child = command(cli)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not run {}: {error}", cli.display()))?;
    let out = read_all(child.stdout.take());
    let err = read_all(child.stderr.take());
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            break status;
        }
        if started.elapsed() > ASK_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "sigrok-cli {} took over {} s",
                args.join(" "),
                ASK_TIMEOUT.as_secs()
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let out = out.join().unwrap_or_default();
    let err = err.join().unwrap_or_default();
    if !status.success() && out.trim().is_empty() {
        return Err(last_lines(&err).unwrap_or_else(|| format!("sigrok-cli ended with {status}")));
    }
    Ok(out)
}

/// Reads a pipe to its end on a thread of its own, so neither pipe fills while the other is read.
fn read_all<R: Read + Send + 'static>(pipe: Option<R>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut text = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut text);
        }
        String::from_utf8_lossy(&text).into_owned()
    })
}

/// The last lines of what `sigrok-cli` said went wrong, as one line.
fn last_lines(text: &str) -> Option<String> {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let start = lines.len().saturating_sub(2);
    (!lines.is_empty()).then(|| lines[start..].join(" "))
}

/// The version `sigrok-cli --version` says: "0.7.2".
pub fn version(cli: &Path) -> Result<String, String> {
    parse_version(&ask(cli, &["--version"])?)
        .ok_or_else(|| "this program did not say it is sigrok-cli".into())
}

pub fn parse_version(text: &str) -> Option<String> {
    let first = text.lines().next()?.trim();
    first
        .strip_prefix("sigrok-cli ")
        .map(|version| version.trim().to_string())
}

/// What `--scan` lists: each device's spec, name and channels, its analog ones too.
pub fn parse_scan(text: &str) -> Vec<(String, String, Vec<String>)> {
    text.lines()
        .filter_map(|line| {
            let (spec, rest) = line.trim().split_once(" - ")?;
            let (name, channels) = match rest.rsplit_once(" with ") {
                Some((name, channels)) if channels.contains("channel") => (name, channels),
                _ => (rest, ""),
            };
            let channels = channels
                .split_once(':')
                .map(|(_, names)| names.split_whitespace().map(String::from).collect())
                .unwrap_or_default();
            (!spec.contains(' ')).then(|| (spec.to_string(), name.trim().to_string(), channels))
        })
        .collect()
}

/// What `-d <device> --show` says of its logic channels, when it has a group of them, and its rates.
pub fn parse_show(text: &str) -> (Option<Vec<String>>, Vec<u64>) {
    let mut logic = None;
    let mut rates = Vec::new();
    let mut listing = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if listing {
            // The list of rates goes on as long as its lines are indented further.
            if line.starts_with("      ") {
                if let Some(rate) = parse_rate(trimmed.trim_end_matches("(current)")) {
                    rates.push(rate);
                }
                continue;
            }
            listing = false;
        }
        if let Some(names) = trimmed.strip_prefix("Logic: channels ") {
            logic = Some(names.split_whitespace().map(String::from).collect());
        } else if trimmed.starts_with("samplerate - supported samplerates") {
            listing = true;
        } else if let Some(range) = trimmed.strip_prefix("samplerate (") {
            // "1 Hz - 1 GHz in steps of 1 Hz)": any rate in the range, offered in steps of 1, 2 and 5.
            let range = range.split(" in steps").next().unwrap_or(range);
            if let Some((low, high)) = range.trim_end_matches(')').split_once(" - ")
                && let (Some(low), Some(high)) = (parse_rate(low), parse_rate(high))
            {
                rates = rates_between(low.max(RANGE_LOWEST), high);
            }
        }
    }
    rates.sort_unstable();
    rates.dedup();
    (logic, rates)
}

/// The rates of 1, 2 and 5 times a power of ten from `low` to `high`.
pub fn rates_between(low: u64, high: u64) -> Vec<u64> {
    let mut rates = Vec::new();
    let mut power = 1u64;
    while power <= high {
        for step in [1, 2, 5] {
            let rate = power * step;
            if (low..=high).contains(&rate) {
                rates.push(rate);
            }
        }
        power = match power.checked_mul(10) {
            Some(next) => next,
            None => break,
        };
    }
    rates
}

/// The analyzers `sigrok-cli` finds, each with its logic channels and rates.
/// One with no logic channels, a scope or a meter, is left out.
pub fn scan(cli: &Path) -> Result<Vec<Device>, String> {
    let mut devices = Vec::new();
    for (spec, name, channels) in parse_scan(&ask(cli, &["--scan"])?) {
        let (logic, rates) = match ask(cli, &["-d", &spec, "--show"]) {
            Ok(text) => parse_show(&text),
            Err(_) => (None, Vec::new()),
        };
        // With no group of logic channels named, the ones named D0, D1 and on are logic, or else all.
        let all = channels.clone();
        let channels = logic.unwrap_or_else(|| {
            let named: Vec<String> = channels
                .iter()
                .filter(|name| {
                    name.strip_prefix('D')
                        .is_some_and(|number| number.parse::<u32>().is_ok())
                })
                .cloned()
                .collect();
            if named.is_empty() { channels } else { named }
        });
        let analog: Vec<String> = all
            .into_iter()
            .filter(|name| !channels.contains(name))
            .collect();
        if channels.is_empty() || rates.is_empty() {
            continue;
        }
        devices.push(Device {
            spec,
            name,
            channels,
            analog,
            rates,
        });
    }
    Ok(devices)
}

/// A capture through `sigrok-cli`.
#[derive(Clone, Debug)]
pub struct Setup {
    pub device: String,
    pub rate: u64,
    /// Samples to take; 0 runs until stopped.
    pub samples: u64,
    /// The logic channels, by their names: bit n of a sample is the nth of them.
    pub channels: Vec<String>,
    /// The analog channels to take too, by their names. With any, sigrok-cli
    /// writes a session file, read once it is done, rather than samples as they come.
    pub analog: Vec<String>,
    /// When the capture starts, found in the samples as they come, as for an FX2 board.
    pub trigger: Option<Trigger>,
}

impl Setup {
    /// What `sigrok-cli` is run with.
    pub fn args(&self) -> Vec<String> {
        let mut args = vec![
            "-d".to_string(),
            self.device.clone(),
            "--config".into(),
            format!("samplerate={}", self.rate),
            "--channels".into(),
            self.channels.join(","),
            "-O".into(),
            "binary".into(),
        ];
        // With a trigger, the samples before it come too: it runs until it is stopped, once the capture is whole.
        if self.samples == 0 || self.trigger.is_some() {
            args.push("--continuous".into());
        } else {
            args.push("--samples".into());
            args.push(self.samples.to_string());
        }
        args
    }

    /// Bytes a sample: one for every eight channels.
    pub fn unit(&self) -> usize {
        self.channels.len().div_ceil(8).max(1)
    }

    /// The analog level its trigger waits for, which sigNIMA looks for itself.
    fn level(&self) -> Option<Level> {
        self.trigger
            .as_ref()
            .and_then(|trigger| trigger.analog)
            .filter(|level| level.channel < self.analog.len())
    }

    /// What `sigrok-cli` is run with to take analog channels too: into a session
    /// file, with sigrok's own trigger, as `D0=r,D3=1`. With an analog level in
    /// the trigger, which sigrok's soft trigger does not take, it takes twice the
    /// length and no trigger: sigNIMA looks for it in what comes.
    pub fn file_args(&self, file: &Path) -> Vec<String> {
        let ours = self.level().is_some();
        let mut args = vec![
            "-d".to_string(),
            self.device.clone(),
            "--config".into(),
            format!("samplerate={}", self.rate),
            "--channels".into(),
            self.channels
                .iter()
                .chain(&self.analog)
                .cloned()
                .collect::<Vec<_>>()
                .join(","),
            "--samples".into(),
            (if ours { self.samples * 2 } else { self.samples }).to_string(),
        ];
        if let Some(trigger) = self
            .trigger
            .as_ref()
            .filter(|trigger| !ours && !trigger.is_empty())
        {
            let said: Vec<String> = trigger
                .conditions
                .iter()
                .filter_map(|condition| {
                    let name = self.channels.get(condition.channel)?;
                    let letter = match condition.when {
                        When::Rise => "r",
                        When::Fall => "f",
                        When::Edge => "e",
                        When::High => "1",
                        When::Low => "0",
                    };
                    Some(format!("{name}={letter}"))
                })
                .collect();
            args.push("--triggers".into());
            args.push(said.join(","));
        }
        args.push("-o".into());
        args.push(file.display().to_string());
        args
    }
}

/// Captures through `sigrok-cli` with analog channels: it writes a session
/// file, which is read once it is done. Nothing shows while it runs, and it
/// takes a length: stopped, a file half written is no file.
///
/// With an analog level in the trigger, each run takes twice the length, and
/// the level is looked for where a tenth of the length comes before it and the
/// rest after: runs go on until it is found, as a scope waits for its trigger.
/// What comes while sigrok-cli starts again is not seen.
fn capture_to_file(
    cli: &Path,
    setup: &Setup,
    stop: &Arc<AtomicBool>,
    progress: &dyn Fn(&Progress),
) -> Result<(Capture, Progress), String> {
    if setup.samples == 0 {
        return Err("with analog channels, a capture through sigrok-cli needs a length: their samples come at its end".into());
    }
    let started = Instant::now();
    let level = setup.level();
    let before = setup.samples / 10;
    let mut now = Progress::default();
    let mut runs = 0u64;
    // The last run, with the trigger not in it, kept for a stop.
    let mut last: Option<Capture> = None;
    loop {
        now.state = match (level, runs) {
            (None, _) => "Capturing: with analog channels, the samples come at the end".into(),
            (Some(_), 0) => "Waiting for the trigger".into(),
            (Some(_), runs) => format!(
                "Waiting for the trigger: not in {runs} run{}",
                if runs == 1 { "" } else { "s" }
            ),
        };
        let run = run_to_file(cli, setup, stop, &mut || {
            now.seconds = started.elapsed().as_secs_f64();
            progress(&now);
        })?;
        let Some(mut capture) = run else {
            return match last {
                Some(capture) => Ok(done(
                    capture,
                    now,
                    started,
                    "Stopped before the trigger came: the last run is kept",
                )),
                None => Err(
                    "stopped: with analog channels, what came is only had at the end".to_string(),
                ),
            };
        };
        // sigrok-cli names the rate in the file; the one asked for is what was taken.
        if capture.sample_rate == 0 {
            capture.sample_rate = setup.rate;
        }
        let (Some(_), Some(trigger)) = (level, setup.trigger.as_ref()) else {
            return Ok(done(capture, now, started, "Done"));
        };
        let after = setup.samples - before;
        let to = capture.samples.saturating_sub(after) + 1;
        if let Some(at) = trigger.find_in(&capture, before, to) {
            let from = at - before;
            return Ok(done(
                capture.part(from, from + setup.samples),
                now,
                started,
                "Done",
            ));
        }
        runs += 1;
        last = Some(capture.part(0, setup.samples));
    }
}

/// A capture through sigrok-cli done: what it came to, told.
fn done(capture: Capture, mut now: Progress, started: Instant, state: &str) -> (Capture, Progress) {
    now.samples = capture.samples;
    now.edges = capture
        .channels
        .iter()
        .map(|channel| channel.edges.len() as u64)
        .sum();
    now.seconds = started.elapsed().as_secs_f64();
    now.state = state.into();
    (capture, now)
}

/// Runs `sigrok-cli` once into a session file and reads it: None when stopped
/// before it was done. `tick` is called every so often while it runs.
fn run_to_file(
    cli: &Path,
    setup: &Setup,
    stop: &Arc<AtomicBool>,
    tick: &mut dyn FnMut(),
) -> Result<Option<Capture>, String> {
    let file = std::env::temp_dir().join(format!(
        "signima-sigrok-{}-{}.sr",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |time| time.as_nanos())
    ));
    let mut child = command(cli)
        .args(setup.file_args(&file))
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not run {}: {error}", cli.display()))?;
    let errors = read_all(child.stderr.take());
    let status = loop {
        if let Ok(Some(status)) = child.try_wait() {
            break Some(status);
        }
        if stop.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        tick();
        std::thread::sleep(Duration::from_millis(250));
    };
    let said = errors.join().unwrap_or_default();
    let read = match status {
        None => Ok(None),
        Some(status) if !status.success() => {
            Err(last_lines(&said).unwrap_or_else(|| "sigrok-cli stopped early".into()))
        }
        Some(_) => crate::files::open(&file).map(Some),
    };
    let _ = std::fs::remove_file(&file);
    read
}

/// Captures through `sigrok-cli`, its samples turned into edges as they come.
/// Stopped, what came so far is kept.
pub fn capture(
    cli: &Path,
    setup: &Setup,
    stop: &Arc<AtomicBool>,
    progress: &dyn Fn(&Progress),
    live: Option<&RwLock<Capture>>,
) -> Result<(Capture, Progress), String> {
    if setup.channels.is_empty() {
        return Err("this device has no logic channels".into());
    }
    if !setup.analog.is_empty() {
        return capture_to_file(cli, setup, stop, progress);
    }
    let mut child = command(cli)
        .args(setup.args())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("could not run {}: {error}", cli.display()))?;
    let stdout = child.stdout.take().ok_or("sigrok-cli gave no output")?;
    let errors = read_all(child.stderr.take());
    // Stopping ends the program, which ends its output: the reading below then ends too.
    let child = Arc::new(Mutex::new(child));
    let watcher = {
        let child = child.clone();
        let stop = stop.clone();
        std::thread::spawn(move || {
            loop {
                let mut child = child.lock().unwrap_or_else(PoisonError::into_inner);
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                if stop.load(Ordering::Relaxed) {
                    let _ = child.kill();
                    return;
                }
                drop(child);
                std::thread::sleep(Duration::from_millis(50));
            }
        })
    };
    let mut builder = EdgeBuilder::new(setup.channels.clone());
    let read = read_samples(stdout, setup, &mut builder, progress, live);
    // Whole, or stopped: either way sigrok-cli is done.
    let _ = child.lock().unwrap_or_else(PoisonError::into_inner).kill();
    let _ = watcher.join();
    let status = child
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .wait()
        .ok();
    let said = errors.join().unwrap_or_default();
    let (mut now, triggered) = read?;
    let stopped = stop.load(Ordering::Relaxed);
    let samples = builder.len() - builder.origin();
    if samples == 0 {
        return Err(last_lines(&said).unwrap_or_else(|| {
            if stopped {
                "stopped before sigrok-cli sent any samples".into()
            } else {
                "sigrok-cli sent no samples".into()
            }
        }));
    }
    now.samples = samples;
    let whole = setup.samples > 0 && samples >= setup.samples;
    now.state = if !triggered {
        "Stopped before the trigger came: the last of what came is kept".into()
    } else if stopped || whole || status.is_some_and(|status| status.success()) {
        "Done".into()
    } else {
        last_lines(&said).unwrap_or_else(|| "sigrok-cli stopped early".into())
    };
    let came = builder.len();
    let capture = builder.finish(setup.rate, came);
    now.edges = capture
        .channels
        .iter()
        .map(|channel| channel.edges.len() as u64)
        .sum();
    Ok((capture, now))
}

/// Reads raw samples of `setup.unit()` bytes each to the end, into `builder`, telling how it goes, and
/// bringing `live`, the copy shown while it runs, up to them.
pub fn read_samples<R: Read>(
    mut reader: R,
    setup: &Setup,
    builder: &mut EdgeBuilder,
    progress: &dyn Fn(&Progress),
    live: Option<&RwLock<Capture>>,
) -> Result<(Progress, bool), String> {
    let unit = setup.unit();
    let mut waiting = Waiting::new(setup.trigger.clone(), setup.samples, setup.rate);
    let mut buffer = vec![0u8; 1 << 20];
    // A sample cut in two by a read waits here for the rest of it.
    let mut kept = 0usize;
    let started = Instant::now();
    let mut told = Instant::now();
    let state = |waiting: &Waiting| {
        if waiting.triggered() {
            "Capturing".to_string()
        } else {
            "Waiting for the trigger".to_string()
        }
    };
    let mut now = Progress {
        state: state(&waiting),
        ..Progress::default()
    };
    progress(&now);
    let mut done = false;
    while !done {
        let count = match reader.read(&mut buffer[kept..]) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(format!("could not read from sigrok-cli: {error}")),
        };
        let have = kept + count;
        let room = usize::try_from(waiting.room(builder).saturating_mul(unit as u64))
            .unwrap_or(usize::MAX);
        let whole = (have - have % unit).min(room);
        builder.push_bytes(&buffer[..whole], unit);
        buffer.copy_within(whole..have, 0);
        kept = have - whole;
        done = waiting.after_samples(builder);
        if told.elapsed() >= Duration::from_millis(250) {
            told = Instant::now();
            if let Some(live) = live
                && waiting.triggered()
            {
                builder.publish(&mut live.write().unwrap_or_else(PoisonError::into_inner));
            }
            now.samples = if waiting.triggered() {
                builder.len() - builder.origin()
            } else {
                0
            };
            now.seconds = started.elapsed().as_secs_f64();
            now.state = state(&waiting);
            progress(&now);
        }
    }
    now.samples = builder.len() - builder.origin();
    now.seconds = started.elapsed().as_secs_f64();
    Ok((now, waiting.triggered()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCAN: &str = "The following devices were found:
demo - Demo device with 13 channels: D0 D1 D2 D3 D4 D5 D6 D7 A0 A1 A2 A3 A4
fx2lafw:conn=1.5 - Saleae Logic [S/N: Saleae Logic] with 8 channels: D0 D1 D2 D3 D4 D5 D6 D7
";

    const SHOW_DEMO: &str = "Driver functions:
    Demo device
    Logic analyzer
    Oscilloscope
Scan options:
    logic_channels
demo - Demo device with 13 channels: D0 D1 D2 D3 D4 D5 D6 D7 A0 A1 A2 A3 A4
Channel groups:
    Logic: channels D0 D1 D2 D3 D4 D5 D6 D7
    Analog: channels A0 A1 A2 A3 A4
    A0: channel A0
Supported configuration options across all channel groups:
    continuous: on, off
    limit_samples: 0 (current)
    samplerate (1 Hz - 1 GHz in steps of 1 Hz)
    Supported triggers: 0 1 r f e
";

    const SHOW_FX2: &str = "Driver functions:
    Logic analyzer
fx2lafw:conn=1.5 - Saleae Logic [S/N: Saleae Logic] with 8 channels: D0 D1 D2 D3 D4 D5 D6 D7
Channel groups:
    Logic: channels D0 D1 D2 D3 D4 D5 D6 D7
Supported configuration options across all channel groups:
    continuous: on, off
    conn: 1.5 (current)
    samplerate - supported samplerates:
      20 kHz (current)
      25 kHz
      1 MHz
      24 MHz
      48 MHz
    Supported triggers: 0 1 r f e
    captureratio: 0 (current)
";

    #[test]
    fn the_version_is_read_from_the_first_line() {
        let text = "sigrok-cli 0.7.2\n\nLibraries and features:\n- libsigrok 0.5.2/5:1:1\n";
        assert_eq!(parse_version(text).as_deref(), Some("0.7.2"));
        assert_eq!(parse_version("PulseView 0.4.2\n"), None);
    }

    #[test]
    fn a_scan_lists_each_device_with_its_channels() {
        let found = parse_scan(SCAN);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].0, "demo");
        assert_eq!(found[0].1, "Demo device");
        assert_eq!(found[0].2.len(), 13);
        assert_eq!(found[1].0, "fx2lafw:conn=1.5");
        assert_eq!(found[1].1, "Saleae Logic [S/N: Saleae Logic]");
        assert_eq!(found[1].2, ["D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7"]);
        assert!(parse_scan("The following devices were found:\n").is_empty());
    }

    #[test]
    fn a_device_says_its_logic_channels_and_rates() {
        let (logic, rates) = parse_show(SHOW_FX2);
        assert_eq!(logic.unwrap().len(), 8);
        assert_eq!(rates, [20_000, 25_000, 1_000_000, 24_000_000, 48_000_000]);
        // A range is offered in steps of 1, 2 and 5, from 1 kHz.
        let (logic, rates) = parse_show(SHOW_DEMO);
        assert_eq!(
            logic.unwrap(),
            ["D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7"]
        );
        assert_eq!(rates.first(), Some(&1_000));
        assert_eq!(rates.last(), Some(&1_000_000_000));
        assert!(rates.contains(&2_000_000) && rates.contains(&50_000_000));
        assert_eq!(rates.len(), 19);
    }

    #[test]
    fn a_capture_runs_with_the_logic_channels_and_its_length() {
        let setup = Setup {
            device: "demo".into(),
            rate: 1_000_000,
            samples: 1000,
            channels: (0..8).map(|index| format!("D{index}")).collect(),
            analog: Vec::new(),
            trigger: None,
        };
        assert_eq!(
            setup.args().join(" "),
            "-d demo --config samplerate=1000000 --channels D0,D1,D2,D3,D4,D5,D6,D7 -O binary --samples 1000"
        );
        assert_eq!(setup.unit(), 1);
        let until_stopped = Setup {
            samples: 0,
            channels: (0..16).map(|index| format!("D{index}")).collect(),
            ..setup
        };
        assert!(
            until_stopped
                .args()
                .ends_with(&["--continuous".to_string()])
        );
        assert_eq!(until_stopped.unit(), 2);
        // With a trigger, the samples before it come too, and it is stopped once the capture is whole.
        let triggered = Setup {
            samples: 1000,
            trigger: Some(Trigger::default()),
            ..until_stopped
        };
        assert!(triggered.args().ends_with(&["--continuous".to_string()]));
    }

    #[test]
    fn with_analog_channels_it_writes_a_session_file_with_sigrok_s_own_trigger() {
        let setup = Setup {
            device: "demo".into(),
            rate: 1_000_000,
            samples: 1000,
            channels: vec!["D0".into(), "D1".into()],
            analog: vec!["A0".into(), "A1".into()],
            trigger: Some(Trigger {
                conditions: vec![
                    crate::trigger::Condition {
                        channel: 0,
                        when: When::Rise,
                    },
                    crate::trigger::Condition {
                        channel: 1,
                        when: When::High,
                    },
                ],
                analog: None,
            }),
        };
        assert_eq!(
            setup.file_args(Path::new("out.sr")).join(" "),
            "-d demo --config samplerate=1000000 --channels D0,D1,A0,A1 --samples 1000 --triggers D0=r,D1=1 -o out.sr"
        );
        // With an analog level, sigNIMA looks for the whole trigger in twice the length.
        let mut level = setup.clone();
        level.trigger.as_mut().unwrap().analog = Some(Level {
            channel: 1,
            when: When::Rise,
            level: 1.5,
        });
        assert_eq!(
            level.file_args(Path::new("out.sr")).join(" "),
            "-d demo --config samplerate=1000000 --channels D0,D1,A0,A1 --samples 2000 -o out.sr"
        );
    }

    /// The demo device through a real sigrok-cli, where one is: its analog
    /// channels come in the file it writes. Run with `SIGROK_CLI` set.
    #[test]
    fn the_demo_device_s_analog_channels_come_through_a_file() {
        let Some(cli) = std::env::var_os("SIGROK_CLI").map(PathBuf::from) else {
            return;
        };
        let setup = Setup {
            device: "demo".into(),
            rate: 1_000_000,
            samples: 1000,
            channels: vec!["D0".into()],
            analog: vec!["A1".into()],
            trigger: None,
        };
        let stop = Arc::new(AtomicBool::new(false));
        let (capture, progress) = capture(&cli, &setup, &stop, &|_| {}, None).unwrap();
        assert_eq!(progress.state, "Done");
        assert_eq!(capture.channels.len(), 1);
        assert_eq!(capture.analog[0].name, "A1");
        assert_eq!(capture.analog[0].values.len(), 1000);
        // Its sine swings from -10 V to 10 V.
        let (low, high) = capture.analog[0].bounds().unwrap();
        assert!(low < -9.0 && high > 9.0, "{low} {high}");
        // Waiting for it to rise through 5 V: a tenth of the capture before.
        let level = Setup {
            trigger: Some(Trigger {
                conditions: Vec::new(),
                analog: Some(Level {
                    channel: 0,
                    when: When::Rise,
                    level: 5.0,
                }),
            }),
            ..setup
        };
        let (waited, progress) = super::capture(&cli, &level, &stop, &|_| {}, None).unwrap();
        assert_eq!(progress.state, "Done");
        assert_eq!(waited.samples, 1000);
        let values = &waited.analog[0].values;
        assert!(
            values[99] <= 5.0 && values[100] > 5.0,
            "{} {}",
            values[99],
            values[100]
        );
    }

    /// Hands out its bytes a few at a time, cutting samples in two.
    struct Trickle(Vec<u8>, usize);

    impl Read for Trickle {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            let count = self.1.min(buffer.len()).min(self.0.len());
            buffer[..count].copy_from_slice(&self.0[..count]);
            self.0.drain(..count);
            Ok(count)
        }
    }

    #[test]
    fn samples_cut_in_two_by_reads_come_whole() {
        // Two bytes a sample, D0 and D9 changing, read three bytes at a time.
        let mut bytes = Vec::new();
        for index in 0..100u16 {
            let sample: u16 = (index / 10 % 2) | ((index / 25 % 2) << 9);
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let setup = Setup {
            device: "demo".into(),
            rate: 1000,
            samples: 100,
            channels: (0..16).map(|index| format!("D{index}")).collect(),
            analog: Vec::new(),
            trigger: None,
        };
        let mut builder = EdgeBuilder::new(setup.channels.clone());
        let (done, triggered) =
            read_samples(Trickle(bytes, 3), &setup, &mut builder, &|_| {}, None).unwrap();
        assert!(triggered);
        assert_eq!(done.samples, 100);
        let capture = builder.finish(1000, 100);
        assert_eq!(
            capture.channels[0].edges,
            [10, 20, 30, 40, 50, 60, 70, 80, 90]
        );
        assert_eq!(capture.channels[9].edges, [25, 50, 75]);
        assert!(capture.channels[1].edges.is_empty());
    }
}
