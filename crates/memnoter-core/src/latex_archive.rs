//! Validate the portable LaTeX project before any bytes enter the asset store.
use crate::CommandResult;
use std::{
    collections::HashSet,
    io::{Cursor, Read},
};
const LIMIT: u64 = 50 * 1024 * 1024;

pub(crate) fn validate(bytes: &[u8]) -> CommandResult<()> {
    if bytes.len() as u64 > LIMIT {
        return Err("LaTeX project exceeds 50 MB".into());
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    if archive.len() > 1001 {
        return Err("LaTeX projects allow at most 500 files".into());
    }
    let mut names = HashSet::new();
    let mut files = HashSet::new();
    let mut total = 0u64;
    let mut marker = None;
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).map_err(|e| e.to_string())?;
        let name = file.name().to_owned();
        let path = name.trim_end_matches('/');
        if path.is_empty()
            || path.contains('\\')
            || path.contains(':')
            || path.chars().any(char::is_control)
            || path.starts_with('/')
            || path
                .split('/')
                .any(|p| p.is_empty() || p == "." || p == "..")
        {
            return Err("Invalid LaTeX project path".into());
        }
        if file
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err("Symlinks are not allowed in LaTeX projects".into());
        }
        if !names.insert(path.to_lowercase()) {
            return Err("Duplicate LaTeX project path".into());
        }
        total = total
            .checked_add(file.size())
            .ok_or("LaTeX project is too large")?;
        if total > LIMIT {
            return Err("Unpacked LaTeX project exceeds 50 MB".into());
        }
        // Read every entry, bounded independently of the ZIP's declared sizes.
        let mut data = Vec::new();
        (&mut file)
            .take(LIMIT + 1)
            .read_to_end(&mut data)
            .map_err(|e| e.to_string())?;
        if data.len() as u64 != file.size() {
            return Err("Invalid LaTeX entry size".into());
        }
        if !file.is_dir() {
            files.insert(name.clone());
        }
        if name == "memnoter-latex.json" {
            marker = Some(data);
        }
    }
    if files.len().saturating_sub(1) > 500 {
        return Err("LaTeX projects allow at most 500 files".into());
    }
    let marker: serde_json::Value =
        serde_json::from_slice(&marker.ok_or("Missing memnoter-latex.json")?)
            .map_err(|e| e.to_string())?;
    let main = marker["main"].as_str().ok_or("Missing LaTeX main file")?;
    if marker["version"] != 1 || !main.to_lowercase().ends_with(".tex") || !files.contains(main) {
        return Err("Invalid LaTeX main file or project version".into());
    }
    Ok(())
}

fn junk(path: &str) -> bool {
    path.split('/')
        .any(|part| ["__MACOSX", ".DS_Store", ".git"].contains(&part))
        || [
            ".aux",
            ".log",
            ".out",
            ".toc",
            ".fls",
            ".fdb_latexmk",
            ".synctex.gz",
        ]
        .iter()
        .any(|suffix| path.to_lowercase().ends_with(suffix))
}
fn select_main(files: &[(String, Vec<u8>)]) -> CommandResult<String> {
    let mut tex: Vec<_> = files
        .iter()
        .filter(|(name, _)| name.to_lowercase().ends_with(".tex"))
        .collect();
    if tex.is_empty() {
        return Err("This project contains no .tex files".into());
    }
    let roots: Vec<_> = tex
        .iter()
        .copied()
        .filter(|(_, bytes)| String::from_utf8_lossy(bytes).contains("\\documentclass"))
        .collect();
    if !roots.is_empty() {
        tex = roots;
    }
    tex.sort_by_key(|(name, _)| (name != "main.tex", name.matches('/').count(), name.clone()));
    Ok(tex[0].0.clone())
}
pub(crate) fn import(name: &str, bytes: Vec<u8>) -> CommandResult<Vec<u8>> {
    if name.to_lowercase().ends_with(".tex") && !bytes.starts_with(b"PK") {
        std::str::from_utf8(&bytes).map_err(|_| "LaTeX source must be UTF-8")?;
        return pack(vec![("main.tex".to_owned(), bytes)], "main.tex");
    }
    if !name.to_lowercase().ends_with(".zip") {
        return Ok(bytes);
    }
    let mut zip = zip::ZipArchive::new(Cursor::new(&bytes)).map_err(|e| e.to_string())?;
    if zip.by_name("memnoter-latex.json").is_ok() {
        validate(&bytes)?;
        return Ok(bytes);
    }
    if zip.len() > 1000 {
        return Err("Too many project entries".into());
    }
    let mut files = Vec::new();
    let mut total = 0u64;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(|e| e.to_string())?;
        if entry
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err("Symlinks are not allowed".into());
        }
        if entry.is_dir() || junk(entry.name()) {
            continue;
        }
        total = total
            .checked_add(entry.size())
            .ok_or("Project is too large")?;
        if total > LIMIT {
            return Err("Unpacked LaTeX project exceeds 50 MB".into());
        }
        let mut content = Vec::new();
        (&mut entry)
            .take(LIMIT + 1)
            .read_to_end(&mut content)
            .map_err(|e| e.to_string())?;
        if content.len() as u64 != entry.size() {
            return Err("Invalid project entry size".into());
        }
        files.push((entry.name().to_owned(), content));
    }
    let main = select_main(&files)?;
    pack(files, &main)
}
pub(crate) fn import_folder(path: &std::path::Path) -> CommandResult<Vec<u8>> {
    fn visit(
        root: &std::path::Path,
        dir: &std::path::Path,
        files: &mut Vec<(String, Vec<u8>)>,
        total: &mut u64,
    ) -> CommandResult<()> {
        for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            let name = path
                .strip_prefix(root)
                .map_err(|e| e.to_string())?
                .to_str()
                .ok_or("Invalid project path")?
                .replace(std::path::MAIN_SEPARATOR, "/");
            if junk(&name) {
                continue;
            }
            let metadata = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            if metadata.file_type().is_symlink() {
                return Err("Symlinks are not allowed".into());
            }
            if metadata.is_dir() {
                visit(root, &path, files, total)?;
                continue;
            }
            if !metadata.is_file() || files.len() >= 500 {
                return Err("Too many or unsupported project files".into());
            }
            let mut bytes = Vec::new();
            std::fs::File::open(path)
                .map_err(|e| e.to_string())?
                .take(LIMIT.saturating_sub(*total) + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            *total += bytes.len() as u64;
            if *total > LIMIT {
                return Err("Project exceeds 50 MB".into());
            }
            files.push((name, bytes));
        }
        Ok(())
    }
    let mut files = Vec::new();
    visit(path, path, &mut files, &mut 0)?;
    let main = select_main(&files)?;
    pack(files, &main)
}

fn pack(mut files: Vec<(String, Vec<u8>)>, main: &str) -> CommandResult<Vec<u8>> {
    use std::io::Write;
    files.push((
        "memnoter-latex.json".into(),
        serde_json::to_vec(&serde_json::json!({"version":1,"main":main}))
            .map_err(|e| e.to_string())?,
    ));
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in files {
        archive
            .start_file(
                name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored)
                    .last_modified_time(zip::DateTime::default()),
            )
            .map_err(|e| e.to_string())?;
        archive.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    let bytes = archive.finish().map_err(|e| e.to_string())?.into_inner();
    validate(&bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn source_wrap_is_deterministic_and_valid() {
        let source = b"\\documentclass{article}".to_vec();
        let one = import("article.tex", source.clone()).unwrap();
        assert_eq!(
            pack(
                vec![
                    ("main.tex".into(), source.clone()),
                    ("z.png".into(), vec![1, 2])
                ],
                "main.tex"
            )
            .unwrap(),
            pack(
                vec![
                    ("z.png".into(), vec![1, 2]),
                    ("main.tex".into(), source.clone())
                ],
                "main.tex"
            )
            .unwrap()
        );
        assert_eq!(one, import("article.tex", source).unwrap());
        validate(&one).unwrap();
        assert!(import("bad.tex", vec![255]).is_err());
    }
    #[test]
    fn rejects_unsafe_paths_duplicate_names_missing_main_and_bombs() {
        for names in [
            vec!["../bad.tex"],
            vec!["/bad.tex"],
            vec!["a\\bad.tex"],
            vec!["Main.tex", "main.tex"],
            vec!["other.tex"],
        ] {
            assert!(pack(
                names
                    .into_iter()
                    .map(|name| (name.into(), b"text".to_vec()))
                    .collect(),
                "main.tex"
            )
            .is_err());
        }
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "main.tex",
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
        zip.write_all(&vec![0; LIMIT as usize + 1]).unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        assert!(validate(&bytes).unwrap_err().contains("Unpacked"));
        assert!(pack(vec![("main.tex".into(), b"text".to_vec())], "main.txt").is_err());
    }
}
