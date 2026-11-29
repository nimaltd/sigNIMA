//! Captures from the first FX2 analyzer plugged in, and says what came:
//! `cargo run --release -p signima-core --example fx2_capture -- [seconds] [rate] [out.sr]`.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use signima_core::{files, fx2};

fn main() {
    let mut args = std::env::args().skip(1);
    let seconds: f64 = args
        .next()
        .and_then(|text| text.parse().ok())
        .unwrap_or(1.0);
    let rate: u64 = args
        .next()
        .and_then(|text| text.parse().ok())
        .unwrap_or(24_000_000);
    let out = args.next().map(PathBuf::from);

    let found = fx2::scan().expect("could not list USB devices");
    println!("found: {found:?}");
    let Some(first) = found.first() else {
        eprintln!("no FX2 analyzer is plugged in");
        std::process::exit(1);
    };
    let setup = fx2::Setup {
        device: first.id.clone(),
        rate,
        samples: (seconds * rate as f64) as u64,
        channels: if first.wide { 16 } else { 8 },
        firmware: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../firmware/fx2lafw"),
        trigger: None,
    };
    let stop = Arc::new(AtomicBool::new(false));
    let result = fx2::capture(
        &setup,
        &stop,
        &|progress| {
            println!(
                "  {} {} samples in {:.2} s",
                progress.state, progress.samples, progress.seconds
            );
        },
        None,
    );
    match result {
        Ok((capture, done)) => {
            println!(
                "{}: {} samples at {} Hz in {:.2} s ({:.1} M samples a second), {} lost",
                done.state,
                capture.samples,
                capture.sample_rate,
                done.seconds,
                capture.samples as f64 / done.seconds.max(1e-9) / 1e6,
                done.lost
            );
            for channel in &capture.channels {
                // The shortest and longest pulse: a USB buffer lost would show as one out of line.
                let widths: Vec<u64> = channel
                    .edges
                    .windows(2)
                    .map(|pair| pair[1] - pair[0])
                    .collect();
                let (low, high) = (widths.iter().min(), widths.iter().max());
                println!(
                    "  {}: starts {}, {} edges, pulses {:?} to {:?} samples",
                    channel.name,
                    u8::from(channel.initial),
                    channel.edges.len(),
                    low,
                    high
                );
            }
            if let Some(out) = out {
                files::save(&capture, &out).expect("could not save");
                println!("saved {}", out.display());
            }
        }
        Err(error) => {
            eprintln!("failed: {error}");
            std::process::exit(1);
        }
    }
}
