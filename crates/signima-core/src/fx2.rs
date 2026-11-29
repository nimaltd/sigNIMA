//! FX2 logic analyzers, with sigrok's fx2lafw firmware: the cheap "24 MHz, 8
//! channels" boards, the old Saleae Logic, USBee clones, and the FX2 boards
//! with no EEPROM at all. The FX2 has no program of its own: each time it is
//! plugged in, fx2lafw is loaded into its RAM, as PulseView does, and the
//! board comes back as an fx2lafw device that streams its samples over USB.
//!
//! The protocol is fx2lafw's: 0xB0 asks for the firmware's version, 0xB1
//! starts a capture with the clock and the sample delay, and the samples come
//! on bulk endpoint 0x82, one byte a sample, or two for 16 channels.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, PoisonError, RwLock};
use std::time::{Duration, Instant};

use nusb::MaybeFuture;
use nusb::transfer::{Buffer, Bulk, ControlIn, ControlOut, ControlType, In, Recipient};
use serde::Serialize;

use crate::capture::{Capture, EdgeBuilder};
use crate::trigger::{Trigger, Waiting};

/// An FX2 analyzer sigNIMA knows: its USB ids, and the fx2lafw file for it.
#[derive(Clone, Copy, Debug)]
pub struct Model {
    pub vid: u16,
    pub pid: u16,
    pub name: &'static str,
    pub firmware: &'static str,
    /// Whether it has 16 channels, not 8.
    pub wide: bool,
}

/// The analyzers fx2lafw supports, as libsigrok lists them.
pub const MODELS: &[Model] = &[
    Model {
        vid: 0x0925,
        pid: 0x3881,
        name: "Saleae Logic, or a 24 MHz 8-channel clone",
        firmware: "fx2lafw-saleae-logic.fw",
        wide: false,
    },
    Model {
        vid: 0x04b4,
        pid: 0x8613,
        name: "Cypress FX2 with no EEPROM",
        firmware: "fx2lafw-cypress-fx2.fw",
        wide: true,
    },
    Model {
        vid: 0x08a9,
        pid: 0x0014,
        name: "CWAV USBee AX",
        firmware: "fx2lafw-cwav-usbeeax.fw",
        wide: false,
    },
    Model {
        vid: 0x08a9,
        pid: 0x0015,
        name: "CWAV USBee DX",
        firmware: "fx2lafw-cwav-usbeedx.fw",
        wide: true,
    },
    Model {
        vid: 0x08a9,
        pid: 0x0009,
        name: "CWAV USBee SX",
        firmware: "fx2lafw-cwav-usbeesx.fw",
        wide: false,
    },
    Model {
        vid: 0x08a9,
        pid: 0x0005,
        name: "CWAV USBee ZX",
        firmware: "fx2lafw-cwav-usbeezx.fw",
        wide: false,
    },
    Model {
        vid: 0x16d0,
        pid: 0x0498,
        name: "Braintechnology USB-LPS",
        firmware: "fx2lafw-braintechnology-usb-lps.fw",
        wide: true,
    },
    Model {
        vid: 0x1d50,
        pid: 0x608c,
        name: "sigrok FX2 LA, 8 channels",
        firmware: "fx2lafw-sigrok-fx2-8ch.fw",
        wide: false,
    },
    Model {
        vid: 0x1d50,
        pid: 0x608d,
        name: "sigrok FX2 LA, 16 channels",
        firmware: "fx2lafw-sigrok-fx2-16ch.fw",
        wide: true,
    },
];

/// The sample rates fx2lafw can do, as PulseView offers them.
pub const RATES: &[u64] = &[
    20_000, 25_000, 50_000, 100_000, 200_000, 250_000, 500_000, 1_000_000, 2_000_000, 3_000_000,
    4_000_000, 6_000_000, 8_000_000, 12_000_000, 16_000_000, 24_000_000,
];

const REQUEST_FIRMWARE_LOAD: u8 = 0xa0;
/// The FX2's CPU control register: 1 holds the CPU in reset, 0 lets it run.
const CPUCS: u16 = 0xe600;
const COMMAND_GET_VERSION: u8 = 0xb0;
const COMMAND_START: u8 = 0xb1;
const START_16_BIT: u8 = 1 << 5;
const START_CLOCK_48_MHZ: u8 = 1 << 6;
/// The longest sample delay the firmware takes.
const MAX_DELAY: u64 = 6000;
const DATA_ENDPOINT: u8 = 0x82;
const TIMEOUT: Duration = Duration::from_millis(1000);

/// An analyzer found on USB.
#[derive(Clone, Debug, Serialize)]
pub struct Found {
    /// Where it is plugged in: the same after fx2lafw is loaded, and next time on the same port.
    pub id: String,
    pub name: String,
    pub wide: bool,
}

fn where_plugged(info: &nusb::DeviceInfo) -> String {
    let ports: Vec<String> = info.port_chain().iter().map(u8::to_string).collect();
    format!("fx2lafw:{}-{}", info.bus_id(), ports.join("."))
}

fn model_of(info: &nusb::DeviceInfo) -> Option<&'static Model> {
    MODELS
        .iter()
        .find(|model| model.vid == info.vendor_id() && model.pid == info.product_id())
}

/// The FX2 analyzers plugged in.
pub fn scan() -> Result<Vec<Found>, String> {
    let devices = nusb::list_devices()
        .wait()
        .map_err(|error| format!("could not list the USB devices: {error}"))?;
    Ok(devices
        .filter_map(|info| {
            let model = model_of(&info)?;
            Some(Found {
                id: where_plugged(&info),
                name: model.name.to_string(),
                wide: model.wide,
            })
        })
        .collect())
}

/// The command that starts a capture at `rate`: a 48 MHz or a 30 MHz clock,
/// divided by the delay plus one, as libsigrok works it out.
pub fn start_command(rate: u64, wide: bool) -> Result<[u8; 3], String> {
    let width = if wide { START_16_BIT } else { 0 };
    for (clock, flag) in [(48_000_000, START_CLOCK_48_MHZ), (30_000_000, 0)] {
        if rate > 0 && clock % rate == 0 {
            let delay = clock / rate - 1;
            if delay <= MAX_DELAY {
                return Ok([flag | width, (delay >> 8) as u8, delay as u8]);
            }
        }
    }
    Err(format!("an FX2 cannot sample at {rate} a second"))
}

/// The USB transfers kept queued while a board captures, each about 10 ms of samples.
const TRANSFERS: usize = 32;

/// What a capture is to do.
#[derive(Clone, Debug)]
pub struct Setup {
    /// The analyzer, as `Found::id` says it.
    pub device: String,
    pub rate: u64,
    /// How many samples; 0 for until stopped.
    pub samples: u64,
    /// 8 or 16.
    pub channels: usize,
    /// Where the fx2lafw files are.
    pub firmware: PathBuf,
    /// When the capture starts, found in the samples: the board has no trigger of its own.
    pub trigger: Option<Trigger>,
}

/// How a capture is going, for the window.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Progress {
    pub samples: u64,
    pub edges: u64,
    pub seconds: f64,
    /// Samples the board took that never came, worked out from the time: the
    /// host did not read them in time.
    pub lost: u64,
    /// What it is doing, in words: loading the firmware, capturing.
    pub state: String,
}

fn find(device: &str) -> Result<nusb::DeviceInfo, String> {
    nusb::list_devices()
        .wait()
        .map_err(|error| format!("could not list the USB devices: {error}"))?
        .find(|info| model_of(info).is_some() && where_plugged(info) == device)
        .ok_or_else(|| format!("the analyzer at {device} is not plugged in"))
}

/// What Windows says when a device has no WinUSB driver, in words that say what to do.
fn opening_problem(error: impl std::fmt::Display) -> String {
    let words = error.to_string();
    if cfg!(windows) {
        format!(
            "could not open the analyzer ({words}). On Windows it needs the WinUSB driver: install it once with Zadig, \
             from zadig.akeo.ie, as PulseView needs too"
        )
    } else if cfg!(target_os = "linux") {
        format!(
            "could not open the analyzer ({words}). On Linux it needs a udev rule that lets you use it, as sigrok's 60-libsigrok.rules does"
        )
    } else {
        format!("could not open the analyzer: {words}")
    }
}

fn open(info: &nusb::DeviceInfo) -> Result<nusb::Interface, String> {
    let device = info.open().wait().map_err(opening_problem)?;
    device.claim_interface(0).wait().map_err(opening_problem)
}

/// fx2lafw's version, or None when the board runs something else, such as nothing yet.
fn firmware_version(interface: &nusb::Interface) -> Option<(u8, u8)> {
    let reply = interface
        .control_in(
            ControlIn {
                control_type: ControlType::Vendor,
                recipient: Recipient::Device,
                request: COMMAND_GET_VERSION,
                value: 0,
                index: 0,
                length: 2,
            },
            Duration::from_millis(300),
        )
        .wait()
        .ok()?;
    (reply.len() == 2).then(|| (reply[0], reply[1]))
}

/// Loads fx2lafw into the board's RAM: the CPU held in reset, the program written, the CPU let go.
fn load_firmware(interface: &nusb::Interface, file: &Path) -> Result<(), String> {
    let image = std::fs::read(file)
        .map_err(|error| format!("could not read {}: {error}", file.display()))?;
    let write = |address: u16, data: &[u8]| {
        interface
            .control_out(
                ControlOut {
                    control_type: ControlType::Vendor,
                    recipient: Recipient::Device,
                    request: REQUEST_FIRMWARE_LOAD,
                    value: address,
                    index: 0,
                    data,
                },
                TIMEOUT,
            )
            .wait()
            .map_err(|error| format!("could not load fx2lafw into the analyzer: {error}"))
    };
    write(CPUCS, &[1])?;
    for (index, chunk) in image.chunks(4096).enumerate() {
        write((index * 4096) as u16, chunk)?;
    }
    write(CPUCS, &[0])
}

/// Opens the analyzer running fx2lafw, loading it first when the board was just plugged in.
fn open_with_firmware(
    setup: &Setup,
    progress: &dyn Fn(&Progress),
) -> Result<nusb::Interface, String> {
    let info = find(&setup.device)?;
    let model = model_of(&info).ok_or("not an FX2 analyzer sigNIMA knows")?;
    let interface = open(&info)?;
    if let Some((major, _)) = firmware_version(&interface) {
        if major == 1 {
            return Ok(interface);
        }
        return Err(format!(
            "the analyzer runs fx2lafw {major}, and sigNIMA speaks version 1"
        ));
    }
    progress(&Progress {
        state: "Loading fx2lafw into the analyzer".into(),
        ..Progress::default()
    });
    load_firmware(&interface, &setup.firmware.join(model.firmware))?;
    drop(interface);
    // The board goes away and comes back as fx2lafw, at the same place.
    let deadline = Instant::now() + Duration::from_secs(5);
    std::thread::sleep(Duration::from_millis(800));
    loop {
        if let Ok(info) = find(&setup.device)
            && let Ok(interface) = open(&info)
            && firmware_version(&interface).is_some_and(|(major, _)| major == 1)
        {
            return Ok(interface);
        }
        if Instant::now() > deadline {
            return Err("the analyzer did not come back with fx2lafw: unplug it, plug it in again, and try again".into());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// Captures until `setup.samples` are in or `stop` is set, telling `progress` how it goes four times a second.
pub fn capture(
    setup: &Setup,
    stop: &Arc<AtomicBool>,
    progress: &dyn Fn(&Progress),
    live: Option<&RwLock<Capture>>,
) -> Result<(Capture, Progress), String> {
    let wide = setup.channels > 8;
    let command = start_command(setup.rate, wide)?;
    let interface = open_with_firmware(setup, progress)?;
    let mut endpoint = interface
        .endpoint::<Bulk, In>(DATA_ENDPOINT)
        .map_err(|error| format!("could not open the analyzer's data endpoint: {error}"))?;

    // About 10 ms of samples a transfer, and 32 of them waiting, as libsigrok does.
    let unit = if wide { 2 } else { 1 };
    let packet = endpoint.max_packet_size().max(64);
    let size = ((setup.rate * unit / 100) as usize).div_ceil(packet).max(1) * packet;
    let size = size.min(1 << 20);
    for _ in 0..TRANSFERS {
        let mut buffer = Buffer::new(size);
        buffer.set_requested_len(size);
        endpoint.submit(buffer);
    }

    interface
        .control_out(
            ControlOut {
                control_type: ControlType::Vendor,
                recipient: Recipient::Device,
                request: COMMAND_START,
                value: 0,
                index: 0,
                data: &command,
            },
            TIMEOUT,
        )
        .wait()
        .map_err(|error| format!("the analyzer did not start: {error}"))?;

    let names: Vec<String> = (0..setup.channels)
        .map(|index| format!("D{index}"))
        .collect();
    let mut builder = EdgeBuilder::new(names);
    let mut started: Option<Instant> = None;
    let mut told = Instant::now();
    let mut problem: Option<String> = None;
    let mut waiting = Waiting::new(setup.trigger.clone(), setup.samples, setup.rate);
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
    let mut whole = false;
    // Every sample that came, those let go of before the trigger and past the end too.
    let mut arrived = 0u64;

    while !stop.load(Ordering::Relaxed) && !whole {
        let Some(done) = endpoint.wait_next_complete(TIMEOUT) else {
            problem = Some("the analyzer sent nothing for a second".into());
            break;
        };
        match done.into_result() {
            Ok(mut buffer) => {
                started.get_or_insert_with(Instant::now);
                arrived += buffer.len() as u64 / unit;
                let room = waiting.room(&builder).saturating_mul(unit);
                let take = (buffer.len() as u64).min(room) as usize;
                builder.push_bytes(&buffer[..take - take % unit as usize], unit as usize);
                buffer.clear();
                buffer.set_requested_len(size);
                endpoint.submit(buffer);
                whole = waiting.after_samples(&mut builder);
            }
            Err(error) => {
                problem = Some(format!("the USB transfer failed: {error}"));
                break;
            }
        }
        if told.elapsed() >= Duration::from_millis(250) {
            told = Instant::now();
            // The copy shown while it runs first, so what the report says is there to draw: from the trigger
            // on, as what comes before it is let go of while it waits.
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
            now.seconds = started.map_or(0.0, |start| start.elapsed().as_secs_f64());
            now.state = state(&waiting);
            progress(&now);
        }
    }

    endpoint.cancel_all();
    while endpoint.pending() > 0 {
        if endpoint
            .wait_next_complete(Duration::from_millis(200))
            .is_none()
        {
            break;
        }
    }

    let seconds = started.map_or(0.0, |start| start.elapsed().as_secs_f64());
    // What the board took in that time and never came: more than 1 %, and more than the transfers still on their
    // way when it ended, is lost, not timing.
    let came = builder.len();
    let expected = (seconds * setup.rate as f64) as u64;
    let on_the_way = TRANSFERS as u64 * size as u64 / unit;
    now.lost = if expected > arrived + (arrived / 100).max(on_the_way) {
        expected - arrived
    } else {
        0
    };
    let samples = came - builder.origin();
    now.samples = samples;
    now.seconds = seconds;
    now.state = problem.clone().unwrap_or_else(|| {
        if waiting.triggered() {
            "Done".into()
        } else {
            "Stopped before the trigger came: the last of what came is kept".into()
        }
    });
    let capture = builder.finish(setup.rate, came);
    now.edges = capture
        .channels
        .iter()
        .map(|channel| channel.edges.len() as u64)
        .sum();
    if samples == 0
        && let Some(problem) = problem
    {
        return Err(problem);
    }
    Ok((capture, now))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_rate_has_a_start_command() {
        for &rate in RATES {
            assert!(start_command(rate, false).is_ok(), "{rate}");
        }
    }

    #[test]
    fn the_start_command_is_libsigrok_s() {
        // 24 MHz: the 48 MHz clock, a delay of 1.
        assert_eq!(start_command(24_000_000, false), Ok([0x40, 0, 1]));
        // 16 bits at 1 MHz: 48 MHz with a delay of 47.
        assert_eq!(start_command(1_000_000, true), Ok([0x60, 0, 47]));
        // 20 kHz: 48 MHz with a delay of 2399.
        assert_eq!(start_command(20_000, false), Ok([0x40, 0x09, 0x5f]));
        // 7 MHz divides neither clock.
        assert!(start_command(7_000_000, false).is_err());
    }

    #[test]
    fn every_model_has_its_firmware_file() {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../firmware/fx2lafw");
        for model in MODELS {
            assert!(folder.join(model.firmware).is_file(), "{}", model.firmware);
        }
    }
}
