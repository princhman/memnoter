use memnoter_latex::*;
use std::{collections::BTreeMap, path::PathBuf, sync::Mutex, time::Instant};
fn main() -> anyhow::Result<()> {
    let root = PathBuf::from(std::env::args().nth(1).expect("app data path"));
    let compiler = Compiler::new(root.clone());
    let start = Instant::now();
    let counts = Mutex::new(BTreeMap::new());
    compiler.install(&|p| {
        counts.lock().unwrap().insert(p.phase, p.bytes);
    })?;
    println!(
        "first use {:.3}s bytes {:?} status {:?}",
        start.elapsed().as_secs_f64(),
        counts.lock().unwrap(),
        compiler.status()
    );
    let default_text=b"\\documentclass{article}\\begin{document}Downloaded resources work offline.\\end{document}";
    let supplied = std::env::args().nth(2).map(std::fs::read).transpose()?;
    let text = supplied.as_deref().unwrap_or(default_text);
    let hash = content_hash(text);
    compiler.put_blob(&hash, text)?;
    let p = Project {
        id: "first-use".into(),
        main_file: "main.tex".into(),
        files: BTreeMap::from([("main.tex".into(), hash)]),
    };
    for _ in 0..2 {
        let r = compiler.compile(&p, &|r| {
            println!(
                "first pass {}ms PDF {} diagnostics {:?}",
                r.ms,
                r.pdf.as_ref().map_or(0, Vec::len),
                r.diagnostics
            )
        })?;
        println!(
            "final {}ms PDF {} diagnostics {:?}",
            r.ms,
            r.pdf.as_ref().map_or(0, Vec::len),
            r.diagnostics
        );
        assert!(r.pdf.is_some());
        assert!(!r.diagnostics.iter().any(|d| d.severity == Severity::Error));
    }
    Ok(())
}
