//! Finds sigrok-cli and what it sees, then captures from a device through it,
//! for a set number of samples and until stopped, and says what came:
//! `cargo run --release -p signima-core --example sigrok_capture -- [device] [rate] [samples]`.
//! `SIGROK_CLI` names sigrok-cli when it is not where sigNIMA looks.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use signima_core::sigrok;

fn main() {
    let mut args = std::env::args().skip(1);
    let wanted = args.next().unwrap_or_else(|| "demo".into());
    let rate: u64 = args
        .next()
        .and_then(|text| text.parse().ok())
        .unwrap_or(1_000_000);
    let samples: u64 = args
        .next()
        .and_then(|text| text.parse().ok())
        .unwrap_or(1_000_000);

    let Some(cli) = sigrok::find() else {
        eprintln!("sigrok-cli was not found");
        std::process::exit(1);
    };
    println!(
        "sigrok-cli {} at {}",
        sigrok::version(&cli).unwrap(),
        cli.display()
    );
    let started = Instant::now();
    let devices = sigrok::scan(&cli).expect("the scan failed");
    println!("scan took {:.2} s", started.elapsed().as_secs_f64());
    for device in &devices {
        println!(
            "  {} = {} ({} logic channels, {} rates, {} to {})",
            device.spec,
            device.name,
            device.channels.len(),
            device.rates.len(),
            device.rates[0],
            device.rates[device.rates.len() - 1]
        );
    }
    let Some(device) = devices.iter().find(|device| device.spec == wanted) else {
        eprintln!("{wanted} was not found");
        std::process::exit(1);
    };

    let mut setup = sigrok::Setup {
        device: device.spec.clone(),
        rate,
        samples,
        channels: device.channels.clone(),
        analog: Vec::new(),
        trigger: None,
    };
    let stop = Arc::new(AtomicBool::new(false));
    let started = Instant::now();
    let (capture, done) = sigrok::capture(&cli, &setup, &stop, &|_| {}, None).unwrap();
    println!(
        "{samples} samples: {} came in {:.2} s, {} edges, {}",
        capture.samples,
        started.elapsed().as_secs_f64(),
        done.edges,
        done.state
    );
    for channel in &capture.channels {
        println!("  {}: {} edges", channel.name, channel.edges.len());
    }

    // Until stopped, stopped after a second.
    setup.samples = 0;
    let stopper = stop.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(1));
        stopper.store(true, Ordering::Relaxed);
    });
    let started = Instant::now();
    let (capture, done) = sigrok::capture(
        &cli,
        &setup,
        &stop,
        &|progress| {
            println!(
                "  {}: {} samples in {:.2} s",
                progress.state, progress.samples, progress.seconds
            )
        },
        None,
    )
    .unwrap();
    println!(
        "until stopped: {} samples in {:.2} s, {}",
        capture.samples,
        started.elapsed().as_secs_f64(),
        done.state
    );
}
