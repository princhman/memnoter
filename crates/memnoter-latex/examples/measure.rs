//! Explicit API benchmark using an already installed temporary data directory.
use memnoter_latex::*;
use std::{
    cell::Cell,
    collections::BTreeMap,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
#[path = "../tests/fixtures/documents.rs"]
#[allow(dead_code)]
mod documents;

fn project(c: &Compiler, id: &str, text: &str, sample: bool) -> anyhow::Result<Project> {
    let mut files = BTreeMap::new();
    for (name, bytes) in [
        ("main.tex", text.as_bytes()),
        ("chapter.tex", documents::CHAPTER.as_bytes()),
    ] {
        if name != "main.tex" && !sample {
            continue;
        }
        let hash = content_hash(bytes);
        c.put_blob(&hash, bytes)?;
        files.insert(name.into(), hash);
    }
    Ok(Project {
        id: id.into(),
        main_file: "main.tex".into(),
        files,
    })
}
fn compile(c: &Compiler, p: &Project, pdf: &std::path::Path) -> anyhow::Result<(u64, u64)> {
    let preview = Cell::new(0);
    let result = c.compile(p, &|r| preview.set(r.ms))?;
    anyhow::ensure!(
        !result
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error),
        "{:?}",
        result.diagnostics
    );
    let bytes = result.pdf.ok_or_else(|| anyhow::anyhow!("No PDF"))?;
    std::fs::write(pdf, bytes)?;
    Ok((preview.get(), result.ms))
}
fn median(mut values: Vec<u64>) -> u64 {
    values.sort_unstable();
    values[values.len() / 2]
}
fn main() -> anyhow::Result<()> {
    let root = PathBuf::from(
        std::env::args()
            .nth(1)
            .expect("installed temporary data directory"),
    );
    let c = Arc::new(Compiler::new(root.clone()));
    anyhow::ensure!(c.status().sandboxed, "{:?}", c.status());
    let run = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_millis();
    let output = root.join(format!("measure-{run}"));
    std::fs::create_dir(&output)?;
    for (name, text, sample) in [
        ("1-page", documents::ARTICLE, false),
        ("15-page", documents::SAMPLE, true),
    ] {
        let mut first = Vec::new();
        let mut edited = Vec::new();
        for n in 0..3 {
            let id = format!("measure-{run}-{name}-{n}");
            let p = project(&c, &id, text, sample)?;
            let a = compile(&c, &p, &output.join(format!("{name}-first.pdf")))?;
            let changed =
                text.replace("\\end{document}", "\nA small source edit.\n\\end{document}");
            let p = project(&c, &id, &changed, sample)?;
            let b = compile(&c, &p, &output.join(format!("{name}-edit.pdf")))?;
            println!(
                "{name} trial {} first {}/{}ms edit {}/{}ms",
                n + 1,
                a.0,
                a.1,
                b.0,
                b.1
            );
            first.push(a);
            edited.push(b);
        }
        println!(
            "MEDIAN {name} first preview/final {}/{}ms edit {}/{}ms",
            median(first.iter().map(|p| p.0).collect()),
            median(first.iter().map(|p| p.1).collect()),
            median(edited.iter().map(|p| p.0).collect()),
            median(edited.iter().map(|p| p.1).collect())
        );
    }
    let mut cancellations = Vec::new();
    for n in 0..3 {
        let id = format!("measure-{run}-cancel-{n}");
        // Prewarm this project's engine cache before the infinite edit.
        let p = project(&c, &id, documents::ARTICLE, false)?;
        compile(&c, &p, &output.join("cancel-warmup.pdf"))?;
        let p = project(
            &c,
            &id,
            "\\documentclass{article}\\begin{document}\\loop\\iftrue\\repeat\\end{document}",
            false,
        )?;
        let cc = c.clone();
        let worker = std::thread::spawn(move || cc.compile(&p, &|_| {}));
        std::thread::sleep(Duration::from_millis(250));
        let start = Instant::now();
        c.cancel();
        let error = worker.join().unwrap().unwrap_err();
        anyhow::ensure!(error.to_string().contains("cancelled"), "{error}");
        cancellations.push(start.elapsed().as_micros() as u64);
    }
    println!(
        "MEDIAN cancel {}us; trials {:?}us",
        median(cancellations.clone()),
        cancellations
    );
    println!("PDFs {}", output.display());
    Ok(())
}
