//! API latency probe. Arguments: app-data, fixture-root, output-dir, trials.
use anyhow::{ensure, Context, Result};
use memnoter_latex::*;
use std::{
    cell::Cell,
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
fn snapshot(c: &Compiler, id: &str, dir: &Path, text: &str) -> Result<Project> {
    let mut files = BTreeMap::new();
    fn walk(
        c: &Compiler,
        root: &Path,
        dir: &Path,
        files: &mut BTreeMap<String, String>,
    ) -> Result<()> {
        for e in fs::read_dir(dir)? {
            let e = e?;
            if e.file_type()?.is_dir() {
                walk(c, root, &e.path(), files)?;
            } else if e.file_type()?.is_file() {
                let name = e.path().strip_prefix(root)?.to_string_lossy().into_owned();
                if name == "main.tex" {
                    continue;
                }
                let data = fs::read(e.path())?;
                let hash = content_hash(&data);
                c.put_blob(&hash, &data)?;
                files.insert(name, hash);
            }
        }
        Ok(())
    }
    walk(c, dir, dir, &mut files)?;
    let hash = content_hash(text.as_bytes());
    c.put_blob(&hash, text.as_bytes())?;
    files.insert("main.tex".into(), hash);
    Ok(Project {
        id: id.into(),
        main_file: "main.tex".into(),
        files,
    })
}
fn run(c: &Compiler, p: &Project, path: &Path, marker: &str) -> Result<(u64, u64)> {
    let preview = Cell::new(None);
    let wall = Instant::now();
    let r = c.compile(p, &|_| preview.set(Some(wall.elapsed().as_millis() as u64)))?;
    let settled = wall.elapsed().as_millis() as u64;
    ensure!(
        !r.diagnostics.iter().any(|d| d.severity == Severity::Error),
        "{:?}",
        r.diagnostics
    );
    ensure!(r.synctex.is_some(), "Missing SyncTeX");
    fs::write(path, r.pdf.context("No PDF")?)?;
    let text = std::process::Command::new("pdftotext")
        .arg(path)
        .arg("-")
        .output()?;
    ensure!(
        text.status.success() && String::from_utf8_lossy(&text.stdout).contains(marker),
        "Edit marker missing in {}",
        path.display()
    );
    println!("compile wall {settled}ms");
    Ok((preview.get().unwrap_or(settled), settled))
}
fn main() -> Result<()> {
    let args = std::env::args().collect::<Vec<_>>();
    let root = PathBuf::from(&args[1]);
    let fixtures = PathBuf::from(&args[2]);
    let out = PathBuf::from(&args[3]);
    let trials = args
        .get(4)
        .map(|s| s.parse::<usize>())
        .transpose()?
        .unwrap_or(5);
    fs::create_dir_all(&out)?;
    let c = Compiler::new(root.clone());
    ensure!(c.status().sandboxed, "{:?}", c.status());
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos();
    let mut rows = Vec::new();
    for name in ["one", "sample15", "dense3000", "images30", "beamer20"] {
        let dir = fixtures.join(name).join("src");
        let source = fs::read_to_string(dir.join("main.tex"))?;
        for trial in 0..trials {
            let marker = format!(
                "P{}",
                &content_hash(format!("{nonce}-{trial}").as_bytes())[..7]
            );
            let id = format!("{name}-{marker}");
            let insert = if name == "beamer20" {
                "Inference"
            } else {
                "\\end{document}"
            };
            let first = if source.contains("EditmarkH") {
                source.replace("EditmarkH", &marker)
            } else {
                source.replacen(insert, &format!("{marker} {insert}"), 1)
            };
            let p = snapshot(&c, &id, &dir, &first)?;
            let first = run(
                &c,
                &p,
                &out.join(format!("{name}-{trial}-first.pdf")),
                &marker,
            )?;
            let resources = root
                .join("projects")
                .join(content_hash(id.as_bytes()))
                .join(format!("pdftex-{}", content_hash(b"main.tex")))
                .join("engine-cache");
            let deadline = Instant::now() + Duration::from_secs(10);
            while !resources.join("preamble.json").exists()
                && !resources.join("preamble.failed").exists()
                && Instant::now() < deadline
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            let cached = resources.join("preamble.json").exists();
            let marker = marker.replacen('P', "E", 1);
            let changed = if source.contains("EditmarkH") {
                source.replace("EditmarkH", &marker)
            } else {
                source.replacen(insert, &format!("{marker} {insert}"), 1)
            };
            let p = snapshot(&c, &id, &dir, &changed)?;
            let edited = run(
                &c,
                &p,
                &out.join(format!("{name}-{trial}-edit.pdf")),
                &marker,
            )?;
            let row = serde_json::json!({"name":name,"trial":trial,"first":first,"edited":edited,"cacheReady":cached});
            println!("{row}");
            rows.push(row);
            fs::write(out.join("results.json"), serde_json::to_vec_pretty(&rows)?)?;
        }
    }
    Ok(())
}
