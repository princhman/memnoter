//! Microphone capture on its own thread, so it outlives any window.
use super::awake::Awake;
use super::store::{Writer, RATE};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Meter {
    pub stop: AtomicBool,
    pub samples: AtomicU64,
    /// Set while nothing but digital silence has arrived, as when macOS
    /// withholds the microphone.
    pub silent: AtomicBool,
    /// Set while audio arrives but cannot be written, as on a full disk.
    pub unwritten: AtomicBool,
}

/// A working microphone delivers many times a second.
const STALLED: Duration = Duration::from_secs(3);

/// Averages input frames down to 16 kHz mono.
pub(super) struct Resampler {
    step: f64,
    position: f64,
    sum: f32,
    count: u32,
}

impl Resampler {
    pub(super) fn new(rate: u32) -> Self {
        Self { step: RATE as f64 / rate as f64, position: 0.0, sum: 0.0, count: 0 }
    }

    pub(super) fn push(&mut self, input: &[f32], out: &mut Vec<i16>) {
        for &sample in input {
            self.sum += sample;
            self.count += 1;
            self.position += self.step;
            while self.position >= 1.0 {
                let value = self.sum / self.count.max(1) as f32;
                out.push((value.clamp(-1.0, 1.0) * 32767.0) as i16);
                self.position -= 1.0;
                if self.position < 1.0 {
                    (self.sum, self.count) = (0.0, 0);
                }
            }
        }
    }
}

struct Input {
    _stream: cpal::Stream,
    frames: Receiver<Vec<f32>>,
    failed: Arc<AtomicBool>,
    rate: u32,
}

fn mono<T: Copy>(data: &[T], channels: usize, convert: impl Fn(T) -> f32, send: &Sender<Vec<f32>>) {
    let frames = data.chunks(channels).map(|frame| frame.iter().map(|&s| convert(s)).sum::<f32>() / channels as f32);
    let _ = send.send(frames.collect());
}

#[cfg(not(target_os = "linux"))]
fn input_config(device: &cpal::Device) -> Result<cpal::SupportedStreamConfig, cpal::Error> {
    device.default_input_config()
}

/// ALSA's own default can be an unusual rate or layout that the sound server
/// only pretends to have, so ask for an ordinary one.
#[cfg(target_os = "linux")]
fn input_config(device: &cpal::Device) -> Result<cpal::SupportedStreamConfig, cpal::Error> {
    use cpal::SampleFormat::{F32, I16, I32};
    let configs: Vec<_> = device.supported_input_configs()?.collect();
    let ordinary = [48_000, 44_100, 32_000, 16_000].into_iter().find_map(|rate| {
        [1, 2].into_iter().find_map(|channels| {
            [F32, I16, I32].into_iter().find_map(|format| {
                configs.iter()
                    .filter(|c| c.channels() == channels && c.sample_format() == format)
                    .find_map(|c| c.try_with_sample_rate(rate))
            })
        })
    });
    match ordinary {
        Some(config) => Ok(config),
        None => device.default_input_config(),
    }
}

fn explain(error: cpal::Error) -> String {
    let message = error.to_string();
    // Windows reports a privacy setting as "access denied".
    if cfg!(windows) && (message.contains("0x80070005") || message.contains("-2147024891")) {
        return "Windows is not letting Memnoter use the microphone. Open Settings, Privacy & security, Microphone, and turn on access for desktop apps.".into();
    }
    message
}

fn open_input() -> Result<Input, String> {
    let device = cpal::default_host().default_input_device().ok_or("No microphone was found")?;
    let config = input_config(&device).map_err(explain)?;
    let (channels, rate) = (config.channels() as usize, config.sample_rate());
    let (send, frames) = channel();
    let failed = Arc::new(AtomicBool::new(false));
    let lost = failed.clone();
    let on_error = move |error: cpal::Error| {
        eprintln!("Microphone: {error}");
        if !matches!(error.kind(), cpal::ErrorKind::Xrun | cpal::ErrorKind::RealtimeDenied) {
            lost.store(true, Ordering::SeqCst);
        }
    };
    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => device.build_input_stream(config.into(), move |data: &[f32], _: &_| mono(data, channels, |s| s, &send), on_error, None),
        cpal::SampleFormat::I16 => device.build_input_stream(config.into(), move |data: &[i16], _: &_| mono(data, channels, |s| s as f32 / 32768.0, &send), on_error, None),
        #[cfg(not(target_os = "macos"))]
        cpal::SampleFormat::I32 => device.build_input_stream(config.into(), move |data: &[i32], _: &_| mono(data, channels, |s| s as f32 / 2_147_483_648.0, &send), on_error, None),
        format => return Err(format!("Unsupported microphone format {format}")),
    }
    .map_err(explain)?;
    stream.play().map_err(explain)?;
    Ok(Input { _stream: stream, frames, failed, rate })
}

/// Debug and Windows smoke builds can record a 16 kHz mono WAV file in real
/// time instead of the microphone, so the feature can be tried without
/// recording a room, or on a runner that has no microphone.
#[cfg(any(debug_assertions, feature = "windows-smoke"))]
fn file_input() -> Option<std::path::PathBuf> {
    std::env::var_os("MEMNOTER_RECORD_FILE").map(Into::into)
}
#[cfg(not(any(debug_assertions, feature = "windows-smoke")))]
fn file_input() -> Option<std::path::PathBuf> {
    None
}

fn play_file(path: std::path::PathBuf, writer: &mut Writer, meter: &Meter) -> Result<(), String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let samples: Vec<i16> = bytes.get(44..).unwrap_or_default().as_chunks::<2>().0.iter().map(|&b| i16::from_le_bytes(b)).collect();
    let mut blocks = samples.chunks(RATE / 10).cycle();
    let begun = std::time::Instant::now();
    while !meter.stop.load(Ordering::SeqCst) {
        // Paced by the clock: sleeps stretch when the app is in the background.
        while meter.samples.load(Ordering::SeqCst) < (begun.elapsed().as_secs_f64() * RATE as f64) as u64 {
            let block = blocks.next().ok_or("The test audio is empty")?;
            writer.write(block)?;
            meter.samples.fetch_add(block.len() as u64, Ordering::SeqCst);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

/// Records until stopped. `started` reports whether the input could be opened.
pub fn run(mut writer: Writer, meter: Arc<Meter>, started: Sender<Result<(), String>>) {
    // Holds off App Nap and idle sleep for the length of the recording.
    let _awake = Awake::new("Recording a lecture");
    if let Some(path) = file_input() {
        let _ = started.send(Ok(()));
        if let Err(error) = play_file(path, &mut writer, &meter) {
            eprintln!("Test recording: {error}");
        }
    } else {
        record(&mut writer, &meter, started);
    }
}

fn record(writer: &mut Writer, meter: &Meter, started: Sender<Result<(), String>>) {
    let mut input = match open_input() {
        Ok(input) => input,
        Err(error) => {
            let _ = started.send(Err(error));
            return;
        }
    };
    let _ = started.send(Ok(()));
    let mut resampler = Resampler::new(input.rate);
    let mut heard = false;
    let mut out = Vec::new();
    let mut last = Instant::now();
    while !meter.stop.load(Ordering::SeqCst) {
        if input.failed.load(Ordering::SeqCst) {
            // A headset was unplugged or the device changed: carry on with the default.
            match open_input() {
                Ok(next) => {
                    resampler = Resampler::new(next.rate);
                    input = next;
                }
                Err(_) => {
                    meter.silent.store(true, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_secs(1));
                    continue;
                }
            }
        }
        let Ok(frames) = input.frames.recv_timeout(Duration::from_millis(200)) else {
            if last.elapsed() > STALLED {
                meter.silent.store(true, Ordering::SeqCst);
                input.failed.store(true, Ordering::SeqCst);
                last = Instant::now();
            }
            continue;
        };
        last = Instant::now();
        out.clear();
        resampler.push(&frames, &mut out);
        heard |= out.iter().any(|&s| s != 0);
        if let Err(error) = writer.write(&out) {
            // Most likely a full disk. What is already written is kept.
            if !meter.unwritten.swap(true, Ordering::SeqCst) {
                eprintln!("Writing the recording: {error}");
            }
            continue;
        }
        meter.unwritten.store(false, Ordering::SeqCst);
        let total = meter.samples.fetch_add(out.len() as u64, Ordering::SeqCst) + out.len() as u64;
        meter.silent.store(!heard && total > 3 * RATE as u64, Ordering::SeqCst);
    }
    drop(input._stream);
    // Whatever was captured before the stream closed.
    for frames in input.frames.try_iter() {
        out.clear();
        resampler.push(&frames, &mut out);
        let _ = writer.write(&out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampling_keeps_the_duration() {
        for rate in [16_000, 44_100, 48_000] {
            let mut resampler = Resampler::new(rate);
            let mut out = Vec::new();
            for block in vec![0.25f32; rate as usize].chunks(512) {
                resampler.push(block, &mut out);
            }
            assert!((RATE as i64 - out.len() as i64).abs() <= 1, "{rate}: {}", out.len());
            assert!(out.iter().all(|&s| s == 8191));
        }
    }
}
