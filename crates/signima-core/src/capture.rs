//! A capture as sigNIMA keeps it: each channel's level at the start and the
//! samples where it changes, rather than every sample. A clock at a quarter of
//! the sample rate takes half the samples as edges; most signals take far
//! fewer, and a quiet channel takes nothing.
//!
//! Everything a view needs comes from a binary search in the edges: the level
//! at a sample, how many edges a pixel holds, the pulses around a point.

use serde::Serialize;

use crate::analog::Analog;

/// One digital channel.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Channel {
    pub name: String,
    /// The level at sample 0.
    pub initial: bool,
    /// The samples where the level changes, in order: at each one the new
    /// level starts.
    pub edges: Vec<u64>,
}

impl Channel {
    /// The level at a sample.
    pub fn level_at(&self, sample: u64) -> bool {
        let changes = self.edges.partition_point(|&edge| edge <= sample);
        self.initial ^ (changes % 2 == 1)
    }

    /// The edges in `[from, to)`.
    pub fn edges_in(&self, from: u64, to: u64) -> &[u64] {
        let start = self.edges.partition_point(|&edge| edge < from);
        let end = self.edges.partition_point(|&edge| edge < to);
        &self.edges[start..end.max(start)]
    }
}

/// A whole capture.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Capture {
    /// Samples a second.
    pub sample_rate: u64,
    /// How many samples there are.
    pub samples: u64,
    pub channels: Vec<Channel>,
    /// The analog channels, at the same rate, after the digital ones.
    pub analog: Vec<Analog>,
}

impl Capture {
    /// The part of it from sample `from` to before `to`, its samples counted from `from`.
    pub fn part(&self, from: u64, to: u64) -> Capture {
        let to = to.min(self.samples);
        let from = from.min(to);
        Capture {
            sample_rate: self.sample_rate,
            samples: to - from,
            channels: self
                .channels
                .iter()
                .map(|channel| Channel {
                    name: channel.name.clone(),
                    // An edge at `from` itself is in the level it starts at.
                    initial: channel.level_at(from),
                    edges: channel
                        .edges_in(from + 1, to)
                        .iter()
                        .map(|edge| edge - from)
                        .collect(),
                })
                .collect(),
            analog: self
                .analog
                .iter()
                .map(|analog| analog.part(from, to))
                .collect(),
        }
    }
}

/// Turns samples, one after another, into channels of edges.
///
/// Bit `n` of a sample is channel `n`, as in sigrok's files.
pub struct EdgeBuilder {
    channels: Vec<Channel>,
    previous: u64,
    next: u64,
    /// The first sample kept: what came before it was let go, as before a trigger. The capture counts from it.
    origin: u64,
}

impl EdgeBuilder {
    pub fn new(names: Vec<String>) -> Self {
        Self {
            channels: names
                .into_iter()
                .map(|name| Channel {
                    name,
                    ..Channel::default()
                })
                .collect(),
            previous: 0,
            next: 0,
            origin: 0,
        }
    }

    /// The channels so far, their edges counted from the capture's first sample, not from `origin`.
    pub fn channels(&self) -> &[Channel] {
        &self.channels
    }

    /// The first sample kept.
    pub fn origin(&self) -> u64 {
        self.origin
    }

    /// Leaves out what came from sample `end` on: the capture ends there, as when more came at once than it takes.
    pub fn truncate(&mut self, end: u64) {
        if end >= self.next {
            return;
        }
        let last = end.saturating_sub(1);
        let mut previous = 0u64;
        for (bit, channel) in self.channels.iter_mut().enumerate() {
            let kept = channel.edges.partition_point(|&edge| edge < end);
            channel.edges.truncate(kept);
            previous |= u64::from(channel.level_at(last)) << bit;
        }
        self.previous = previous;
        self.next = end;
    }

    /// Lets go of what came before `sample`: the capture starts there, at the levels it had then.
    pub fn forget_before(&mut self, sample: u64) {
        if sample <= self.origin {
            return;
        }
        for channel in &mut self.channels {
            // An edge at the new start is no edge: the start's level says it.
            let gone = channel.edges.partition_point(|&edge| edge <= sample);
            channel.initial ^= gone % 2 == 1;
            channel.edges.drain(..gone);
        }
        self.origin = sample;
    }

    /// The channels' bits, as a mask of the bits that are channels.
    fn mask(&self) -> u64 {
        if self.channels.len() >= 64 {
            u64::MAX
        } else {
            (1u64 << self.channels.len()) - 1
        }
    }

    /// Adds one sample.
    pub fn push(&mut self, sample: u64) {
        let sample = sample & self.mask();
        if self.next == 0 {
            for (bit, channel) in self.channels.iter_mut().enumerate() {
                channel.initial = sample >> bit & 1 == 1;
            }
        } else {
            let mut changed = sample ^ self.previous;
            while changed != 0 {
                let bit = changed.trailing_zeros() as usize;
                self.channels[bit].edges.push(self.next);
                changed &= changed - 1;
            }
        }
        self.previous = sample;
        self.next += 1;
    }

    /// Adds samples of `unit` bytes each, little endian, as sigrok stores them.
    pub fn push_bytes(&mut self, bytes: &[u8], unit: usize) {
        if unit == 1 {
            for &byte in bytes {
                // Most samples are the same as the one before: only a change costs more.
                if self.next == 0 || u64::from(byte) & self.mask() != self.previous {
                    self.push(u64::from(byte));
                } else {
                    self.next += 1;
                }
            }
            return;
        }
        for chunk in bytes.chunks_exact(unit) {
            let mut sample = 0u64;
            for (index, &byte) in chunk.iter().take(8).enumerate() {
                sample |= u64::from(byte) << (8 * index);
            }
            self.push(sample);
        }
    }

    /// Adds `count` samples the same as the last one.
    pub fn repeat(&mut self, count: u64) {
        if self.next == 0 {
            self.push(0);
            self.next += count.saturating_sub(1);
        } else {
            self.next += count;
        }
    }

    /// Sets the level a channel has from a sample on, as a file of changes says it.
    pub fn set(&mut self, channel: usize, at: u64, level: bool) {
        let Some(found) = self.channels.get_mut(channel) else {
            return;
        };
        let now = match found.edges.last() {
            Some(_) => found.initial ^ (found.edges.len() % 2 == 1),
            None => found.initial,
        };
        if at == 0 && found.edges.is_empty() {
            found.initial = level;
        } else if now != level {
            found.edges.push(at);
        }
    }

    /// Brings `live`, a copy shown while the capture runs, up to what has been
    /// added: the edges since it was last brought up, and the samples, counted
    /// from `origin`, which must not move once it is shown.
    pub fn publish(&self, live: &mut Capture) {
        if live.channels.len() != self.channels.len() {
            live.channels = self
                .channels
                .iter()
                .map(|channel| Channel {
                    name: channel.name.clone(),
                    ..Channel::default()
                })
                .collect();
        }
        let origin = self.origin;
        for (shown, kept) in live.channels.iter_mut().zip(&self.channels) {
            shown.initial = kept.initial;
            if kept.edges.len() > shown.edges.len() {
                shown.edges.extend(
                    kept.edges[shown.edges.len()..]
                        .iter()
                        .map(|&edge| edge - origin),
                );
            }
        }
        live.samples = self.next - origin;
    }

    /// How many samples have been added.
    pub fn len(&self) -> u64 {
        self.next
    }

    pub fn is_empty(&self) -> bool {
        self.next == 0
    }

    /// The capture, `samples` long: the samples added, or more for a file of changes.
    pub fn finish(mut self, sample_rate: u64, samples: u64) -> Capture {
        let origin = self.origin;
        if origin > 0 {
            for channel in &mut self.channels {
                for edge in &mut channel.edges {
                    *edge -= origin;
                }
            }
        }
        Capture {
            sample_rate,
            samples: samples.max(self.next) - origin,
            channels: self.channels,
            analog: Vec::new(),
        }
    }
}

/// What one pixel column of a channel shows.
pub const LOW: u8 = 0;
pub const HIGH: u8 = 1;
/// One or more edges in the column: drawn as a filled bar.
pub const BUSY: u8 = 2;

/// What a channel shows between two samples, for a view `pixels` wide.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ChannelView {
    /// The level at the first sample.
    pub level: bool,
    /// Every edge in the range, when there are no more of them than pixels,
    /// so each is drawn where it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edges: Option<Vec<u64>>,
    /// Otherwise, one value a pixel: LOW, HIGH or BUSY.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<u8>>,
}

impl Capture {
    /// What each channel shows from sample `from` to sample `to`, `pixels` wide.
    pub fn view(&self, from: f64, to: f64, pixels: usize) -> Vec<ChannelView> {
        let pixels = pixels.max(1);
        let from = from.max(0.0);
        let to = to.max(from + 1.0);
        let first = from.floor() as u64;
        let last = to.ceil() as u64;
        let width = (to - from) / pixels as f64;
        self.channels
            .iter()
            .map(|channel| {
                let level = channel.level_at(first);
                let inside = channel.edges_in(first + 1, last + 1);
                if inside.len() <= pixels {
                    return ChannelView {
                        level,
                        edges: Some(inside.to_vec()),
                        columns: None,
                    };
                }
                let columns = (0..pixels)
                    .map(|pixel| {
                        let start = (from + pixel as f64 * width).floor() as u64;
                        let end = (from + (pixel + 1) as f64 * width).ceil() as u64;
                        if channel.edges_in(start + 1, end.max(start + 1)).is_empty() {
                            if channel.level_at(start) { HIGH } else { LOW }
                        } else {
                            BUSY
                        }
                    })
                    .collect();
                ChannelView {
                    level,
                    edges: None,
                    columns: Some(columns),
                }
            })
            .collect()
    }
}

/// The pulse at a point of a channel and the period it is part of, in samples.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Measure {
    /// The edges around the point: the pulse is `start..end`.
    pub start: u64,
    pub end: u64,
    /// Whether the pulse is high.
    pub high: bool,
    /// From this pulse's start to the start of the next one of the same level,
    /// when there is one.
    pub period: Option<u64>,
    /// The high and low parts of that period.
    pub high_width: Option<u64>,
    pub low_width: Option<u64>,
}

impl Channel {
    /// The pulse around `at`, and its period, when edges bound it on both sides.
    pub fn measure(&self, at: u64) -> Option<Measure> {
        let index = self.edges.partition_point(|&edge| edge <= at);
        // The pulse needs an edge before and after it.
        if index == 0 || index >= self.edges.len() {
            return None;
        }
        let start = self.edges[index - 1];
        let end = self.edges[index];
        let high = self.level_at(start);
        // The rest of the period: the pulse after this one, or before it at the end.
        let (period, first, second) = if let Some(&next) = self.edges.get(index + 1) {
            (next - start, end - start, next - end)
        } else if index >= 2 {
            let before = self.edges[index - 2];
            (end - before, end - start, start - before)
        } else {
            return Some(Measure {
                start,
                end,
                high,
                period: None,
                high_width: None,
                low_width: None,
            });
        };
        let (high_width, low_width) = if high {
            (first, second)
        } else {
            (second, first)
        };
        Some(Measure {
            start,
            end,
            high,
            period: Some(period),
            high_width: Some(high_width),
            low_width: Some(low_width),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A clock that changes every `half` samples, starting low.
    fn clock(half: u64, samples: u64) -> Capture {
        let mut builder = EdgeBuilder::new(vec!["CLK".into()]);
        for index in 0..samples {
            builder.push((index / half) % 2);
        }
        builder.finish(1_000_000, samples)
    }

    #[test]
    fn samples_become_edges() {
        let capture = clock(4, 20);
        let channel = &capture.channels[0];
        assert!(!channel.initial);
        assert_eq!(channel.edges, [4, 8, 12, 16]);
        assert!(!channel.level_at(3));
        assert!(channel.level_at(4));
        assert!(channel.level_at(7));
        assert!(!channel.level_at(8));
    }

    #[test]
    fn bytes_and_wide_samples_give_the_same_edges() {
        let bytes: Vec<u8> = (0..64u8).map(|index| index / 3 % 4).collect();
        let mut narrow = EdgeBuilder::new(vec!["A".into(), "B".into()]);
        narrow.push_bytes(&bytes, 1);
        let wide_bytes: Vec<u8> = bytes.iter().flat_map(|&byte| [byte, 0]).collect();
        let mut wide = EdgeBuilder::new(vec!["A".into(), "B".into()]);
        wide.push_bytes(&wide_bytes, 2);
        assert_eq!(narrow.finish(1, 0), wide.finish(1, 0));
    }

    #[test]
    fn a_view_with_room_for_every_edge_lists_them() {
        let capture = clock(10, 100);
        let view = capture.view(0.0, 100.0, 50);
        assert!(!view[0].level);
        assert_eq!(
            view[0].edges.as_deref(),
            Some(&[10, 20, 30, 40, 50, 60, 70, 80, 90][..])
        );
    }

    #[test]
    fn a_view_with_more_edges_than_pixels_gives_columns() {
        let capture = clock(1, 1000);
        let view = capture.view(0.0, 1000.0, 10);
        assert_eq!(view[0].columns.as_deref(), Some(&[BUSY; 10][..]));
        // A quiet stretch shows its level.
        let quiet = clock(500, 1000);
        let view = quiet.view(0.0, 1000.0, 2);
        assert_eq!(view[0].edges.as_deref(), Some(&[500][..]));
    }

    #[test]
    fn a_pulse_and_its_period_are_measured() {
        // High for 3, low for 7, from sample 10 on.
        let mut builder = EdgeBuilder::new(vec!["PWM".into()]);
        for index in 0..100u64 {
            builder.push(u64::from(index >= 10 && (index - 10) % 10 < 3));
        }
        let channel = &builder.finish(1, 0).channels[0];
        let measure = channel.measure(21).unwrap();
        assert!(measure.high);
        assert_eq!((measure.start, measure.end), (20, 23));
        assert_eq!(measure.period, Some(10));
        assert_eq!((measure.high_width, measure.low_width), (Some(3), Some(7)));
        // Before the first edge there is no pulse to measure.
        assert_eq!(channel.measure(5), None);
    }

    #[test]
    fn a_live_copy_gets_what_came_since_it_was_last_brought_up() {
        let mut builder = EdgeBuilder::new(vec!["A".into(), "B".into()]);
        let mut live = Capture::default();
        builder.push_bytes(&[0, 1, 1, 3], 1);
        builder.publish(&mut live);
        assert_eq!(live.samples, 4);
        assert_eq!(live.channels[0].edges, [1]);
        assert_eq!(live.channels[1].edges, [3]);
        builder.push_bytes(&[2, 0], 1);
        builder.publish(&mut live);
        assert_eq!(live.samples, 6);
        assert_eq!(live.channels[0].edges, [1, 4]);
        assert_eq!(live.channels[1].edges, [3, 5]);
        assert_eq!(live.channels, builder.finish(1, 0).channels);
    }

    #[test]
    fn changes_set_one_channel_at_a_time() {
        let mut builder = EdgeBuilder::new(vec!["A".into(), "B".into()]);
        builder.set(0, 0, true);
        builder.set(1, 0, false);
        builder.set(1, 5, true);
        builder.set(0, 9, false);
        builder.set(0, 12, false);
        let capture = builder.finish(10, 20);
        assert!(capture.channels[0].initial);
        assert_eq!(capture.channels[0].edges, [9]);
        assert_eq!(capture.channels[1].edges, [5]);
        assert_eq!(capture.samples, 20);
    }
}
