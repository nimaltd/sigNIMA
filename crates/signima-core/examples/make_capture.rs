//! Writes a test capture of 100 million samples at 24 MHz, eight channels,
//! and times how long it takes to read back:
//! `cargo run --release -p signima-core --example make_capture -- capture.sr`.
//!
//! D0 is a 1 MHz clock, D1 a UART at 115200 baud saying "Hello sigNIMA",
//! D2 a 1 kHz PWM at 30 %, D3 a 10 Hz square, D4 and D5 a chip select and a
//! clock in bursts, and D6 and D7 stay low.

use std::path::PathBuf;
use std::time::Instant;

use signima_core::capture::EdgeBuilder;
use signima_core::files;

const RATE: u64 = 24_000_000;
const SAMPLES: u64 = 100_000_000;

fn uart_level(sample: u64) -> bool {
    const TEXT: &[u8] = b"Hello sigNIMA\r\n";
    let bit = RATE as f64 / 115_200.0;
    // A frame of 10 bits a byte, and a pause of 2 ms after each line.
    let line_bits = TEXT.len() as f64 * 10.0;
    let line = line_bits * bit + RATE as f64 * 0.002;
    let into = sample as f64 % line;
    let index = (into / bit) as usize;
    if index >= TEXT.len() * 10 {
        return true;
    }
    match index % 10 {
        0 => false,
        9 => true,
        data => TEXT[index / 10] >> (data - 1) & 1 == 1,
    }
}

fn main() {
    let path = PathBuf::from(
        std::env::args()
            .nth(1)
            .unwrap_or_else(|| "capture.sr".into()),
    );
    let names = ["CLK", "UART TX", "PWM", "SLOW", "CS", "SCK", "D6", "D7"]
        .map(String::from)
        .to_vec();
    let started = Instant::now();
    let mut builder = EdgeBuilder::new(names);
    let mut chunk = Vec::with_capacity(1 << 20);
    for sample in 0..SAMPLES {
        let clock = sample / 12 % 2;
        let uart = u64::from(uart_level(sample));
        let pwm = u64::from(sample % 24_000 < 7_200);
        let slow = sample / 1_200_000 % 2;
        // 64 clocks of a 2 MHz SPI every millisecond, with the select low around them.
        let in_ms = sample % 24_000;
        let selected = (1_000..1_000 + 64 * 12).contains(&in_ms);
        let sck = u64::from(selected && (in_ms - 1_000) / 6 % 2 == 1);
        let value = clock | uart << 1 | pwm << 2 | slow << 3 | u64::from(!selected) << 4 | sck << 5;
        chunk.push(value as u8);
        if chunk.len() == chunk.capacity() {
            builder.push_bytes(&chunk, 1);
            chunk.clear();
        }
    }
    builder.push_bytes(&chunk, 1);
    let capture = builder.finish(RATE, SAMPLES);
    let edges: usize = capture
        .channels
        .iter()
        .map(|channel| channel.edges.len())
        .sum();
    println!(
        "made {SAMPLES} samples, {edges} edges in {:.1?}",
        started.elapsed()
    );

    let started = Instant::now();
    files::save(&capture, &path).expect("could not write the capture");
    let size = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
    println!(
        "wrote {} ({:.1} MB) in {:.1?}",
        path.display(),
        size as f64 / 1e6,
        started.elapsed()
    );

    let started = Instant::now();
    let back = files::open(&path).expect("could not read the capture back");
    println!("read it back in {:.1?}", started.elapsed());
    assert_eq!(back.channels, capture.channels);
    assert_eq!(back.samples, SAMPLES);
    println!("the same edges came back");
}
