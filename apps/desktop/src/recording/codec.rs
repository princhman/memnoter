//! AAC in an .m4a file for Windows and Linux, matching what the Mac and iPhone
//! record: AAC-LC, 16 kHz mono, 32 kbps. FDK AAC encodes and Symphonia reads,
//! both built into the app, so no system codec is involved.
use super::store::RATE;
use fdk_aac::enc::{AudioObjectType, BitRate, ChannelMode, Encoder, EncoderParams, Transport};
use std::io::Write;
use std::path::Path;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as Symphonia;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

fn text(error: impl std::fmt::Display) -> String {
    format!("Audio conversion failed: {error}")
}

/// Writes 16-bit little-endian 16 kHz mono samples as an .m4a file.
pub fn encode(pcm: &[u8], path: &Path) -> Result<(), String> {
    let encoder = Encoder::new(EncoderParams {
        bit_rate: BitRate::Cbr(32_000),
        sample_rate: RATE as u32,
        transport: Transport::Raw,
        channels: ChannelMode::Mono,
        audio_object_type: AudioObjectType::Mpeg4LowComplexity,
    })
    .map_err(|e| text(format!("{e:?}")))?;
    let info = encoder.info().map_err(|e| text(format!("{e:?}")))?;
    let (frame, delay) = (info.frameLength as usize, info.nDelay as usize);
    let config = info.confBuf[..info.confSize as usize].to_vec();
    let samples = pcm.len() / 2;
    // Enough frames for the encoder's delay and every sample after it.
    let frames = (samples + delay).div_ceil(frame);
    let (mut data, mut sizes) = (Vec::new(), Vec::with_capacity(frames));
    let mut packet = [0u8; 8192];
    let mut input = vec![0i16; frame];
    let mut at = 0;
    while sizes.len() < frames {
        for sample in &mut input {
            *sample = pcm.get(at..at + 2).map_or(0, |b| i16::from_le_bytes([b[0], b[1]]));
            at += 2;
        }
        let out = encoder.encode(&input, &mut packet).map_err(|e| text(format!("{e:?}")))?;
        if out.input_consumed != frame {
            return Err(text("the encoder took only part of a frame"));
        }
        if out.output_size > 0 {
            data.extend_from_slice(&packet[..out.output_size]);
            sizes.push(out.output_size as u32);
        }
    }
    let file = container(&data, &sizes, frame as u32, delay as u32, samples as u32, &config);
    let mut output = std::fs::File::create(path).map_err(text)?;
    output.write_all(&file).and_then(|()| output.sync_all()).map_err(text)
}

fn atom(kind: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
    let size = 8 + parts.iter().map(|part| part.len()).sum::<usize>();
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(&(size as u32).to_be_bytes());
    out.extend_from_slice(kind);
    parts.iter().for_each(|part| out.extend_from_slice(part));
    out
}

fn words(values: &[u32]) -> Vec<u8> {
    values.iter().flat_map(|v| v.to_be_bytes()).collect()
}

/// An MPEG-4 descriptor, small enough for a one-byte length.
fn descriptor(tag: u8, body: &[u8]) -> Vec<u8> {
    [&[tag, body.len() as u8], body].concat()
}

/// A one-track file with the index ahead of the audio. The edit list says how
/// much of the decoded audio is the encoder's delay and padding.
fn container(data: &[u8], sizes: &[u32], frame: u32, delay: u32, samples: u32, config: &[u8]) -> Vec<u8> {
    let rate = RATE as u32;
    let count = sizes.len() as u32;
    let total = count * frame;
    let matrix = words(&[0x1_0000, 0, 0, 0, 0x1_0000, 0, 0, 0, 0x4000_0000]);
    let ftyp = atom(b"ftyp", &[b"M4A ", &words(&[0]), b"M4A mp42isom"]);
    let decoder = [&[0x40, 0x15, 0, 0, 0][..], &words(&[32_000, 32_000]), &descriptor(5, config)].concat();
    let es = [&[0, 0, 0][..], &descriptor(4, &decoder), &descriptor(6, &[2])].concat();
    let esds = atom(b"esds", &[&words(&[0]), &descriptor(3, &es)]);
    let mp4a = atom(b"mp4a", &[&[0; 6], &[0, 1], &[0; 8], &[0, 1, 0, 16, 0, 0, 0, 0], &words(&[rate << 16]), &esds]);
    let moov = |offset: u32| {
        let stbl = atom(b"stbl", &[
            &atom(b"stsd", &[&words(&[0, 1]), &mp4a]),
            &atom(b"stts", &[&words(&[0, 1, count, frame])]),
            &atom(b"stsc", &[&words(&[0, 1, 1, count, 1])]),
            &atom(b"stsz", &[&words(&[0, 0, count]), &words(sizes)]),
            &atom(b"stco", &[&words(&[0, 1, offset])]),
        ]);
        let minf = atom(b"minf", &[
            &atom(b"smhd", &[&words(&[0, 0])]),
            &atom(b"dinf", &[&atom(b"dref", &[&words(&[0, 1]), &atom(b"url ", &[&words(&[1])])])]),
            &stbl,
        ]);
        let mdia = atom(b"mdia", &[
            &atom(b"mdhd", &[&words(&[0, 0, 0, rate, total]), &[0x55, 0xc4, 0, 0]]),
            &atom(b"hdlr", &[&words(&[0, 0]), b"soun", &words(&[0, 0, 0]), b"Memnoter\0"]),
            &minf,
        ]);
        let trak = atom(b"trak", &[
            &atom(b"tkhd", &[&words(&[7, 0, 0, 1, 0, samples, 0, 0]), &[0, 0, 0, 0, 1, 0, 0, 0], &matrix, &words(&[0, 0])]),
            &atom(b"edts", &[&atom(b"elst", &[&words(&[0, 1, samples, delay]), &[0, 1, 0, 0]])]),
            &mdia,
        ]);
        let mvhd = atom(b"mvhd", &[&words(&[0, 0, 0, rate, samples, 0x1_0000]), &[1, 0], &[0; 10], &matrix, &[0; 24], &words(&[2])]);
        atom(b"moov", &[&mvhd, &trak])
    };
    let offset = (ftyp.len() + moov(0).len() + 8) as u32;
    [ftyp, moov(offset), atom(b"mdat", &[data])].concat()
}

/// The first box of this kind among the boxes in `data`.
fn child<'a>(data: &'a [u8], kind: &[u8]) -> Option<&'a [u8]> {
    let mut at = 0;
    while at + 8 <= data.len() {
        let size = u32::from_be_bytes(data[at..at + 4].try_into().ok()?) as usize;
        let (header, size) = match size {
            0 => (8, data.len() - at),
            1 => (16, u64::from_be_bytes(data.get(at + 8..at + 16)?.try_into().ok()?) as usize),
            size => (8, size),
        };
        if size < header {
            return None;
        }
        if &data[at + 4..at + 8] == kind {
            return data.get(at + header..(at + size).min(data.len()));
        }
        at = at.checked_add(size)?;
    }
    None
}

fn number(data: &[u8], at: usize, bytes: usize) -> Option<u64> {
    Some(data.get(at..at + bytes)?.iter().fold(0, |n, &b| n << 8 | b as u64))
}

/// What the file says to leave out: samples to skip at the start and, if known,
/// how many follow. Apple writes this as an edit list or an iTunSMPB note.
fn trim(file: &[u8]) -> (usize, Option<usize>) {
    let edit = || {
        let moov = child(file, b"moov")?;
        let movie = child(moov, b"mvhd")?;
        let trak = child(moov, b"trak")?;
        let media = child(child(trak, b"mdia")?, b"mdhd")?;
        let elst = child(child(trak, b"edts")?, b"elst")?;
        let wide = *elst.first()? == 1;
        let width = if wide { 8 } else { 4 };
        let movie_rate = number(movie, if movie[0] == 1 { 20 } else { 12 }, 4)?;
        let media_rate = number(media, if media[0] == 1 { 20 } else { 12 }, 4)?;
        let duration = number(elst, 8, width)?;
        let start = number(elst, 8 + width, width)?;
        let at_rate = |n: u64, rate: u64| (n * RATE as u64).checked_div(rate);
        Some((at_rate(start, media_rate)? as usize, Some(at_rate(duration, movie_rate)? as usize).filter(|&n| n > 0)))
    };
    let note = || {
        let at = file.windows(8).position(|w| w == b"iTunSMPB")?;
        let data = &file[at..(at + 200).min(file.len())];
        let from = data.windows(4).position(|w| w == b"data")? + 12;
        // What follows the note is not text: Apple pads with a `free` box.
        let note = String::from_utf8_lossy(data.get(from..)?);
        let mut fields = note.split_whitespace().skip(1);
        let mut hex = || usize::from_str_radix(fields.next()?, 16).ok();
        let (delay, _padding, samples) = (hex()?, hex()?, hex()?);
        Some((delay, Some(samples)))
    };
    edit().or_else(note).unwrap_or((0, None))
}

/// The samples in an .m4a file as a WAV file, for a webview that cannot play
/// AAC.
pub fn decode_wav(path: &Path) -> Result<Vec<u8>, String> {
    let mut wav = decode_after(path, 44)?;
    let size = (wav.len() - 44) as u32;
    let format = words_le(&[16, 0x0001_0001, RATE as u32, 2 * RATE as u32, 0x0010_0002]);
    let header = [&b"RIFF"[..], &(36 + size).to_le_bytes(), b"WAVEfmt ", &format, b"data", &size.to_le_bytes()].concat();
    wav[..44].copy_from_slice(&header);
    Ok(wav)
}

fn words_le(values: &[u32]) -> Vec<u8> {
    values.iter().flat_map(|v| v.to_le_bytes()).collect()
}

/// Reads an .m4a file, with or without the extension, as 16-bit 16 kHz mono.
pub fn decode(path: &Path) -> Result<Vec<u8>, String> {
    decode_after(path, 0)
}

/// How long an .m4a file plays, as it says itself, without decoding it.
pub fn seconds(path: &Path) -> Result<Option<f64>, String> {
    let file = std::fs::read(path).map_err(text)?;
    Ok(length(&file).map(|samples| samples as f64 / RATE as f64))
}

/// The number of samples the file says it holds.
fn length(file: &[u8]) -> Option<usize> {
    let movie = || {
        let movie = child(child(file, b"moov")?, b"mvhd")?;
        let wide = *movie.first()? == 1;
        let rate = number(movie, if wide { 20 } else { 12 }, 4)?;
        let duration = if wide { number(movie, 24, 8)? } else { number(movie, 16, 4)? };
        Some((duration.checked_mul(RATE as u64)? / rate.max(1)) as usize)
    };
    trim(file).1.or_else(movie).filter(|&samples| samples > 0)
}

/// The decoded samples after `lead` empty bytes, held only once.
fn decode_after(path: &Path, lead: usize) -> Result<Vec<u8>, String> {
    let file = std::fs::read(path).map_err(text)?;
    let (mut skip, mut left) = trim(&file);
    // Room for all of it at once, so that a long lecture is not copied while
    // it grows. A damaged file cannot ask for more than its size allows.
    let expected = length(&file).unwrap_or(0).min(file.len().saturating_mul(32));
    let mut out = Vec::with_capacity(lead + 2 * expected);
    out.resize(lead, 0);
    let source = MediaSourceStream::new(Box::new(std::io::Cursor::new(file)), Default::default());
    let mut format = symphonia::default::get_probe()
        .format(Hint::new().with_extension("m4a"), source, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(text)?
        .format;
    let track = format.default_track().ok_or_else(|| text("there is no audio in the file"))?;
    let id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(text)?;
    let (mut mono, mut samples, mut resampler) = (Vec::new(), Vec::new(), None);
    while left != Some(0) {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(Symphonia::IoError(error)) if error.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(error) => return Err(text(error)),
        };
        if packet.track_id() != id {
            continue;
        }
        let audio = decoder.decode(&packet).map_err(text)?;
        let spec = *audio.spec();
        let mut buffer = SampleBuffer::<f32>::new(audio.capacity() as u64, spec);
        buffer.copy_interleaved_ref(audio);
        let channels = spec.channels.count().max(1);
        mono.clear();
        mono.extend(buffer.samples().chunks(channels).map(|f| f.iter().sum::<f32>() / channels as f32));
        samples.clear();
        if spec.rate == RATE as u32 {
            samples.extend(mono.iter().map(|&s| (s * 32768.0).clamp(-32768.0, 32767.0) as i16));
        } else {
            resampler.get_or_insert_with(|| super::capture::Resampler::new(spec.rate)).push(&mono, &mut samples);
        }
        let skipped = skip.min(samples.len());
        skip -= skipped;
        let kept = &samples[skipped..];
        let kept = &kept[..left.map_or(kept.len(), |n| n.min(kept.len()))];
        left = left.map(|n| n - kept.len());
        out.extend(kept.iter().flat_map(|s| s.to_le_bytes()));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_comes_back_as_long_and_in_step_as_it_went_in() {
        let dir = std::env::temp_dir().join(format!("memnoter-codec-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // Three seconds of quiet with one burst, to see that nothing shifts.
        let samples: Vec<i16> = (0..3 * RATE)
            .map(|i| if (RATE..RATE + RATE / 10).contains(&i) { ((i % 20) as i16 - 10) * 1000 } else { 0 })
            .collect();
        let pcm: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let path = dir.join("audio.m4a");
        encode(&pcm, &path).unwrap();
        let back = decode(&path).unwrap();
        assert_eq!(back.len(), pcm.len());
        assert_eq!(seconds(&path).unwrap(), Some(3.0));
        assert_eq!(decode_wav(&path).unwrap()[44..], back);
        let loud = back.as_chunks::<2>().0.iter().position(|&b| i16::from_le_bytes(b).unsigned_abs() > 3000).unwrap();
        assert!((loud as i64 - RATE as i64).abs() < 160, "{loud}");
        // 32 kbps, so three hours stays under the file limit.
        assert!(std::fs::metadata(&path).unwrap().len() < 16_000);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// An iPhone file has no edit list; it says how much to drop in a note.
    #[test]
    fn apples_note_is_read_when_padding_follows_it() {
        let mut file = b"iTunSMPB\0\0\0\x84data\0\0\0\x01\0\0\0\0 00000000 00000840 0000027F 0000000000119541 00000000".to_vec();
        file.extend_from_slice(b"\0\0\x48\xe9free");
        assert_eq!(trim(&file), (2112, Some(1_152_321)));
    }
}
