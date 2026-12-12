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
    let Ok(source) = std::str::from_utf8(&bytes) else {
        return Ok(None);
    };
    if source.contains("acmart") || source.contains("hyperxmp") {
        return Ok(None);
    }
    // A candidate boundary is checked against the engine's dump line before publication.
    let Some(end) = source
        .split_inclusive('\n')
        .scan(0usize, |offset, line| {
            let start = *offset;
            *offset += line.len();
            Some((start, line))
        })
        .find_map(|(pos, line)| (line.trim() == "\\begin{document}").then_some(pos))
    else {
        return Ok(None);
    };
    let mut topology = Vec::new();
    fn collect(root: &Path, dir: &Path, names: &mut Vec<String>) -> Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                collect(root, &entry.path(), names)?;
            } else if entry.file_type()?.is_file()
                && !matches!(
                    entry.path().extension().and_then(|s| s.to_str()),
                    Some("aux" | "toc" | "out" | "bbl" | "bcf" | "nav" | "snm" | "vrb")
                )
            {
                names.push(
                    entry
                        .path()
                        .strip_prefix(root)?
                        .to_string_lossy()
                        .into_owned(),
                );
            }
        }
        Ok(())
    }
    collect(input, input, &mut topology)?;
    topology.sort();
    Ok(Some(content_hash(&serde_json::to_vec(&(
        topology,
        if cfg!(target_os = "macos") {
            input.to_string_lossy().into_owned()
        } else {
            "/project".to_string()
        },
        engine,
        main,
        &bytes[..end],
        crate::bundle::toolchain_id(),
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
    Ok(cache.join("preamble.fmt").is_file()
        && matches_state(cache, "preamble.json", input, tree, main, engine)?)
}
pub(crate) fn failed(
    cache: &Path,
    input: &Path,
    tree: &Path,
    main: &str,
    engine: &str,
) -> Result<bool> {
    matches_state(cache, "preamble.failed", input, tree, main, engine)
}
fn matches_state(
    cache: &Path,
    name: &str,
    input: &Path,
    tree: &Path,
    main: &str,
    engine: &str,
) -> Result<bool> {
    let Some(signature) = signature(input, main, engine)? else {
        return Ok(false);
    };
    let Some(state) = fs::read(cache.join(name))
        .ok()
        .and_then(|b| serde_json::from_slice::<State>(&b).ok())
    else {
        return Ok(false);
    };
    if state.signature != signature {
        return Ok(false);
    }
    for (name, digest) in state.dependencies {
        let path = if let Some(n) = name.strip_prefix("project/") {
            if crate::validate_name(n).is_err() {
                return Ok(false);
            }
            input.join(n)
        } else if let Some(n) = name.strip_prefix("toolchain/") {
            if crate::validate_name(n).is_err() {
                return Ok(false);
            }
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
pub(crate) fn failure_state(
    input: &Path,
    tree: &Path,
    out: &Path,
    main: &str,
    signature: String,
    cancel: &Cancellation,
) -> Result<State> {
    if let Ok(state) = record(input, tree, out, main, signature.clone(), cancel) {
        return Ok(state);
    }
    let mut dependencies = tree_state(tree);
    fn walk(
        root: &Path,
        dir: &Path,
        main: &str,
        dependencies: &mut BTreeMap<String, String>,
        cancel: &Cancellation,
    ) -> Result<()> {
        for entry in fs::read_dir(dir)? {
            cancel.check()?;
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                walk(root, &entry.path(), main, dependencies, cancel)?;
            } else if entry.file_type()?.is_file() {
                let path = entry.path();
                let name = path.strip_prefix(root)?.to_string_lossy();
                if name != main {
                    dependencies.insert(format!("project/{name}"), content_hash(&fs::read(path)?));
                }
            }
        }
        Ok(())
    }
    walk(input, input, main, &mut dependencies, cancel)?;
    Ok(State {
        signature,
        dependencies,
    })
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
    let mut dependencies = tree_state(tree);
    let canonical_tree = fs::canonicalize(tree)?;
    let canonical_input = fs::canonicalize(input)?;
    for line in fls.lines().filter_map(|l| l.strip_prefix("INPUT ")) {
        cancel.check()?;
        let (name, path) = if let Some(n) = line.strip_prefix("/toolchain/") {
            (format!("toolchain/{n}"), tree.join(n))
        } else if let Ok(n) = Path::new(line)
            .strip_prefix(tree)
            .or_else(|_| Path::new(line).strip_prefix(&canonical_tree))
        {
            (format!("toolchain/{}", n.display()), tree.join(n))
        } else if let Some(n) = line
            .strip_prefix("/project/")
            .or_else(|| line.strip_prefix("./"))
        {
            (format!("project/{n}"), input.join(n))
        } else if let Ok(n) = Path::new(line)
            .strip_prefix(input)
            .or_else(|_| Path::new(line).strip_prefix(&canonical_input))
        {
            (format!("project/{}", n.display()), input.join(n))
        } else if crate::validate_name(line).is_ok() {
            (format!("project/{line}"), input.join(line))
        } else if line == "/dev/null" {
            continue;
        } else {
            anyhow::bail!("Preamble reads a dependency outside the stable project and toolchain");
        };
        let name = Path::new(&name)
            .components()
            .collect::<std::path::PathBuf>()
            .to_string_lossy()
            .into_owned();
        crate::validate_name(&name)?;
        if name == format!("project/{main}") {
            continue;
        }
        if name.contains("/acmart.") || name.contains("/hyperxmp.") {
            anyhow::bail!("This package does not support preamble caching");
        }
        let bytes = fs::read(&path).with_context(|| format!("Read preamble dependency {name}"))?;
        dependencies.insert(name, content_hash(&bytes));
    }
    Ok(State {
        signature,
        dependencies,
    })
}

fn tree_state(tree: &Path) -> BTreeMap<String, String> {
    ["packages.json", "texmf-dist/ls-R", "texmf-var/ls-R"]
        .into_iter()
        .filter_map(|name| {
            fs::read(tree.join(name))
                .ok()
                .map(|bytes| (format!("toolchain/{name}"), content_hash(&bytes)))
        })
        .collect()
}

pub(crate) fn dump_line(source: &str) -> Option<usize> {
    source
        .lines()
        .position(|line| line.trim() == "\\begin{document}")
        .map(|line| line + 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recorder_paths_cannot_read_outside_the_snapshot() {
        let temp = tempfile::tempdir().unwrap();
        let input = temp.path().join("project");
        let tree = temp.path().join("toolchain");
        let out = temp.path().join("output");
        for path in [&input, &tree, &out] {
            fs::create_dir(path).unwrap();
        }
        fs::write(temp.path().join("outside"), "private sentinel").unwrap();
        fs::write(out.join("main.fls"), "INPUT ./../outside\n").unwrap();
        assert!(
            record(
                &input,
                &tree,
                &out,
                "main.tex",
                "signature".into(),
                &Cancellation::default()
            )
            .is_err(),
            "recorder path escaped the source snapshot"
        );
    }
}
