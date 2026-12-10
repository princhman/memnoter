use memnoter_latex::*;
use std::{
    collections::BTreeMap,
    fs,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
fn resources() -> Option<(tempfile::TempDir, Arc<Compiler>)> {
    let engine = std::env::var_os("MEMNOTER_LATEX_ENGINE")?;
    let bundle = std::env::var_os("MEMNOTER_LATEX_BUNDLE")?;
    let temp = tempfile::tempdir().unwrap();
    let store = BundleStore::new(temp.path().join("bundle"), BUNDLE_URL.into());
    fs::create_dir_all(store.path().parent().unwrap()).unwrap();
    fs::copy(bundle, store.path()).unwrap();
    let compiler = Arc::new(Compiler::with_resources(
        temp.path().to_path_buf(),
        PathBuf::from(engine),
        store,
    ));
    Some((temp, compiler))
}
fn project(compiler: &Compiler, text: &str) -> Project {
    let hash = content_hash(text.as_bytes());
    compiler.put_blob(&hash, text.as_bytes()).unwrap();
    Project {
        id: "integration".into(),
        main_file: "main.tex".into(),
        files: BTreeMap::from([("main.tex".into(), hash)]),
    }
}
#[test]
fn rejects_paths_and_collisions() {
    for name in [
        "../secret",
        "/etc/passwd",
        "C:/secret",
        "a\\b",
        "a/../b",
        "a//b",
        "CON.tex",
        "a\0b",
        "x. ",
        "./main.tex",
    ] {
        assert!(validate_name(name).is_err(), "{name}");
    }
    let temp = tempfile::tempdir().unwrap();
    let compiler = Compiler::new(temp.path().into());
    let mut p = project(&compiler, "x");
    p.files.insert("MAIN.tex".into(), content_hash(b"x"));
    assert!(compiler.compile(&p, &|_| {}).is_err());
    assert!(compiler.put_blob(&"a".repeat(64), b"wrong").is_err());
}
#[test]
fn diagnostics_are_relative_sorted_and_deduplicated() {
    let log="warning: /project/chapter.tex:5: Overfull \\hbox\nerror: /project/chapter.tex:3: Undefined control sequence\nerror: /project/chapter.tex:3: Undefined control sequence\nwarning: main.tex:8: Rerun for references";
    let d = parse_diagnostics(log, "main.tex", &["main.tex".into(), "chapter.tex".into()]);
    assert_eq!(d.len(), 3);
    assert_eq!(d[0].severity, Severity::Error);
    assert_eq!(d[0].file, "chapter.tex");
    assert_eq!(d[0].line, 3);
    assert_eq!(d[2].severity, Severity::Info);
}
#[test]
fn synctex_keeps_distinct_input_paths_and_coordinates() {
    let text="SyncTeX Version:1\nInput:1:/project/a/part.tex\nInput:2:/project/b/part.tex\nInput:3:/etc/passwd\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\n{2\n(1,7:6578176,13156352:3289088,657817,0\n(2,9:6578176,19734528:3289088,657817,0\n(3,1:0,0:1,1,0\n}2";
    let map = SyncTex::parse(text, &["a/part.tex".into(), "b/part.tex".into()]).unwrap();
    let a = map.forward("a/part.tex", 7).unwrap();
    assert_eq!(a.page, 2);
    assert!((a.rect[0] - 100.0).abs() < 0.001);
    assert!((a.rect[1] - 190.0).abs() < 0.001);
    assert_eq!(
        map.inverse(2, 110.0, 195.0).unwrap(),
        SourceLocation {
            file: "a/part.tex".into(),
            line: 7
        }
    );
    assert_eq!(map.inverse(2, 110.0, 295.0).unwrap().file, "b/part.tex");
    assert!(map.forward("/etc/passwd", 1).is_none());
}
#[test]
fn real_engine_offline_security_cancel_and_synctex() {
    let Some((_temp, c)) = resources() else {
        eprintln!("SKIP real Tectonic: set MEMNOTER_LATEX_ENGINE and MEMNOTER_LATEX_BUNDLE");
        return;
    };
    assert!(
        c.status().sandboxed,
        "Sandbox unavailable: {:?}",
        c.status()
    );
    let text = "\\documentclass{article}\n\\begin{document}\nHello offline.\n\\end{document}";
    let p = project(&c, text);
    let result = c
        .compile(&p, &|r| {
            assert!(r.pdf.as_ref().is_some_and(|b| b.starts_with(b"%PDF")))
        })
        .unwrap();
    assert!(
        !result
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error),
        "{:?}",
        result.diagnostics
    );
    assert!(result.pdf.unwrap().starts_with(b"%PDF"));
    eprintln!("cold API compile {}ms", result.ms);
    let result = c.compile(&p, &|_| {}).unwrap();
    assert!(result.pdf.is_some());
    eprintln!("offline second API compile {}ms", result.ms);
    for body in [
        "\\input{/etc/passwd}",
        "\\input{../outside-secret.tex}",
        "\\undefinedcommand",
        "\\usepackage{nonexistent-memnoter-package}",
    ] {
        let p = project(
            &c,
            &format!("\\documentclass{{article}}\n\\begin{{document}}\n{body}\n\\end{{document}}"),
        );
        let r = c.compile(&p, &|_| {}).unwrap();
        assert!(
            r.diagnostics.iter().any(|d| d.severity == Severity::Error),
            "{body}: {:?}",
            r.diagnostics
        );
    }
    let marker = tempfile::tempdir().unwrap();
    let marker_path = marker.path().join("ESCAPED");
    let p=project(&c,&format!("\\documentclass{{article}}\\begin{{document}}\\immediate\\write18{{touch {}}}Safe\\end{{document}}",marker_path.display()));
    c.compile(&p, &|_| {}).unwrap();
    assert!(!marker_path.exists());
    let mut p=project(&c,"\\documentclass{article}\\usepackage{biblatex}\\addbibresource{refs.bib}\\begin{document}\\cite{x}\\printbibliography\\end{document}");
    for (name, bytes) in [
        (
            "tectonic-biber",
            format!("#!/bin/sh\ntouch {}\n", marker_path.display()),
        ),
        (
            "refs.bib",
            "@book{x,title={Test},author={Test},year={2020}}".into(),
        ),
    ] {
        let hash = content_hash(bytes.as_bytes());
        c.put_blob(&hash, bytes.as_bytes()).unwrap();
        p.files.insert(name.into(), hash);
    }
    let _ = c.compile(&p, &|_| {});
    assert!(!marker_path.exists(), "project biber executed");
    let mut text = "\\documentclass{article}\n\\begin{document}\n".to_string();
    for n in 1..=15 {
        text.push_str(&format!("Page {n}. A line to map.\\newpage\n"));
    }
    text.push_str("\\end{document}");
    let p = project(&c, &text);
    let r = c.compile(&p, &|_| {}).unwrap();
    assert!(r.synctex.is_some());
    let start = Instant::now();
    for _ in 0..100 {
        let point = c.forward(&p.id, "main.tex", 9).unwrap();
        let source = c
            .inverse(&p.id, point.page, point.rect[0] + 1.0, point.rect[1] + 1.0)
            .unwrap();
        assert_eq!(source.file, "main.tex");
        assert_eq!(source.line, 9);
    }
    assert!(start.elapsed() < Duration::from_millis(20));
    let p = project(
        &c,
        "\\documentclass{article}\\begin{document}\\loop\\iftrue\\repeat\\end{document}",
    );
    let cc = c.clone();
    let handle = std::thread::spawn(move || cc.compile(&p, &|_| {}));
    std::thread::sleep(Duration::from_millis(250));
    let start = Instant::now();
    c.cancel();
    assert!(handle.join().unwrap().is_err());
    assert!(start.elapsed() < Duration::from_secs(3));
    assert!(c
        .compile(
            &project(
                &c,
                "\\documentclass{article}\\begin{document}After cancel\\end{document}"
            ),
            &|_| {}
        )
        .unwrap()
        .pdf
        .is_some());
}

#[test]
fn hydration_ranges_resume_integrity_and_offline_install() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering},
            Mutex,
        },
    };
    let Some(bundle) = std::env::var_os("MEMNOTER_LATEX_BUNDLE") else {
        eprintln!("SKIP hydration fixture: set MEMNOTER_LATEX_BUNDLE");
        return;
    };
    let mut zip = zip::ZipArchive::new(fs::File::open(bundle).unwrap()).unwrap();
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../manifest.json")).unwrap();
    let mut data = Vec::new();
    let mut index = String::new();
    for (name, _) in manifest.as_object().unwrap() {
        let mut bytes = Vec::new();
        zip.by_name(name).unwrap().read_to_end(&mut bytes).unwrap();
        index.push_str(&format!("{name} {} {}\n", data.len(), bytes.len()));
        data.extend(bytes);
    }
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gzip.write_all(index.as_bytes()).unwrap();
    let index = gzip.finish().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let done = stop.clone();
    let requests = Arc::new(AtomicUsize::new(0));
    let count = requests.clone();
    let corrupt = Arc::new(AtomicBool::new(true));
    let corrupt_server = corrupt.clone();
    let server = std::thread::spawn(move || {
        while !done.load(Ordering::Acquire) {
            let Ok((mut stream, _)) = listener.accept() else {
                std::thread::sleep(Duration::from_millis(2));
                continue;
            };
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut header = Vec::new();
            while !header.ends_with(b"\r\n\r\n") {
                let mut byte = [0];
                if stream.read(&mut byte).unwrap_or(0) == 0 {
                    break;
                }
                header.push(byte[0]);
            }
            let header = String::from_utf8_lossy(&header);
            count.fetch_add(1, Ordering::Relaxed);
            if header.starts_with("GET /bundle.index.gz ") {
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    index.len()
                );
                let _ = stream.write_all(&index);
            } else {
                let range = header
                    .lines()
                    .find_map(|l| {
                        l.to_ascii_lowercase()
                            .strip_prefix("range: bytes=")
                            .map(str::to_owned)
                    })
                    .unwrap();
                let (start, end) = range.split_once('-').unwrap();
                let start: usize = start.parse().unwrap();
                let end: usize = end.parse().unwrap();
                let mut bytes = data[start..=end].to_vec();
                if corrupt_server.load(Ordering::Acquire) {
                    bytes[0] ^= 1;
                }
                let _=write!(stream,"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",data.len(),bytes.len());
                let _ = stream.write_all(&bytes);
            }
        }
    });
    let temp = tempfile::tempdir().unwrap();
    let store = BundleStore::new(
        temp.path().join("store"),
        format!("http://{address}/bundle"),
    );
    let cancellation = Cancellation::default();
    assert!(
        store.install(&cancellation, &|_| {}).is_err(),
        "tampered ranges must fail integrity"
    );
    assert!(!store.path().exists());
    corrupt.store(false, Ordering::Release);
    let cancel = Cancellation::default();
    let progress = Mutex::new(0);
    assert!(store
        .install(&cancel, &|p| {
            *progress.lock().unwrap() = p.bytes;
            cancel.cancel();
        })
        .is_err());
    assert!(!store.path().exists());
    let last = Mutex::new(0);
    store
        .install(&Cancellation::default(), &|p| {
            let mut last = last.lock().unwrap();
            assert!(p.bytes >= *last);
            assert!(p.bytes <= p.total);
            *last = p.bytes;
        })
        .unwrap();
    assert!(store.path().exists());
    let mut result = zip::ZipArchive::new(fs::File::open(store.path()).unwrap()).unwrap();
    assert_eq!(result.len(), manifest.as_object().unwrap().len() + 1);
    let mut bytes = Vec::new();
    result
        .by_name("article.cls")
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    assert_eq!(
        content_hash(&bytes),
        manifest["article.cls"]["sha256"].as_str().unwrap()
    );
    assert!(requests.load(Ordering::Relaxed) > 1);
    let before = requests.load(Ordering::Relaxed);
    stop.store(true, Ordering::Release);
    server.join().unwrap();
    store.install(&Cancellation::default(), &|_| {}).unwrap();
    assert_eq!(requests.load(Ordering::Relaxed), before);
}
