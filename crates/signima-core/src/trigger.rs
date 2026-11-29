//! Triggers: when a capture starts. Each condition is a channel's edge or
//! level, and they all hold at once: a pattern of levels, with an edge on one
//! channel to say the very sample, or the levels alone.
//!
//! An analyzer that triggers in its own hardware is given the trigger, as a
//! SUMP analyzer is its levels. For the others, FX2 boards and sigrok-cli, the
//! trigger is found in the samples as they come: `Waiting` keeps only the part
//! before it that the capture wants, and says when the capture is done.
//!
//! A capture with analog channels can also wait for one of them to cross a
//! level, or to be above or below it: `find_in` looks for that in a whole
//! capture, as sigrok-cli hands analog samples over at its end.

use serde::{Deserialize, Serialize};

use crate::capture::{Capture, Channel, EdgeBuilder};

/// What a channel must do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum When {
    /// Goes from low to high at that sample.
    Rise,
    /// Goes from high to low.
    Fall,
    /// Either.
    Edge,
    High,
    Low,
}

impl When {
    pub fn is_edge(self) -> bool {
        matches!(self, When::Rise | When::Fall | When::Edge)
    }
}

/// One channel's part of a trigger.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Condition {
    pub channel: usize,
    pub when: When,
}

/// An analog channel's part of a trigger: crossing a level, or on one side of it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Level {
    /// Which of the capture's analog channels.
    pub channel: usize,
    /// Rise goes up through the level, Fall down, Edge either way; High is
    /// above it, Low below.
    pub when: When,
    /// In the channel's unit.
    pub level: f32,
}

/// Every condition at once.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Trigger {
    pub conditions: Vec<Condition>,
    /// An analog channel's level, read only where a capture has analog channels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub analog: Option<Level>,
}

impl Trigger {
    /// Whether it has no logic channel's condition: its analog level aside.
    pub fn is_empty(&self) -> bool {
        self.conditions.is_empty()
    }

    /// The first sample in `[from, to)` of a whole capture where every
    /// condition holds, its analog level's too. The level has a twentieth of the
    /// channel's swing as hysteresis, so noise on it is not a crossing: a rise is
    /// at the level, once it went that far below it, and a fall the other way.
    pub fn find_in(&self, capture: &Capture, from: u64, to: u64) -> Option<u64> {
        let Some(level) = self.analog else {
            return self.find(&capture.channels, from, to);
        };
        let analog = capture.analog.get(level.channel)?;
        let (low, high) = analog.bounds()?;
        let hysteresis = (high - low) / 20.0;
        // Made digital high above `at` by half the hysteresis, and low below it by as much.
        let at = match level.when {
            When::Rise | When::High => level.level - hysteresis / 2.0,
            When::Fall | When::Low => level.level + hysteresis / 2.0,
            When::Edge => level.level,
        };
        // The logic channels it names, and the analog one made digital, after them.
        let mut channels: Vec<Channel> = Vec::new();
        let mut conditions = Vec::new();
        for condition in &self.conditions {
            channels.push(capture.channels.get(condition.channel)?.clone());
            conditions.push(Condition {
                channel: channels.len() - 1,
                when: condition.when,
            });
        }
        channels.push(analog.to_channel("", at, hysteresis));
        // Its edge says the sample, when it has one: it comes first.
        conditions.insert(
            0,
            Condition {
                channel: channels.len() - 1,
                when: level.when,
            },
        );
        Trigger {
            conditions,
            analog: None,
        }
        .find(&channels, from, to)
    }

    /// Whether every condition holds at `sample`.
    fn holds(&self, channels: &[Channel], sample: u64) -> bool {
        self.conditions.iter().all(|condition| {
            let Some(channel) = channels.get(condition.channel) else {
                return false;
            };
            let level = channel.level_at(sample);
            match condition.when {
                When::High => level,
                When::Low => !level,
                // An edge at this very sample, that left the level as asked.
                When::Rise | When::Fall | When::Edge => {
                    channel.edges.binary_search(&sample).is_ok()
                        && match condition.when {
                            When::Rise => level,
                            When::Fall => !level,
                            _ => true,
                        }
                }
            }
        })
    }

    /// The first sample from `from` to before `to` where every condition holds.
    pub fn find(&self, channels: &[Channel], from: u64, to: u64) -> Option<u64> {
        if self.is_empty() || from >= to {
            return None;
        }
        // With an edge in it, the trigger can only be at one of that channel's edges.
        if let Some(edge) = self
            .conditions
            .iter()
            .find(|condition| condition.when.is_edge())
        {
            let channel = channels.get(edge.channel)?;
            return channel
                .edges_in(from, to)
                .iter()
                .copied()
                .find(|&sample| self.holds(channels, sample));
        }
        // Levels alone hold from where the capture is looked at, or from where one of them changes.
        if self.holds(channels, from) {
            return Some(from);
        }
        let mut changes: Vec<u64> = self
            .conditions
            .iter()
            .filter_map(|condition| channels.get(condition.channel))
            .flat_map(|channel| channel.edges_in(from, to).iter().copied())
            .collect();
        changes.sort_unstable();
        changes.dedup();
        changes
            .into_iter()
            .find(|&sample| self.holds(channels, sample))
    }
}

/// A capture's trigger as its samples come: found in them, with what came before it kept only as far back as
/// wanted, and the capture's end once it is found.
pub struct Waiting {
    trigger: Trigger,
    /// Samples kept from before the trigger.
    before: u64,
    /// Samples taken from the trigger on; None until stopped.
    after: Option<u64>,
    /// Up to where the samples were looked through. The trigger is looked for once the part before it has come,
    /// as an analyzer's pre-trigger buffer fills before it is armed: that part is always whole.
    looked: u64,
    /// Where the trigger came, as the samples are counted from the capture's start.
    at: Option<u64>,
}

impl Waiting {
    /// For a capture of `samples` (0 until stopped) at `rate`: a tenth of it comes from before the trigger, or a
    /// tenth of a second until stopped. With no trigger, the capture starts at once.
    pub fn new(trigger: Option<Trigger>, samples: u64, rate: u64) -> Self {
        let trigger = trigger.unwrap_or_default();
        let before = if trigger.is_empty() {
            0
        } else if samples == 0 {
            rate / 10
        } else {
            samples / 10
        };
        Self {
            at: trigger.is_empty().then_some(0),
            trigger,
            before,
            after: (samples > 0).then(|| samples - before),
            looked: before,
        }
    }

    pub fn triggered(&self) -> bool {
        self.at.is_some()
    }

    /// Where the trigger came, counted from the start of what is kept.
    pub fn at(&self, builder: &EdgeBuilder) -> Option<u64> {
        self.at.map(|at| at - builder.origin())
    }

    /// The most samples the capture still takes: none past its end, any number while it waits.
    pub fn room(&self, builder: &EdgeBuilder) -> u64 {
        match (self.at, self.after) {
            (Some(at), Some(after)) => (at + after).saturating_sub(builder.len()),
            _ => u64::MAX,
        }
    }

    /// After samples came: looks for the trigger in them, lets go of what is older than the capture keeps, and
    /// says whether the capture has all it takes.
    pub fn after_samples(&mut self, builder: &mut EdgeBuilder) -> bool {
        let now = builder.len();
        if self.at.is_none() {
            if let Some(at) = self.trigger.find(builder.channels(), self.looked, now) {
                self.at = Some(at);
                builder.forget_before(at.saturating_sub(self.before));
            } else {
                // Never back: before the part before it has come, nothing is looked through yet.
                self.looked = self.looked.max(now);
                builder.forget_before(now.saturating_sub(self.before));
            }
        }
        // What came at once past the capture's end is left out: it ends where it takes.
        if let (Some(at), Some(after)) = (self.at, self.after) {
            builder.truncate(at + after);
        }
        self.room(builder) == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two channels from samples of two bits each.
    fn builder(samples: &[u8]) -> EdgeBuilder {
        let mut builder = EdgeBuilder::new(vec!["A".into(), "B".into()]);
        builder.push_bytes(samples, 1);
        builder
    }

    fn trigger(conditions: &[(usize, When)]) -> Trigger {
        Trigger {
            conditions: conditions
                .iter()
                .map(|&(channel, when)| Condition { channel, when })
                .collect(),
            analog: None,
        }
    }

    /// A capture of 400 samples: a sine of 100 samples from -1 to 1 on its one
    /// analog channel, a little noise on it, and A high from 250.
    fn sine_capture() -> Capture {
        let values = (0..400u32)
            .map(|index| {
                let noise = if index % 2 == 0 { 0.01 } else { -0.01 };
                (f64::from(index) / 100.0 * std::f64::consts::TAU).sin() as f32 + noise
            })
            .collect();
        Capture {
            sample_rate: 1000,
            samples: 400,
            channels: vec![Channel {
                name: "A".into(),
                initial: false,
                edges: vec![250],
            }],
            analog: vec![crate::analog::Analog::new("A0", "V", values)],
        }
    }

    fn level(when: When, level: f32) -> Trigger {
        Trigger {
            conditions: Vec::new(),
            analog: Some(Level {
                channel: 0,
                when,
                level,
            }),
        }
    }

    #[test]
    fn an_analog_level_is_found_where_it_is_crossed() {
        let capture = sine_capture();
        // Up through 0.5 a twelfth of the way into each period: at 8 or 9, then at 108 or 109.
        let rise = level(When::Rise, 0.5).find_in(&capture, 0, 400).unwrap();
        assert!((8..=9).contains(&rise), "{rise}");
        let rise = level(When::Rise, 0.5).find_in(&capture, 20, 400).unwrap();
        assert!((108..=109).contains(&rise), "{rise}");
        // Down through 0.5 five twelfths of the way in.
        let fall = level(When::Fall, 0.5).find_in(&capture, 0, 400).unwrap();
        assert!((41..=42).contains(&fall), "{fall}");
        // Below -0.9, from its first sample there.
        let low = level(When::Low, -0.9).find_in(&capture, 0, 400).unwrap();
        assert!((68..=69).contains(&low), "{low}");
        // A level it never reaches.
        assert_eq!(level(When::Rise, 2.0).find_in(&capture, 0, 400), None);
        // With A high too: the first rise from 250 on.
        let mut both = level(When::Rise, 0.5);
        both.conditions.push(Condition {
            channel: 0,
            when: When::High,
        });
        let rise = both.find_in(&capture, 0, 400).unwrap();
        assert!((308..=309).contains(&rise), "{rise}");
        // With no analog level, the logic channels alone.
        assert_eq!(
            trigger(&[(0, When::Rise)]).find_in(&capture, 0, 400),
            Some(250)
        );
    }

    #[test]
    fn an_edge_with_levels_is_found_at_its_sample() {
        // A rises at 2 and 6; B is high from 5.
        let made = builder(&[0, 0, 1, 1, 0, 2, 3, 3]);
        let channels = made.channels();
        assert_eq!(trigger(&[(0, When::Rise)]).find(channels, 0, 8), Some(2));
        assert_eq!(trigger(&[(0, When::Fall)]).find(channels, 0, 8), Some(4));
        assert_eq!(
            trigger(&[(0, When::Rise), (1, When::High)]).find(channels, 0, 8),
            Some(6)
        );
        assert_eq!(
            trigger(&[(0, When::Rise), (1, When::High)]).find(channels, 0, 6),
            None
        );
        assert_eq!(trigger(&[(1, When::Edge)]).find(channels, 0, 8), Some(5));
    }

    #[test]
    fn levels_alone_hold_from_where_they_first_all_do() {
        let made = builder(&[0, 1, 0, 2, 3, 3]);
        let channels = made.channels();
        assert_eq!(
            trigger(&[(0, When::High), (1, When::High)]).find(channels, 0, 6),
            Some(4)
        );
        assert_eq!(
            trigger(&[(0, When::Low), (1, When::Low)]).find(channels, 0, 6),
            Some(0)
        );
        assert_eq!(
            trigger(&[(0, When::Low), (1, When::High)]).find(channels, 0, 6),
            Some(3)
        );
        assert_eq!(trigger(&[]).find(channels, 0, 6), None);
    }

    #[test]
    fn a_capture_keeps_a_tenth_from_before_its_trigger() {
        // 1000 samples wanted: 100 before the trigger, 900 from it. A rises at 5000.
        let mut builder = EdgeBuilder::new(vec!["A".into()]);
        let mut waiting = Waiting::new(Some(trigger(&[(0, When::Rise)])), 1000, 1_000_000);
        let mut done = false;
        let mut sample = 0u64;
        while !done {
            let room = waiting.room(&builder).min(256);
            let chunk: Vec<u8> = (0..room)
                .map(|index| u8::from(sample + index >= 5000))
                .collect();
            sample += room;
            builder.push_bytes(&chunk, 1);
            done = waiting.after_samples(&mut builder);
        }
        assert_eq!(waiting.at(&builder), Some(100));
        let capture = builder.finish(1_000_000, 0);
        assert_eq!(capture.samples, 1000);
        assert_eq!(capture.channels[0].edges, [100]);
        assert!(!capture.channels[0].initial);
    }

    #[test]
    fn what_comes_at_once_past_the_end_is_left_out() {
        // All 10000 samples at once, A rising at 5000: the capture is still 1000, from 4900.
        let mut builder = EdgeBuilder::new(vec!["A".into()]);
        let mut waiting = Waiting::new(Some(trigger(&[(0, When::Rise)])), 1000, 1_000_000);
        let samples: Vec<u8> = (0..10_000u32)
            .map(|index| u8::from(index >= 5000))
            .collect();
        builder.push_bytes(&samples, 1);
        assert!(waiting.after_samples(&mut builder));
        let capture = builder.finish(1_000_000, 0);
        assert_eq!(capture.samples, 1000);
        assert_eq!(capture.channels[0].edges, [100]);
        // A rise before the tenth before it has come is not the trigger: the next is, with that tenth whole.
        let mut builder = EdgeBuilder::new(vec!["A".into()]);
        let mut waiting = Waiting::new(Some(trigger(&[(0, When::Rise)])), 1000, 1_000_000);
        let samples: Vec<u8> = (0..10_000u32)
            .map(|index| u8::from((30..300).contains(&index) || index >= 500))
            .collect();
        builder.push_bytes(&samples, 1);
        assert!(waiting.after_samples(&mut builder));
        assert_eq!(waiting.at(&builder), Some(100));
        let capture = builder.finish(1_000_000, 0);
        assert_eq!(capture.samples, 1000);
        assert_eq!(capture.channels[0].edges, [100]);
    }

    #[test]
    fn samples_that_come_a_few_at_a_time_wait_for_the_part_before_the_trigger() {
        // Sixteen samples at a time, as sigrok-cli's output can come: the rise at 30 is too soon, the one at 500 is it.
        let mut builder = EdgeBuilder::new(vec!["A".into()]);
        let mut waiting = Waiting::new(Some(trigger(&[(0, When::Rise)])), 1000, 1_000_000);
        let samples: Vec<u8> = (0..10_000u32)
            .map(|index| u8::from((30..300).contains(&index) || index >= 500))
            .collect();
        let mut done = false;
        for chunk in samples.chunks(16) {
            builder.push_bytes(chunk, 1);
            if waiting.after_samples(&mut builder) {
                done = true;
                break;
            }
        }
        assert!(done);
        let capture = builder.finish(1_000_000, 0);
        assert_eq!(capture.samples, 1000);
        assert_eq!(capture.channels[0].edges, [100]);
    }

    #[test]
    fn with_no_trigger_a_capture_starts_at_once() {
        let mut builder = EdgeBuilder::new(vec!["A".into()]);
        let mut waiting = Waiting::new(None, 10, 1000);
        assert!(waiting.triggered());
        builder.push_bytes(&[0, 1, 0, 1, 0], 1);
        assert!(!waiting.after_samples(&mut builder));
        assert_eq!(waiting.room(&builder), 5);
        builder.push_bytes(&[1, 0, 1, 0, 1], 1);
        assert!(waiting.after_samples(&mut builder));
        assert_eq!(builder.finish(1000, 0).samples, 10);
    }
}
