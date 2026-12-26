//! Who spoke when: names the lecturer and finds stretches of chat. Speakers
//! other than the lecturer are not reliably told apart, so a stretch is judged
//! as a whole rather than word by word.
use super::store::{Word, RATE};
use std::collections::HashMap;

/// A turn from the speaker model, in milliseconds.
#[derive(Clone, Copy, Debug)]
pub struct Turn {
    pub t: i64,
    pub end: i64,
    pub speaker: i32,
}

/// How far a word may be from a turn and still take its speaker.
const NEAR_MS: i64 = 500;
/// Turns by others closer together than this belong to one exchange.
const CHAT_GAP_MS: i64 = 6000;
const CHAT_TURNS: usize = 2;
const CHAT_MIN_MS: i64 = 5000;
/// How much of an exchange the other voices must fill.
const CHAT_COVER: f64 = 0.4;
/// Friends beside the microphone are loud; a student asking from across the
/// room is not.
const CHAT_LOUDNESS: f32 = 0.6;
const CHAT_PAD_MS: i64 = 300;
/// The window loudness is measured over.
const FRAME_MS: i64 = 100;

#[derive(Debug, PartialEq)]
pub struct Voices {
    /// Voice of each word: 0 is the lecturer.
    pub words: Vec<u8>,
    pub chats: Vec<[i64; 2]>,
}

/// `None` when the model heard no one.
pub fn analyse(words: &[Word], turns: &[Turn], pcm: &[i16]) -> Option<Voices> {
    let mut spoken: HashMap<i32, i64> = HashMap::new();
    for turn in turns {
        *spoken.entry(turn.speaker).or_default() += turn.end - turn.t;
    }
    let mut speakers: Vec<i32> = spoken.keys().copied().collect();
    // Most speaking time first: that voice is the lecturer.
    speakers.sort_by_key(|speaker| (-spoken[speaker], *speaker));
    let lecturer = *speakers.first()?;
    let voice = |speaker: i32| speakers.iter().position(|&other| other == speaker).unwrap_or(0).min(255) as u8;
    let words = words.iter().map(|word| voice(speaker_of(word, turns).unwrap_or(lecturer))).collect();
    Some(Voices { words, chats: chats(turns, lecturer, pcm) })
}

/// The speaker overlapping the word most, or else the nearest one close by.
fn speaker_of(word: &Word, turns: &[Turn]) -> Option<i32> {
    let mut overlap: HashMap<i32, i64> = HashMap::new();
    for turn in turns {
        let shared = word.end.min(turn.end) - word.t.max(turn.t);
        if shared > 0 {
            *overlap.entry(turn.speaker).or_default() += shared;
        }
    }
    overlap.into_iter().max_by_key(|&(speaker, shared)| (shared, -speaker)).map(|(speaker, _)| speaker).or_else(|| {
        let distance = |turn: &Turn| (turn.t - word.end).max(word.t - turn.end);
        turns.iter().filter(|turn| distance(turn) <= NEAR_MS).min_by_key(|turn| distance(turn)).map(|turn| turn.speaker)
    })
}

fn chats(turns: &[Turn], lecturer: i32, pcm: &[i16]) -> Vec<[i64; 2]> {
    let frames = (pcm.len() as i64 / (RATE as i64 / 1000) / FRAME_MS) as usize;
    let (mut own, mut other) = (vec![false; frames], vec![false; frames]);
    for turn in turns {
        let heard = if turn.speaker == lecturer { &mut own } else { &mut other };
        let start = ((turn.t / FRAME_MS).max(0) as usize).min(frames);
        let end = (((turn.end + FRAME_MS - 1) / FRAME_MS) as usize).clamp(start, frames);
        heard[start..end].fill(true);
    }
    let size = RATE * FRAME_MS as usize / 1000;
    let loudness = |frame: usize| {
        let samples = &pcm[frame * size..(frame + 1) * size];
        (samples.iter().map(|&s| (s as f32 / 32768.0).powi(2)).sum::<f32>() / size as f32).sqrt()
    };
    let alone = median((0..frames).filter(|&f| own[f] && !other[f]).map(loudness).collect());

    let mut others: Vec<&Turn> = turns.iter().filter(|turn| turn.speaker != lecturer).collect();
    others.sort_by_key(|turn| turn.t);
    // (start, end, turns, time other voices fill)
    let mut groups: Vec<(i64, i64, usize, i64)> = Vec::new();
    for turn in others {
        match groups.last_mut() {
            Some(group) if turn.t - group.1 < CHAT_GAP_MS => {
                group.3 += (turn.end - turn.t.max(group.1)).max(0);
                group.1 = group.1.max(turn.end);
                group.2 += 1;
            }
            _ => groups.push((turn.t, turn.end, 1, turn.end - turn.t)),
        }
    }
    let found = groups.into_iter().filter(|&(start, end, count, filled)| {
        let loud = || {
            let range = (start / FRAME_MS) as usize..((end / FRAME_MS) as usize).min(frames);
            median(range.filter(|&f| other[f]).map(loudness).collect()) >= CHAT_LOUDNESS * alone
        };
        count >= CHAT_TURNS && end - start >= CHAT_MIN_MS && filled as f64 >= CHAT_COVER * (end - start) as f64 && loud()
    });
    memnoter_core::merge_ranges(found.map(|(start, end, ..)| [(start - CHAT_PAD_MS).max(0), end + CHAT_PAD_MS]).collect())
}

fn median(mut values: Vec<f32>) -> f32 {
    values.sort_by(f32::total_cmp);
    values.get(values.len() / 2).copied().unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(t: i64, end: i64, speaker: i32) -> Turn {
        Turn { t: t * 1000, end: end * 1000, speaker }
    }

    fn word(t: i64, end: i64) -> Word {
        Word { t, end, text: "word".into(), voice: None }
    }

    /// Sound at each turn's loudness, silence elsewhere.
    fn audio(seconds: usize, loud: &[(Turn, i16)]) -> Vec<i16> {
        let mut pcm = vec![0; seconds * RATE];
        for (turn, level) in loud {
            for (i, sample) in pcm[turn.t as usize * 16..turn.end as usize * 16].iter_mut().enumerate() {
                *sample = if i % 2 == 0 { *level } else { -level };
            }
        }
        pcm
    }

    #[test]
    fn words_take_the_overlapping_or_nearest_voice_and_the_busiest_one_lectures() {
        let turns = [turn(0, 2, 7), turn(3, 20, 4)];
        let words = [word(100, 900), word(1800, 3100), word(2300, 2400), word(3500, 3900), word(30_000, 30_500)];
        let voices = analyse(&words, &turns, &audio(31, &[])).unwrap();
        // Speaker 4 talks most. A word far from any turn counts as the lecturer's.
        assert_eq!(voices.words, [1, 1, 1, 0, 0]);
        assert_eq!(analyse(&words, &[], &[]), None);
    }

    #[test]
    fn a_loud_exchange_is_a_chat_but_a_question_and_a_quiet_one_are_not() {
        let lecture = [turn(0, 20, 0), turn(40, 90, 0), turn(130, 200, 0)];
        let friends = [turn(22, 26, 1), turn(28, 33, 2)];
        let question = [turn(95, 103, 1)];
        let students = [turn(110, 114, 1), turn(116, 121, 2)];
        let turns: Vec<Turn> = lecture.iter().chain(&friends).chain(&question).chain(&students).copied().collect();
        let loud: Vec<(Turn, i16)> = turns.iter().map(|&t| (t, if students.iter().any(|s| s.t == t.t) { 1000 } else { 8000 })).collect();
        let voices = analyse(&[], &turns, &audio(200, &loud)).unwrap();
        assert_eq!(voices.chats, [[21_700, 33_300]]);
    }
}
