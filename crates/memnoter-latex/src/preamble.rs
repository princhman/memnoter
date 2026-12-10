use crate::{content_hash, Cancellation};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::Path};
#[derive(Serialize, Deserialize)]
pub(crate) struct State {
    pub signature: String,
    pub dependencies: BTreeMap<String, String>,
}
pub(crate) fn signature(input: &Path, main: &str, engine: &str) -> Result<Option<String>> {
    let bytes = fs::read(input.join(main))?;
    let source = std::str::from_utf8(&bytes)?;
    if source.contains("acmart") || source.contains("hyperxmp") {
        return Ok(None);
    }
    // Only admit a literal begin-document on its own source line. No generated wrapper.
    let Some(end) = source
        .lines()
        .scan(0usize, |offset, line| {
            let start = *offset;
            *offset += line.len() + 1;
            Some((start, line))
        })
        .find_map(|(pos, line)| (line.trim() == "\\begin{document}").then_some(pos))
    else {
        return Ok(None);
    };
    Ok(Some(content_hash(&serde_json::to_vec(&(
        engine,
        main,
        &bytes[..end],
        content_hash(include_bytes!("../manifest.json")),
        "-no-shell-escape -file-line-error -synctex=1 -recorder v1",
    ))?)))
}
pub(crate) fn valid(
    cache: &Path,
    input: &Path,
    tree: &Path,
    main: &str,
    engine: &str,
) -> Result<bool> {
    let Some(signature) = signature(input, main, engine)? else {
        return Ok(false);
    };
    let Some(state) = fs::read(cache.join("preamble.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<State>(&b).ok())
    else {
        return Ok(false);
    };
    if state.signature != signature || !cache.join("preamble.fmt").is_file() {
        return Ok(false);
    }
    for (name, digest) in state.dependencies {
        let path = if let Some(n) = name.strip_prefix("project/") {
            input.join(n)
        } else if let Some(n) = name.strip_prefix("toolchain/") {
            tree.join(n)
        } else {
            return Ok(false);
        };
        if !fs::read(path).is_ok_and(|b| content_hash(&b) == digest) {
            return Ok(false);
        }
    }
    Ok(true)
}
pub(crate) fn record(
    input: &Path,
    tree: &Path,
    out: &Path,
    main: &str,
    signature: String,
    cancel: &Cancellation,
) -> Result<State> {
    let stem = Path::new(main).file_stem().unwrap().to_string_lossy();
    let fls = fs::read_to_string(out.join(format!("{stem}.fls")))?;
    let mut dependencies = BTreeMap::new();
    for line in fls.lines().filter_map(|l| l.strip_prefix("INPUT ")) {
        cancel.check()?;
        let (name, path) = if let Some(n) = line.strip_prefix("/toolchain/") {
            (format!("toolchain/{n}"), tree.join(n))
        } else if let Ok(n) = Path::new(line).strip_prefix(tree) {
            (format!("toolchain/{}", n.display()), tree.join(n))
        } else if let Some(n) = line
            .strip_prefix("/project/")
            .or_else(|| line.strip_prefix("./"))
        {
            (format!("project/{n}"), input.join(n))
        } else if let Ok(n) = Path::new(line).strip_prefix(input) {
            (format!("project/{}", n.display()), input.join(n))
        } else {
            continue;
        };
        let name = Path::new(&name)
            .components()
            .collect::<std::path::PathBuf>()
            .to_string_lossy()
            .into_owned();
        if name == format!("project/{main}") {
            continue;
        }
        let bytes = fs::read(&path).with_context(|| format!("Read preamble dependency {name}"))?;
        dependencies.insert(name, content_hash(&bytes));
    }
    Ok(State {
        signature,
        dependencies,
    })
}
