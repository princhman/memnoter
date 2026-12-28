//! Short recordings made straight into a note. The audio waits here until a
//! note has it. One that never reaches a note is handed to the lecture
//! recordings, whose worker saves it to Files.
use super::store;
use std::fs;
use std::path::Path;

/// The largest audio a note takes: MAX_AUDIO_BYTES in card-audio.ts.
pub const LIMIT: usize = 10 * 1024 * 1024;

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn folders(clips: &Path) -> Result<Vec<std::path::PathBuf>, String> {
    match fs::read_dir(clips) {
        Ok(entries) => entries.map(|entry| entry.map(|e| e.path()).map_err(text)).collect(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(text(error)),
    }
}

/// Hands over whatever is here to be saved to Files.
pub fn keep(clips: &Path, recordings: &Path) -> Result<(), String> {
    for dir in folders(clips)? {
        fs::create_dir_all(recordings).map_err(text)?;
        let name = dir.file_name().ok_or("The clip has no name")?;
        fs::rename(&dir, recordings.join(name)).map_err(text)?;
    }
    Ok(())
}

/// Drops what a note now has.
pub fn discard(clips: &Path) -> Result<(), String> {
    folders(clips)?.into_iter().try_for_each(|dir| fs::remove_dir_all(dir).map_err(text))
}

/// The finished clip as an .m4a file, or nothing if a note cannot take it and
/// it went to Files instead.
pub fn finish(clips: &Path, recordings: &Path, limit: usize) -> Result<Vec<u8>, String> {
    if let [dir] = folders(clips)?.as_slice() {
        match store::encode(dir) {
            Ok(bytes) if bytes.len() <= limit => return Ok(bytes),
            Ok(_) => {}
            Err(error) => eprintln!("Encoding a clip: {error}"),
        }
    }
    keep(clips, recordings)?;
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use memnoter_core::Core;
    use std::collections::HashSet;

    fn record(clips: &Path, seconds: usize) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let mut writer = store::Writer::create(clips, store::Live::default(), id.clone(), None, None, "Recording".into(), store::PART_SAMPLES).unwrap();
        let tone: Vec<i16> = (0..seconds * store::RATE).map(|i| ((i % 40) as i16 - 20) * 500).collect();
        writer.write(&tone).unwrap();
        id
    }

    #[test]
    fn a_clip_goes_to_a_note_or_else_to_files() {
        let dir = std::env::temp_dir().join(format!("memnoter-clip-{}", uuid::Uuid::new_v4()));
        let core = Core::open(dir.to_string_lossy().into_owned()).unwrap();
        let (clips, recordings) = (dir.join("clips"), dir.join("recordings"));
        let saved = || {
            let step = store::step(&core, &recordings, &store::Live::default(), None, &mut HashSet::new()).unwrap();
            step.saved.into_iter().map(|saved| saved.id).collect::<Vec<_>>()
        };

        record(&clips, 2);
        assert_eq!(&finish(&clips, &recordings, LIMIT).unwrap()[4..8], b"ftyp");
        discard(&clips).unwrap();
        keep(&clips, &recordings).unwrap();
        assert!(saved().is_empty());

        // Encoded, but the app quit before a note had it.
        let id = record(&clips, 2);
        finish(&clips, &recordings, LIMIT).unwrap();
        keep(&clips, &recordings).unwrap();
        assert_eq!(saved(), [id]);

        // More than a note takes.
        let id = record(&clips, 2);
        assert!(finish(&clips, &recordings, 1000).unwrap().is_empty());
        assert_eq!(saved(), [id]);
        assert!(folders(&clips).unwrap().is_empty());
        fs::remove_dir_all(dir).unwrap();
    }
}
