//! Analog channels: a value a sample, as 32-bit floats, beside the digital
//! channels' edges, at the capture's rate. A scope's channel, or a file's.
//!
//! A view zoomed out shows the lowest and highest each pixel holds. Those come
//! from a summary made once, the lowest and highest of each block of samples,
//! and of each block of those, so a pixel over a million samples reads a few
//! hundred numbers, not a million.

use serde::Serialize;

use crate::capture::Channel;

/// Samples in a block of the summary, and blocks in a block of the next level.
const BLOCK: usize = 64;

/// One analog channel.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Analog {
    pub name: String,
    /// What its values are in, such as "V"; empty when not known.
    pub unit: String,
    /// A value a sample, from sample 0. A sample with no value is NaN.
    pub values: Vec<f32>,
    /// The lowest and highest of each block: level 0 of `BLOCK` samples, each
    /// level after of `BLOCK` blocks of the one before.
    levels: Vec<Vec<(f32, f32)>>,
}

/// What an analog channel shows between two samples, for a view `pixels` wide.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AnalogView {
    /// The sample `values` starts at.
    pub first: u64,
    /// Each sample from `first`, when there are no more than two a pixel: drawn
    /// as a line through them. A sample with no value is null.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub values: Option<Vec<f32>>,
    /// Otherwise the lowest and highest each pixel holds, two numbers a pixel;
    /// null for a pixel with no value.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ranges: Option<Vec<f32>>,
}

/// What an analog channel did between two samples.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Stats {
    pub min: f32,
    pub max: f32,
    pub mean: f64,
    pub rms: f64,
    /// Samples from one rise through the middle to the next, on average, when
    /// it rose through it twice or more: a period, whatever its shape.
    pub period: Option<f64>,
}

impl Analog {
    pub fn new(name: impl Into<String>, unit: impl Into<String>, values: Vec<f32>) -> Self {
        let mut analog = Analog {
            name: name.into(),
            unit: unit.into(),
            values,
            levels: Vec::new(),
        };
        analog.summarize();
        analog
    }

    /// Its samples from `from` to before `to`, as a channel of their own.
    pub fn part(&self, from: u64, to: u64) -> Analog {
        let to = usize::try_from(to)
            .unwrap_or(usize::MAX)
            .min(self.values.len());
        let from = usize::try_from(from).unwrap_or(usize::MAX).min(to);
        Analog::new(
            self.name.clone(),
            self.unit.clone(),
            self.values[from..to].to_vec(),
        )
    }

    /// Makes the summary again, after the values changed.
    pub fn summarize(&mut self) {
        self.levels.clear();
        let mut level: Vec<(f32, f32)> = self
            .values
            .chunks(BLOCK)
            .map(|block| {
                block
                    .iter()
                    .fold((f32::INFINITY, f32::NEG_INFINITY), |(low, high), &value| {
                        if value.is_finite() {
                            (low.min(value), high.max(value))
                        } else {
                            (low, high)
                        }
                    })
            })
            .collect();
        while !level.is_empty() {
            let next: Vec<(f32, f32)> = if level.len() > 1 {
                level
                    .chunks(BLOCK)
                    .map(|blocks| {
                        blocks.iter().fold(
                            (f32::INFINITY, f32::NEG_INFINITY),
                            |(low, high), &(l, h)| (low.min(l), high.max(h)),
                        )
                    })
                    .collect()
            } else {
                Vec::new()
            };
            self.levels.push(level);
            level = next;
        }
    }

    /// The value at a sample, when it has one.
    pub fn value_at(&self, at: u64) -> Option<f32> {
        self.values
            .get(usize::try_from(at).ok()?)
            .copied()
            .filter(|value| value.is_finite())
    }

    /// The lowest and highest value in `[from, to)`, when there is one.
    pub fn range(&self, from: u64, to: u64) -> Option<(f32, f32)> {
        let to = usize::try_from(to)
            .unwrap_or(usize::MAX)
            .min(self.values.len());
        let mut at = usize::try_from(from).unwrap_or(usize::MAX);
        let mut low = f32::INFINITY;
        let mut high = f32::NEG_INFINITY;
        while at < to {
            // The biggest block that starts here and ends before `to`, else one sample.
            let mut size = 1;
            let mut found = None;
            let mut block = BLOCK;
            for level in &self.levels {
                if at % block != 0 || at + block > to {
                    break;
                }
                found = level.get(at / block).copied();
                size = block;
                block *= BLOCK;
            }
            match found {
                Some((l, h)) => {
                    low = low.min(l);
                    high = high.max(h);
                }
                None => {
                    let value = self.values[at];
                    if value.is_finite() {
                        low = low.min(value);
                        high = high.max(value);
                    }
                }
            }
            at += size;
        }
        (low <= high).then_some((low, high))
    }

    /// The lowest and highest value it has.
    pub fn bounds(&self) -> Option<(f32, f32)> {
        self.range(0, self.values.len() as u64)
    }

    /// What it shows from sample `from` to sample `to`, `pixels` wide.
    pub fn view(&self, from: f64, to: f64, pixels: usize) -> AnalogView {
        let pixels = pixels.max(1);
        let from = from.max(0.0);
        let to = to.max(from + 1.0);
        if to - from <= 2.0 * pixels as f64 {
            // Every sample, and one on each side, so the line runs to the edges.
            let first = (from.floor() as u64).saturating_sub(1);
            let last = ((to.ceil() as u64) + 1).min(self.values.len() as u64);
            let values = self
                .values
                .get(first as usize..(last as usize).max(first as usize))
                .unwrap_or(&[])
                .to_vec();
            return AnalogView {
                first,
                values: Some(values),
                ranges: None,
            };
        }
        let width = (to - from) / pixels as f64;
        let mut ranges = Vec::with_capacity(pixels * 2);
        for pixel in 0..pixels {
            let start = (from + pixel as f64 * width).floor() as u64;
            let end = ((from + (pixel + 1) as f64 * width).ceil() as u64).max(start + 1);
            match self.range(start, end) {
                Some((low, high)) => ranges.extend([low, high]),
                None => ranges.extend([f32::NAN, f32::NAN]),
            }
        }
        AnalogView {
            first: from.floor() as u64,
            values: None,
            ranges: Some(ranges),
        }
    }

    /// What it did in `[from, to)`: lowest, highest, mean, RMS, and its period.
    pub fn stats(&self, from: u64, to: u64) -> Option<Stats> {
        let (min, max) = self.range(from, to)?;
        let to = usize::try_from(to)
            .unwrap_or(usize::MAX)
            .min(self.values.len());
        let from = usize::try_from(from).unwrap_or(usize::MAX).min(to);
        // Rising through the middle, with a tenth of the swing to spare, counts a period.
        let middle = f64::from(min) / 2.0 + f64::from(max) / 2.0;
        let spare = (f64::from(max) - f64::from(min)) * 0.1;
        let (mut sum, mut squares, mut count) = (0.0f64, 0.0f64, 0u64);
        let mut high: Option<bool> = None;
        let (mut first_rise, mut last_rise, mut rises) = (0usize, 0usize, 0u64);
        for (index, &value) in self.values[from..to].iter().enumerate() {
            if !value.is_finite() {
                continue;
            }
            let value = f64::from(value);
            sum += value;
            squares += value * value;
            count += 1;
            if spare > 0.0 {
                if value > middle + spare && high != Some(true) {
                    if high == Some(false) {
                        if rises == 0 {
                            first_rise = index;
                        }
                        last_rise = index;
                        rises += 1;
                    }
                    high = Some(true);
                } else if value < middle - spare {
                    high = Some(false);
                }
            }
        }
        let mean = sum / count as f64;
        Some(Stats {
            min,
            max,
            mean,
            rms: (squares / count as f64).sqrt(),
            period: (rises >= 2).then(|| (last_rise - first_rise) as f64 / (rises - 1) as f64),
        })
    }

    /// A digital channel from it: high from where it goes above `level` by half of
    /// `hysteresis`, low from where it goes below by as much.
    pub fn to_channel(&self, name: impl Into<String>, level: f32, hysteresis: f32) -> Channel {
        let half = hysteresis.abs() / 2.0;
        let mut channel = Channel {
            name: name.into(),
            ..Channel::default()
        };
        let mut state: Option<bool> = None;
        for (index, &value) in self.values.iter().enumerate() {
            if !value.is_finite() {
                continue;
            }
            let next = match state {
                None => value > level,
                Some(true) if value < level - half => false,
                Some(false) if value > level + half => true,
                Some(now) => now,
            };
            match state {
                None => channel.initial = next,
                Some(now) if now != next => channel.edges.push(index as u64),
                _ => {}
            }
            state = Some(next);
        }
        channel
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A sine of `period` samples, from -1 to 1.
    fn sine(count: usize, period: f64) -> Vec<f32> {
        (0..count)
            .map(|index| (index as f64 / period * std::f64::consts::TAU).sin() as f32)
            .collect()
    }

    #[test]
    fn the_range_of_any_stretch_is_as_every_sample_says() {
        let values: Vec<f32> = (0..300_000u32)
            .map(|index| ((index.wrapping_mul(2_654_435_761) >> 8) % 2000) as f32 - 1000.0)
            .collect();
        let analog = Analog::new("A0", "V", values.clone());
        for (from, to) in [
            (0, 300_000),
            (1, 2),
            (63, 65),
            (100, 70_000),
            (4095, 4097 + 64 * 64),
            (299_990, 400_000),
        ] {
            let to_kept = to.min(values.len());
            let slice = &values[from..to_kept];
            let low = slice.iter().copied().fold(f32::INFINITY, f32::min);
            let high = slice.iter().copied().fold(f32::NEG_INFINITY, f32::max);
            assert_eq!(
                analog.range(from as u64, to as u64),
                Some((low, high)),
                "{from}..{to}"
            );
        }
        assert_eq!(analog.range(10, 10), None);
    }

    #[test]
    fn a_view_has_each_sample_close_in_and_ranges_far_out() {
        let analog = Analog::new("A0", "V", sine(10_000, 100.0));
        let close = analog.view(1000.0, 1100.0, 200);
        assert_eq!(close.first, 999);
        // 999 to 1100: one sample on each side of those in view.
        assert_eq!(close.values.as_ref().unwrap().len(), 102);
        let far = analog.view(0.0, 10_000.0, 100);
        let ranges = far.ranges.unwrap();
        assert_eq!(ranges.len(), 200);
        // A pixel of a whole period holds the whole swing.
        assert!(ranges[0] < -0.99 && ranges[1] > 0.99);
    }

    #[test]
    fn stats_say_the_swing_the_rms_and_the_period() {
        let analog = Analog::new("A0", "V", sine(10_000, 250.0));
        let stats = analog.stats(0, 10_000).unwrap();
        assert!((stats.max - 1.0).abs() < 1e-3 && (stats.min + 1.0).abs() < 1e-3);
        assert!(stats.mean.abs() < 1e-3);
        assert!((stats.rms - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-3);
        assert!((stats.period.unwrap() - 250.0).abs() < 0.5);
        // A flat line has no period.
        let flat = Analog::new("A1", "V", vec![1.5; 100]);
        assert_eq!(flat.stats(0, 100).unwrap().period, None);
        assert_eq!(flat.stats(0, 100).unwrap().rms, 1.5);
    }

    #[test]
    fn made_digital_at_a_level_with_hysteresis() {
        // Noise around the level makes no edges, with hysteresis to spare.
        let values = vec![
            0.0, 0.0, 1.6, 1.7, 1.6, 3.3, 3.3, 1.7, 1.6, 1.7, 0.0, 0.0, 3.3,
        ];
        let analog = Analog::new("A0", "V", values);
        let plain = analog.to_channel("A0 at 1.65 V", 1.65, 0.0);
        assert!(!plain.initial);
        assert_eq!(plain.edges, [3, 4, 5, 8, 9, 10, 12]);
        let steady = analog.to_channel("A0 at 1.65 V", 1.65, 1.0);
        assert_eq!(steady.edges, [5, 10, 12]);
    }
}
