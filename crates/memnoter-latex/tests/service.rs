use memnoter_latex::*;
use std::{
    collections::BTreeMap,
    fs,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
#[path = "fixtures/documents.rs"]
#[allow(dead_code)]
mod documents;
fn resources() -> Option<(tempfile::TempDir, Arc<Compiler>)> {
    resources_at(BUNDLE_URL)
}
fn resources_at(url: &str) -> Option<(tempfile::TempDir, Arc<Compiler>)> {
    let tree = PathBuf::from(std::env::var_os("MEMNOTER_LATEX_TREE")?);
    let temp = tempfile::tempdir().unwrap();
    let store = BundleStore::new(temp.path().join("bundle"), url.into());
    fn copy_tree(from: &std::path::Path, to: &std::path::Path) {
        fs::create_dir_all(to).unwrap();
        for entry in fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            let dest = to.join(entry.file_name());
            if entry.file_type().unwrap().is_dir() {
                copy_tree(&entry.path(), &dest)
            } else if entry.file_type().unwrap().is_file() {
                fs::copy(entry.path(), dest).unwrap();
            }
        }
    }
    copy_tree(&tree, &store.path());
    if let Some(binary) = std::env::var_os("MEMNOTER_PHITEX_TEST_BINARY") {
        let directory = temp.path().join("phitex-1.0.5");
        fs::create_dir_all(&directory).unwrap();
        fs::copy(binary, directory.join("phitex")).unwrap();
    }
    let arch = if cfg!(target_os = "macos") {
        "universal-darwin"
    } else if cfg!(windows) {
        "windows"
    } else {
        "x86_64-linux"
    };
    let engine = store.path().join("bin").join(arch).join(if cfg!(windows) {
        "pdftex.exe"
    } else {
        "pdftex"
    });
    let compiler = Arc::new(Compiler::with_resources(temp.path().into(), engine, store));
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
    assert!(compiler
        .compile(&p, &|_| {})
        .unwrap_err()
        .to_string()
        .contains("Case-colliding"));
    for (a, b) in [("A/first.tex", "a/second.tex"), ("É.tex", "e\u{301}.tex")] {
        let mut p = project(&compiler, "x");
        p.files.insert(a.into(), content_hash(b"x"));
        p.files.insert(b.into(), content_hash(b"x"));
        assert!(compiler
            .compile(&p, &|_| {})
            .unwrap_err()
            .to_string()
            .contains("Case-colliding"));
    }
    assert!(compiler.put_blob(&"a".repeat(64), b"wrong").is_err());
}
#[test]
fn diagnostics_are_relative_sorted_and_deduplicated() {
    let log="warning: /project/chapter.tex:5: Overfull \\hbox\nerror: /project/chapter.tex:3: Undefined control sequence\nerror: /project/chapter.tex:3: Undefined control sequence\nwarning: main.tex:8: Rerun for references\nwarning: errors were issued by the TeX engine, but were ignored; use --print for details";
    let d = parse_diagnostics(log, "main.tex", &["main.tex".into(), "chapter.tex".into()]);
    assert_eq!(d.len(), 3);
    assert_eq!(d[0].severity, Severity::Error);
    assert_eq!(d[0].file, "chapter.tex");
    assert_eq!(d[0].line, 3);
    assert_eq!(d[2].severity, Severity::Info);
}
#[test]
fn diagnostics_resolve_exact_paths_before_the_longest_suffix() {
    let files = vec!["a.tex".into(), "parts/a.tex".into()];
    for path in [
        "parts/a.tex",
        "./parts/a.tex",
        "/project/parts/a.tex",
        "/tmp/job/parts/a.tex",
    ] {
        let diagnostics = parse_diagnostics(
            &format!("{path}:7: Undefined control sequence"),
            "a.tex",
            &files,
        );
        assert_eq!(diagnostics[0].file, "parts/a.tex", "{path}");
        let diagnostics = parse_diagnostics(
            &format!("({path}\n! Undefined control sequence.\nl.7 \\broken\n)"),
            "a.tex",
            &files,
        );
        assert_eq!(diagnostics[0].file, "parts/a.tex", "input stack: {path}");
    }
    assert_eq!(
        parse_diagnostics("a.tex:2: Undefined control sequence", "parts/a.tex", &files)[0].file,
        "a.tex"
    );
}
#[test]
fn latin1_main_compiles_without_rewriting_source_or_caching_a_preamble() {
    let Some((temp, c)) = resources_at("http://127.0.0.1:1/offline") else {
        eprintln!("SKIP Latin-1 compile: set MEMNOTER_LATEX_TREE");
        return;
    };
    let bytes = b"% !TeX program = pdflatex\r\n\\documentclass{article}\r\n\\usepackage[latin1]{inputenc}\r\n\\title{Caf\xe9}\r\n\\begin{document}\r\nCaf\xe9\r\n\\end{document}\r\n";
    let hash = content_hash(bytes);
    c.put_blob(&hash, bytes).unwrap();
    let p = Project {
        id: "latin1".into(),
        main_file: "main.tex".into(),
        files: BTreeMap::from([("main.tex".into(), hash.clone())]),
    };
    for _ in 0..2 {
        let result = c.compile(&p, &|_| {}).unwrap();
        assert!(result.pdf.as_ref().is_some_and(|pdf| pdf.starts_with(b"%PDF")));
        assert!(
            !result.diagnostics.iter().any(|d| d.severity == Severity::Error),
            "{:?}", result.diagnostics
        );
    }
    assert_eq!(fs::read(temp.path().join("blobs").join(hash)).unwrap(), bytes);
    let cache = temp.path().join("projects")
        .join(content_hash(p.id.as_bytes()))
        .join(format!("pdftex-{}", content_hash(p.main_file.as_bytes())))
        .join("engine-cache");
    assert!(!cache.join("preamble.json").exists());
    c.shutdown();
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
    let Some((temp, c)) = resources() else {
        eprintln!("SKIP real TeX Live: set MEMNOTER_LATEX_TREE");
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
    fs::write(
        temp.path().join("outside-secret.tex"),
        "MEMNOTER OUTSIDE PROJECT SECRET",
    )
    .unwrap();
    for body in [
        "\\input{/etc/passwd}",
        "\\input{../../../outside-secret.tex}",
        "\\undefinedcommand",
    ] {
        let p = project(
            &c,
            &format!("\\documentclass{{article}}\n\\begin{{document}}\n{body}\nVisible fallback text.\n\\end{{document}}"),
        );
        let r = c.compile(&p, &|_| {}).unwrap();
        assert!(
            r.diagnostics.iter().any(|d| d.severity == Severity::Error),
            "{body}: {:?}",
            r.diagnostics
        );
    }
    for (preamble, body, expected) in [
        (
            "",
            "\\undefinedcommand",
            "Undefined command \\undefinedcommand",
        ),
        (
            "\\usepackage{nonexistent-memnoter-package}",
            "x",
            "isn't available",
        ),
        (
            "\\usepackage{graphicx}",
            "\\includegraphics{absent-photo.png}",
            "absent-photo",
        ),
        ("", "\\begin{itemize}x\\end{enumerate}", "ended by"),
    ] {
        let p=project(&c,&format!("\\documentclass{{article}}\n{preamble}\n\\begin{{document}}\n{body}\nVisible fallback text.\n\\end{{document}}"));
        let result = c.compile(&p, &|_| {}).unwrap();
        assert!(
            result
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error && d.message.contains(expected)),
            "{expected}: {:?}",
            result.diagnostics
        );
        if expected == "Undefined command \\undefinedcommand" {
            assert!(
                result.pdf.is_some(),
                "Recoverable errors must preserve a PDF"
            );
            assert_eq!(result.diagnostics.len(), 1, "{:?}", result.diagnostics);
        }
    }
    let p=project(&c,"\\documentclass{article}\n\\begin{document}\n\\hbox to 1pt{A deliberately overfull box}\n\\end{document}");
    assert!(c
        .compile(&p, &|_| {})
        .unwrap()
        .diagnostics
        .iter()
        .any(|d| d.severity == Severity::Info));

    let mut p = project(
        &c,
        "\\documentclass{article}\n\\begin{document}\nTrusted format.\n\\end{document}",
    );
    let bytes = b"Untrusted foreign format";
    let hash = content_hash(bytes);
    c.put_blob(&hash, bytes).unwrap();
    p.files.insert("pdflatex.fmt".into(), hash);
    let result = c.compile(&p, &|_| {}).unwrap();
    assert!(result.pdf.is_some());
    assert!(
        !result
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error),
        "project format was loaded: {:?}",
        result.diagnostics
    );
    let marker = tempfile::tempdir().unwrap();
    let marker_path = marker.path().join("ESCAPED");
    let p=project(&c,&format!("\\documentclass{{article}}\\begin{{document}}\\immediate\\write18{{touch {}}}Safe\\end{{document}}",marker_path.display()));
    c.compile(&p, &|_| {}).unwrap();
    assert!(!marker_path.exists());
    let mut p=project(&c,"\\documentclass{article}\\usepackage{biblatex}\\addbibresource{refs.bib}\\begin{document}\\cite{x}\\printbibliography\\end{document}");
    for (name, bytes) in [
        (
            "biber",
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
    for n in 1..=30 {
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
    let mut p = project(
        &c,
        "\\documentclass{article}\n\\begin{document}\n\\input{chapters/part.tex}\n\\end{document}",
    );
    let chapter = b"Included chapter.\nSecond source line.\n";
    let digest = content_hash(chapter);
    c.put_blob(&digest, chapter).unwrap();
    p.files.insert("chapters/part.tex".into(), digest);
    let result = c
        .compile(&p, &|r| {
            if r.pdf.is_some() {
                assert!(c.forward(&p.id, "chapters/part.tex", 1).is_some());
            }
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
    let point = c.forward(&p.id, "chapters/part.tex", 1).unwrap();
    assert_eq!(
        c.inverse(&p.id, point.page, point.rect[0] + 1.0, point.rect[1] + 1.0)
            .unwrap()
            .file,
        "chapters/part.tex"
    );
    for replacement in [false, true] {
        let p = project(
            &c,
            "\\documentclass{article}\\begin{document}\\loop\\iftrue\\repeat\\end{document}",
        );
        let successor = project(
            &c,
            "\\documentclass{article}\\begin{document}After cancel\\end{document}",
        );
        let cc = c.clone();
        let handle = std::thread::spawn(move || cc.compile(&p, &|_| {}));
        #[cfg(target_os = "linux")]
        let pids = {
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                let pids = job_pids(temp.path());
                if !pids.is_empty() {
                    break pids;
                }
                assert!(Instant::now() < deadline, "Infinite compile never started");
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        #[cfg(not(target_os = "linux"))]
        std::thread::sleep(Duration::from_millis(250));
        let start = Instant::now();
        if replacement {
            assert!(c.compile(&successor, &|_| {}).unwrap().pdf.is_some());
        } else {
            c.cancel();
        }
        assert!(handle.join().unwrap().is_err());
        assert!(start.elapsed() < Duration::from_secs(3));
        #[cfg(target_os = "linux")]
        for pid in pids {
            assert!(
                !std::path::Path::new(&format!("/proc/{pid}")).exists(),
                "Cancelled process {pid} survived"
            );
        }
        if !replacement {
            assert!(c.compile(&successor, &|_| {}).unwrap().pdf.is_some());
        }
    }
}

#[test]
fn package_archives_resume_integrity_and_offline_install() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::{
            atomic::{AtomicBool, AtomicUsize, Ordering},
            Mutex,
        },
    };
    let Some(archives) = std::env::var_os("MEMNOTER_LATEX_ARCHIVES") else {
        eprintln!("SKIP archive integrity/resume: set MEMNOTER_LATEX_ARCHIVES");
        return;
    };
    let archives = PathBuf::from(archives);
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
            // BSD sockets inherit O_NONBLOCK from the listener.
            stream.set_nonblocking(false).unwrap();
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
            let file = header
                .split_whitespace()
                .nth(1)
                .unwrap()
                .rsplit('/')
                .next()
                .unwrap();
            let mut bytes = fs::read(archives.join(file)).unwrap();
            if corrupt_server.load(Ordering::Acquire) {
                bytes[0] ^= 1;
            }
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bytes.len()
            );
            let _ = stream.write_all(&bytes);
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
            if p.bytes > 0 {
                cancel.cancel();
            }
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
    assert!(store
        .path()
        .join("texmf-dist/tex/latex/base/article.cls")
        .is_file());
    assert!(requests.load(Ordering::Relaxed) > 1);
    let arch = if cfg!(target_os = "macos") {
        "universal-darwin"
    } else {
        "x86_64-linux"
    };
    let engine = store.path().join("bin").join(arch).join("pdftex");
    let store_root = store.path().parent().unwrap().to_path_buf();
    let compiler = Compiler::with_resources(temp.path().into(), engine.clone(), store);
    compiler.install(&|_| {}).unwrap();
    let p=project(&compiler,"\\documentclass{article}\n\\usepackage[T1]{fontenc}\n\\begin{document}\nGrüße.\n\\end{document}");
    let offline = Compiler::with_resources(
        temp.path().into(),
        engine,
        BundleStore::new(store_root, "http://127.0.0.1:1/offline".into()),
    );
    let result = offline.compile(&p, &|_| {}).unwrap();
    assert!(
        result
            .diagnostics
            .iter()
            .any(|d| d.message.contains("isn't available")),
        "{:?}",
        result.diagnostics
    );
    let progress = Mutex::new(0u64);
    let result = compiler
        .compile_request_with_progress("auto-font-package", &p, &|_| {}, &|p| {
            *progress.lock().unwrap() = p.bytes;
        })
        .unwrap();
    assert!(result.pdf.is_some(), "{:?}", result.diagnostics);
    assert!(
        !result
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error),
        "{:?}",
        result.diagnostics
    );
    assert!(
        *progress.lock().unwrap() > 60 * 1024 * 1024,
        "missing font download progress"
    );
    let before = requests.load(Ordering::Relaxed);
    stop.store(true, Ordering::Release);
    server.join().unwrap();
    let tree = temp.path().join("store/tree");
    let installed_packages = fs::read(tree.join("packages.json")).unwrap();
    fs::write(tree.join("setup-version"), "previous configuration").unwrap();
    assert!(!compiler.status().installed);
    for legacy in [
        temp.path().join("tectonic-0.16.0"),
        tree.parent().unwrap().join("support.zip"),
    ] {
        fs::write(legacy, "obsolete runtime").unwrap();
    }
    compiler.install(&|_| {}).unwrap();
    assert!(compiler.status().sandboxed);
    assert_eq!(
        fs::read(tree.join("packages.json")).unwrap(),
        installed_packages,
        "a configuration upgrade discarded downloaded packages"
    );
    assert!(!temp.path().join("tectonic-0.16.0").exists());
    assert!(!tree.parent().unwrap().join("support.zip").exists());
    fs::write(tree.join("snapshot.sha256"), "previous snapshot").unwrap();
    fs::write(tree.join("obsolete-package.sty"), "old generation").unwrap();
    compiler.install(&|_| {}).unwrap();
    assert!(
        !tree.join("obsolete-package.sty").exists(),
        "snapshot upgrade mixed package generations"
    );
    assert!(compiler.status().sandboxed);
    let binary = tree.join("bin").join(arch).join("pdftex");
    let good = fs::read(&binary).unwrap();
    fs::write(&binary, b"damaged program").unwrap();
    compiler.install(&|_| {}).unwrap();
    assert_eq!(
        fs::read(&binary).unwrap(),
        good,
        "verified archives did not repair the program"
    );
    fs::write(
        tree.join("texmf-var/web2c/pdftex/pdflatex.fmt"),
        b"damaged format",
    )
    .unwrap();
    compiler.install(&|_| {}).unwrap();
    assert!(compiler
        .compile(
            &project(
                &compiler,
                "\\documentclass{article}\\begin{document}Repaired resources.\\end{document}"
            ),
            &|_| {}
        )
        .unwrap()
        .pdf
        .is_some());
    assert_eq!(requests.load(Ordering::Relaxed), before);
}

#[test]
fn sample_fifteen_page_synctex_roundtrip() {
    use std::io::Read;
    let bytes = include_bytes!("../../../apps/shared-ui/tests/fixtures/latex/main.synctex.gz");
    let mut text = String::new();
    flate2::read::GzDecoder::new(&bytes[..])
        .read_to_string(&mut text)
        .unwrap();
    let source = text
        .lines()
        .find_map(|l| l.strip_prefix("Input:1:"))
        .unwrap();
    let root = std::path::Path::new(source).parent().unwrap();
    let map = SyncTex::parse_gzip_with_root(
        bytes,
        &["main.tex".into(), "chapter.tex".into()],
        Some(root),
    )
    .unwrap();
    let start = Instant::now();
    for _ in 0..100 {
        let point = map.forward("main.tex", 17).unwrap();
        assert_eq!(point.page, 1);
        let source = map
            .inverse(point.page, point.rect[0] + 1.0, point.rect[1] + 1.0)
            .unwrap();
        assert_eq!(source.file, "main.tex");
        assert_eq!(source.line, 17);
        let chapter = map.forward("chapter.tex", 5).unwrap();
        assert!(chapter.page >= 9);
        assert_eq!(
            map.inverse(chapter.page, chapter.rect[0] + 1.0, chapter.rect[1] + 1.0)
                .unwrap()
                .file,
            "chapter.tex"
        );
    }
    let elapsed = start.elapsed();
    eprintln!("15-page SyncTeX 100 forward/inverse pairs {elapsed:?}");
    assert!(elapsed < Duration::from_millis(20));
}

#[cfg(target_os = "linux")]
fn job_pids(root: &std::path::Path) -> Vec<u32> {
    let marker = root.join("jobs").to_string_lossy().into_owned();
    let mut pids = Vec::new();
    for entry in fs::read_dir("/proc").unwrap().filter_map(Result::ok) {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        if let Ok(cmd) = fs::read(entry.path().join("cmdline")) {
            let cmd = String::from_utf8_lossy(&cmd);
            if cmd.contains(&marker) && cmd.contains("--unshare-all") {
                pids.push(pid);
            }
        }
    }
    let mut i = 0;
    while i < pids.len() {
        let pid = pids[i];
        if let Ok(children) = fs::read_to_string(format!("/proc/{pid}/task/{pid}/children")) {
            for child in children
                .split_whitespace()
                .filter_map(|v| v.parse::<u32>().ok())
            {
                if !pids.contains(&child) {
                    pids.push(child);
                }
            }
        }
        i += 1;
    }
    pids
}

#[test]
fn cancelling_stalled_headers_and_body_returns_within_a_second() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::mpsc,
    };
    for send_headers in [false, true] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (ready_tx, ready_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                let mut byte = [0];
                if stream.read(&mut byte).unwrap_or(0) == 0 {
                    break;
                }
                request.push(byte[0]);
            }
            if send_headers {
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1000000\r\n\r\n")
                    .unwrap();
            }
            ready_tx.send(()).unwrap();
            let _ = release_rx.recv_timeout(Duration::from_secs(3));
        });
        let temp = tempfile::tempdir().unwrap();
        let store = BundleStore::new(
            temp.path().join("bundle"),
            format!("http://{address}/bundle"),
        );
        let cancel = Cancellation::default();
        let token = cancel.clone();
        let worker = std::thread::spawn(move || store.install(&token, &|_| {}));
        ready_rx.recv_timeout(Duration::from_secs(3)).unwrap();
        let start = Instant::now();
        cancel.cancel();
        while !worker.is_finished() && start.elapsed() < Duration::from_secs(1) {
            std::thread::sleep(Duration::from_millis(5));
        }
        let elapsed = start.elapsed();
        release_tx.send(()).unwrap();
        let error = worker.join().unwrap().unwrap_err();
        server.join().unwrap();
        assert!(
            elapsed < Duration::from_secs(1),
            "stalled download cancellation took {elapsed:?}"
        );
        assert!(error.to_string().contains("cancelled"), "{error:#}");
        eprintln!(
            "stalled {} cancellation: {:.3}ms",
            if send_headers { "body" } else { "headers" },
            elapsed.as_secs_f64() * 1000.0
        );
        assert!(!temp.path().join("bundle/tree").exists());
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_real_documents() {
    use std::io::Read;
    let Some((_temp, c)) = resources() else {
        eprintln!("SKIP macOS documents: set MEMNOTER_LATEX_TREE");
        return;
    };
    for (id, text, pages, extra) in [
        ("article", documents::ARTICLE.to_string(), 1, false),
        ("paper", documents::paper(), 30, true),
        ("beamer", documents::BEAMER.to_string(), 3, true),
        ("sample", documents::SAMPLE.to_string(), 15, false),
    ] {
        let mut p = project(&c, &text);
        p.id = id.into();
        let files: Vec<(&str, &[u8])> = if extra {
            vec![
                ("figure.png", documents::IMAGE),
                ("refs.bib", documents::REFERENCES),
            ]
        } else if id == "sample" {
            vec![("chapter.tex", documents::CHAPTER.as_bytes())]
        } else {
            vec![]
        };
        for (name, bytes) in files {
            let digest = content_hash(bytes);
            c.put_blob(&digest, bytes).unwrap();
            p.files.insert(name.into(), digest);
        }
        let result = c.compile(&p, &|_| {}).unwrap();
        assert!(
            result.pdf.as_ref().is_some_and(|b| b.starts_with(b"%PDF")),
            "{id}: {:?}",
            result.diagnostics
        );
        assert!(
            !result
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error || d.message.contains("undefined")),
            "{id}: {:?}",
            result.diagnostics
        );
        let mut sync = String::new();
        flate2::read::GzDecoder::new(&result.synctex.unwrap()[..])
            .read_to_string(&mut sync)
            .unwrap();
        let rendered = sync
            .lines()
            .filter_map(|l| l.strip_prefix('{')?.parse::<u32>().ok())
            .max()
            .unwrap();
        assert_eq!(rendered, pages, "{id}");
        assert!(
            c.forward(&p.id, "main.tex", 4).is_some(),
            "{id}: no live SyncTeX map"
        );
        eprintln!("macOS {id}: {pages} pages, {}ms", result.ms);
    }
}

#[cfg(target_os = "macos")]
fn wait_for_job(root: &std::path::Path) -> Vec<u32> {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let pids = job_pids(root);
        if !pids.is_empty() {
            return pids;
        }
        assert!(Instant::now() < deadline, "engine did not start");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(target_os = "macos")]
fn assert_gone(pids: &[u32]) {
    let deadline = Instant::now() + Duration::from_secs(2);
    while pids
        .iter()
        .any(|pid| unsafe { libc::kill(*pid as i32, 0) == 0 })
    {
        if Instant::now() >= deadline {
            for pid in pids {
                unsafe {
                    libc::kill(*pid as i32, libc::SIGKILL);
                }
            }
            panic!("engine survived: {pids:?}");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_killed_owner_worker() {
    let Some(root) = std::env::var_os("MEMNOTER_LATEX_OWNER_ROOT") else {
        return;
    };
    let root = PathBuf::from(root);
    let c = Compiler::new(root.clone());
    c.compile(&project(&c, documents::ARTICLE), &|_| {})
        .unwrap();
    fs::write(root.join("owner-ready"), []).unwrap();
    let p = project(
        &c,
        "\\documentclass{article}\\begin{document}\\loop\\iftrue\\repeat\\end{document}",
    );
    let _ = c.compile(&p, &|_| {});
}

#[cfg(target_os = "macos")]
#[test]
fn macos_engine_dies_when_app_is_killed() {
    use std::process::{Command, Stdio};
    let Some((temp, _c)) = resources() else {
        eprintln!("SKIP killed-owner lifecycle: set MEMNOTER_LATEX_TREE");
        return;
    };
    let owner = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "macos_killed_owner_worker", "--nocapture"])
        .env("MEMNOTER_LATEX_OWNER_ROOT", temp.path())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    struct Owner(std::process::Child);
    impl Drop for Owner {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let mut owner = Owner(owner);
    // Cold PhiTeX verification and format preparation are outside the engine
    // lifeline contract. Wait for warmup before measuring process cleanup.
    let deadline = Instant::now() + Duration::from_secs(15);
    while !temp.path().join("owner-ready").exists() {
        assert!(
            Instant::now() < deadline,
            "worker did not warm its engine cache"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    let pids = wait_for_job(temp.path());
    // Let the warmed engine reach the quiet infinite TeX loop. Killing during
    // startup can instead stop an orphan through a broken stdout pipe (SIGPIPE).
    std::thread::sleep(Duration::from_millis(250));
    owner.0.kill().unwrap();
    owner.0.wait().unwrap();
    let start = Instant::now();
    assert_gone(&pids);
    eprintln!(
        "macOS killed owner: engine gone after {:.3}ms",
        start.elapsed().as_secs_f64() * 1000.0
    );
}

#[cfg(target_os = "macos")]
fn job_pids(root: &std::path::Path) -> Vec<u32> {
    let marker = root.join("jobs").to_string_lossy().into_owned();
    let ps = std::process::Command::new("/bin/ps")
        .args(["-axo", "pid=,args="])
        .output()
        .unwrap();
    String::from_utf8_lossy(&ps.stdout)
        .lines()
        .filter_map(|line| {
            let mut columns = line.split_whitespace();
            let pid = columns.next()?.parse().ok()?;
            let command = columns.next()?;
            (command.ends_with("pdftex")
                && line.contains(&marker)
                && line.contains("-no-shell-escape"))
            .then_some(pid)
        })
        .collect()
}

#[test]
fn failed_compiles_keep_good_intermediates_and_pdf_map() {
    let Some((temp, c)) = resources() else {
        eprintln!("SKIP intermediate/map lifecycle: set MEMNOTER_LATEX_TREE");
        return;
    };
    let good =
        "\\documentclass{article}\n\\begin{document}\nGood text.\\label{good}\n\\end{document}";
    let p = project(&c, good);
    let r = c.compile(&p, &|_| {}).unwrap();
    assert!(r.pdf.is_some());
    assert!(c.forward(&p.id, "main.tex", 3).is_some());
    let aux = temp
        .path()
        .join("projects")
        .join(content_hash(p.id.as_bytes()))
        .join(format!("pdftex-{}", content_hash(p.main_file.as_bytes())))
        .join("main.aux");
    let kept = fs::read(&aux).unwrap();
    let broken = project(
        &c,
        &good.replace(
            "Good text.",
            "\\undefinedcommand Broken text.\\label{broken}",
        ),
    );
    let result = c.compile(&broken, &|_| {}).unwrap();
    assert!(result
        .diagnostics
        .iter()
        .any(|d| d.severity == Severity::Error));
    assert_eq!(
        fs::read(&aux).unwrap(),
        kept,
        "error pass replaced the last good auxiliary files"
    );
    let no_pdf = project(&c, "\\endinput");
    let result = c.compile(&no_pdf, &|_| {}).unwrap();
    assert!(result.pdf.is_none());
    assert!(
        c.forward(&p.id, "main.tex", 3).is_some(),
        "no new PDF must preserve its old map"
    );
}

#[cfg(target_os = "macos")]
#[test]
fn macos_request_scopes_shutdown_and_upload_eviction() {
    let Some((temp, c)) = resources() else {
        eprintln!("SKIP request/process lifecycle: set MEMNOTER_LATEX_TREE");
        return;
    };
    let p = project(&c, documents::ARTICLE);
    c.compile_request("window-a", &p, &|_| {}).unwrap();
    let infinite = "\\documentclass{article}\\begin{document}\\loop\\iftrue\\repeat\\end{document}";
    for shutdown in [false, true] {
        let p = project(&c, infinite);
        let digest = p.files["main.tex"].clone();
        let cc = c.clone();
        let id = if shutdown { "shutdown" } else { "window-b" };
        let worker = std::thread::spawn(move || cc.compile_request(id, &p, &|_| {}));
        let pids = wait_for_job(temp.path());
        if !shutdown {
            c.cancel_request("window-a");
            std::thread::sleep(Duration::from_millis(100));
            assert!(
                !worker.is_finished(),
                "another window's abort cancelled this compile"
            );
            // Exercise the real 500 MB budget at upload time, without allocating
            // 500 MB: sparse old cache entries model previous uploads.
            let blobs = temp.path().join("blobs");
            let old: Vec<_> = (0..5).map(|n| blobs.join(format!("{n:064x}"))).collect();
            for path in &old {
                fs::File::create(path)
                    .unwrap()
                    .set_len(100 * 1024 * 1024)
                    .unwrap();
            }
            let bytes = b"new upload while an engine owns its input";
            let hash = content_hash(bytes);
            c.put_blob(&hash, bytes).unwrap();
            assert!(
                old.iter().any(|path| !path.exists()),
                "upload did not enforce its cache cap"
            );
            let size: u64 = fs::read_dir(&blobs)
                .unwrap()
                .map(|entry| entry.unwrap().metadata().unwrap().len())
                .sum();
            assert!(size <= 500 * 1024 * 1024);
            assert!(
                blobs.join(digest).exists(),
                "upload evicted an active compile's blob"
            );
            assert_eq!(c.missing_blobs(&[hash]).unwrap(), Vec::<String>::new());
        }
        let start = Instant::now();
        if shutdown {
            c.shutdown();
        } else {
            c.cancel_request(id);
        }
        let error = worker.join().unwrap().unwrap_err();
        assert!(error.to_string().contains("cancelled"), "{error:#}");
        assert!(start.elapsed() < Duration::from_secs(1));
        assert_gone(&pids);
        eprintln!(
            "macOS {}: {:.3}ms, no engine remains",
            if shutdown { "shutdown" } else { "cancel" },
            start.elapsed().as_secs_f64() * 1000.0
        );
        if !shutdown {
            c.cancel_request("aborted-before-ipc");
            assert!(c
                .compile_request(
                    "aborted-before-ipc",
                    &project(&c, documents::ARTICLE),
                    &|_| {}
                )
                .is_err());
        }
    }
    assert!(
        c.compile(&project(&c, documents::ARTICLE), &|_| {})
            .is_err(),
        "shutdown accepted new work"
    );
}

#[test]
fn project_search_paths_and_local_resources_win_offline() {
    let Some((temp, c)) = resources_at("http://127.0.0.1:1/offline") else {
        eprintln!("SKIP project search paths: set MEMNOTER_LATEX_TREE");
        return;
    };
    let source = r"\documentclass{article}
\usepackage{color,graphicx}
\begin{document}
\FromLocalClass\FromLocalPackage
\input{chapter}
\input{chapter.tex}
\input{parts/a}
\include{parts/a}
\includegraphics[width=1cm]{figs/x}
\cite{research}
\bibliographystyle{plain}\bibliography{refs}
\end{document}";
    for main in ["main.tex", "nested/main.tex", "nested/main % {x}.tex"] {
        let text = if main == "main.tex" {
            source.into()
        } else {
            source.replace(
                "\\end{document}",
                "\\input{MAIN.tex}\\RootAlternateMain\n\\end{document}",
            )
        };
        let mut p = project(&c, &text);
        p.id = main.into();
        let hash = p.files.remove("main.tex").unwrap();
        p.main_file = main.into();
        p.files.insert(main.into(), hash);
        if main != "main.tex" {
            let bytes = br"\newcommand{\RootAlternateMain}{An existing root main is preserved.}";
            let hash = content_hash(bytes);
            c.put_blob(&hash, bytes).unwrap();
            p.files.insert("MAIN.tex".into(), hash);
        }
        for (name, bytes) in [
            ("chapter.tex", b"Included chapter.\n".as_slice()),
            ("parts/a.tex", b"Included part.\n".as_slice()),
            ("figs/x.png", documents::IMAGE),
            ("refs.bib", documents::REFERENCES),
            ("article.cls", br"\NeedsTeXFormat{LaTeX2e}\ProvidesClass{article}\LoadClass{report}\newcommand{\FromLocalClass}{Local class.}".as_slice()),
            ("color.sty", br"\ProvidesPackage{color}\newcommand{\FromLocalPackage}{Local package.}".as_slice()),
            ("plain.bst", br#"ENTRY {author title year} {} {}
FUNCTION {begin.bib} { "\begin{thebibliography}{1}" write$ newline$ }
FUNCTION {article} { "\bibitem{research} LOCAL BST" write$ newline$ }
FUNCTION {default.type} { article }
FUNCTION {end.bib} { "\end{thebibliography}" write$ newline$ }
READ
EXECUTE {begin.bib}
ITERATE {call.type$}
EXECUTE {end.bib}
"#.as_slice()),
        ] {
            let digest = content_hash(bytes); c.put_blob(&digest, bytes).unwrap(); p.files.insert(name.into(), digest);
        }
        let result = c.compile(&p, &|_| {}).unwrap();
        assert!(result.pdf.is_some(), "{main}: {:?}", result.diagnostics);
        assert!(
            c.forward(&p.id, main, 4).is_some(),
            "{main}: source mapping was lost"
        );
        assert!(
            !result
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error),
            "{main}: {:?}",
            result.diagnostics
        );
        let cache = temp
            .path()
            .join("projects")
            .join(content_hash(p.id.as_bytes()))
            .join(format!("pdftex-{}", content_hash(p.main_file.as_bytes())));
        let bbl = fs::read_dir(cache)
            .unwrap()
            .filter_map(Result::ok)
            .find(|entry| entry.path().extension().is_some_and(|ext| ext == "bbl"))
            .map(|entry| fs::read_to_string(entry.path()).unwrap())
            .unwrap();
        assert!(
            bbl.contains("LOCAL BST"),
            "support .bst won over the project file: {bbl}"
        );
        eprintln!("offline project lookup {main}: {}ms", result.ms);
    }
}

#[test]
fn fresh_bootstrap_font_and_class_matrix_offline() {
    let Some((_temp, c)) = resources_at("http://127.0.0.1:1/offline") else {
        eprintln!("SKIP offline font/class matrix: set MEMNOTER_LATEX_TREE");
        return;
    };
    let text = r"\usepackage{amsmath,amssymb,mathrsfs,booktabs,listings}
\begin{document}
{\tiny Tiny $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
{\scriptsize Scriptsize $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
{\footnotesize Footnotesize $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
{\small Small $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
{\normalsize Normal $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
{\large Large $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
{\Large Larger $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
{\LARGE Largest $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
{\huge Huge $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
{\Huge Hugest $\frac12+\sum_i x_i+\mathcal A+\mathbb R+\mathfrak g+\mathscr L$}
\textbf{Bold} \textit{Italic} \textsf{Sans} \texttt{Mono} \textsc{Small caps}.
A footnote\footnote{Footnote with $\frac{a}{b}$ and \textbf{bold}.}
\begin{tabular}{lr}\toprule Name & Value\\\midrule Row & 42\\\bottomrule\end{tabular}
\begin{lstlisting}[language=Python]
def answer():
    return 42
\end{lstlisting}
\end{document}";
    for class in [
        "article", "report", "book", "letter", "beamer", "scrartcl", "memoir", "IEEEtran",
    ] {
        for size in [10, 11, 12] {
            let body = if class == "beamer" {
                text.replace(
                    "\\begin{document}",
                    "\\begin{document}\\begin{frame}[allowframebreaks]",
                )
                .replace("\\end{document}", "\n\\end{frame}\n\\end{document}")
            } else {
                text.into()
            };
            let body = if class == "beamer" {
                body.replace("[allowframebreaks]", "[fragile,allowframebreaks]")
            } else {
                body
            };
            let p = project(&c, &format!("\\documentclass[{size}pt]{{{class}}}\n{body}"));
            let result = c.compile(&p, &|_| {}).unwrap();
            assert!(
                result.pdf.is_some(),
                "{class}/{size}: {:?}",
                result.diagnostics
            );
            assert!(
                !result
                    .diagnostics
                    .iter()
                    .any(|d| d.severity == Severity::Error),
                "{class}/{size}: {:?}",
                result.diagnostics
            );
            eprintln!("offline fonts {class}/{size}pt: {}ms", result.ms);
        }
    }
}

#[test]
fn bootstrap_koma_babel_tikz_siunitx_and_biblatex_work_offline() {
    let Some((_temp, c)) = resources_at("http://127.0.0.1:1/offline") else {
        eprintln!("SKIP offline package families: set MEMNOTER_LATEX_TREE");
        return;
    };
    let text = r"\documentclass[12pt]{scrartcl}
\usepackage[T1]{fontenc}\usepackage{lmodern}
\usepackage[english,ngerman,french]{babel}
\usepackage{amsmath,amssymb,siunitx,tikz,listings}
\usetikzlibrary{arrows.meta,calc,decorations.pathmorphing,intersections,matrix,patterns,positioning,shapes.geometric}
\usepackage[backend=bibtex,style=authoryear]{biblatex}
\addbibresource{refs.bib}
\begin{document}
\selectlanguage{ngerman}Grüße.\selectlanguage{french}Français.\selectlanguage{english}English.
\qty{1.5}{\metre\per\second}, $\mathbb R$, \textbf{bold}, \textit{italic}.
\begin{tikzpicture}\node[draw,ellipse] (a) {A};\node[draw,right=of a] (b) {B};\draw[-{Stealth}] (a)--(b);\end{tikzpicture}
\begin{lstlisting}[language=C++]
int answer() { return 42; }
\end{lstlisting}
\cite{research}\printbibliography
\end{document}";
    let mut p = project(&c, text);
    let digest = content_hash(documents::REFERENCES);
    c.put_blob(&digest, documents::REFERENCES).unwrap();
    p.files.insert("refs.bib".into(), digest);
    let result = c.compile(&p, &|_| {}).unwrap();
    assert!(result.pdf.is_some(), "{:?}", result.diagnostics);
    assert!(
        !result
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error || d.message.contains("undefined")),
        "{:?}",
        result.diagnostics
    );
    eprintln!("offline package families: {}ms", result.ms);
    for package in ["mathptmx", "mathpazo", "bookman", "newcent", "chancery"] {
        let source=format!("\\documentclass{{article}}\n\\usepackage{{{package}}}\n\\begin{{document}}\nNormal \\textbf{{Bold}} \\textit{{Italic}} \\textsf{{Sans}} \\texttt{{Mono}}. $x+1$\n\\end{{document}}");
        let p = project(&c, &source);
        let result = c.compile(&p, &|_| {}).unwrap();
        assert!(result.pdf.is_some(), "{package}: {:?}", result.diagnostics);
        assert!(
            !result
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error),
            "{package}: {:?}",
            result.diagnostics
        );
    }
}

#[test]
fn edits_keep_resolved_references_and_reopen_uses_content_cache() {
    let Some((temp, c)) = resources() else {
        return;
    };
    let source = r"\documentclass{article}
\begin{document}
\section{Target}\label{target}
Reference \ref{target}. Citation \cite{known}.
\begin{thebibliography}{1}\bibitem{known} Known item.\end{thebibliography}
\end{document}";
    let p = project(&c, source);
    let good = c
        .compile(&p, &|preview| {
            if !preview.instant {
                assert!(
                    preview.final_pass,
                    "Unresolved first pass must wait for the final PDF"
                );
                assert!(
                    !preview.diagnostics.iter().any(|d| d.message.contains("undefined")),
                    "{:?}", preview.diagnostics
                );
            }
        })
        .unwrap();
    assert!(good.pdf.is_some());
    let p = project(&c, &source.replace("Reference", "Edited reference"));
    let mut previews = Vec::new();
    let previews = std::sync::Mutex::new(&mut previews);
    let edited = c
        .compile(&p, &|r| previews.lock().unwrap().push(r.clone()))
        .unwrap();
    assert!(
        !edited
            .diagnostics
            .iter()
            .any(|d| d.message.contains("undefined")),
        "{:?}",
        edited.diagnostics
    );
    assert!(
        !previews.lock().unwrap().is_empty(),
        "Warm first pass should retain resolved references"
    );
    assert!(previews.lock().unwrap().iter().all(|r| !r
        .diagnostics
        .iter()
        .any(|d| d.message.contains("undefined"))));
    let mut reopened = p.clone();
    reopened.id = "new-window".into();
    // A cache hit is independent of engine availability and the window id.
    let offline = Compiler::with_resources(
        temp.path().into(),
        PathBuf::from("/missing-engine"),
        BundleStore::new(temp.path().join("bundle"), BUNDLE_URL.into()),
    );
    let result = offline
        .compile(&reopened, &|preview| {
            assert!(preview.final_pass && !preview.instant);
            assert_eq!(
                preview.pdf, edited.pdf,
                "a cache notification must reuse the settled PDF"
            );
        })
        .unwrap();
    assert_eq!(result.pdf, edited.pdf);
    assert!(offline.forward(&reopened.id, "main.tex", 3).is_some());
    let next_source = source.replace("Reference", "Edit after reopening");
    let hash = content_hash(next_source.as_bytes());
    c.put_blob(&hash, next_source.as_bytes()).unwrap();
    reopened.files.insert("main.tex".into(), hash);
    let previews = std::sync::Mutex::new(Vec::new());
    c.compile(&reopened, &|r| previews.lock().unwrap().push(r.clone()))
        .unwrap();
    assert!(
        !previews.lock().unwrap().is_empty(),
        "Reopening lost the last good reference intermediates"
    );
    let mut changed = reopened.clone();
    changed.main_file = "other.tex".into();
    assert!(
        offline.compile(&changed, &|_| {}).is_err(),
        "Changed project reused stale PDF"
    );
    let text="\\documentclass{article}\n\\begin{document}\n\\include{parts/child}\nReference \\ref{child}.\n\\end{document}";
    let mut nested = project(&c, text);
    nested.id = "nested-aux".into();
    let child = b"\\section{Child}\\label{child} Child content.\n";
    let hash = content_hash(child);
    c.put_blob(&hash, child).unwrap();
    nested.files.insert("parts/child.tex".into(), hash);
    let result = c.compile(&nested, &|_| {}).unwrap();
    assert!(result.pdf.is_some());
    let text = text.replace("Reference", "Edited reference");
    let hash = content_hash(text.as_bytes());
    c.put_blob(&hash, text.as_bytes()).unwrap();
    nested.files.insert("main.tex".into(), hash);
    let previews = std::sync::Mutex::new(Vec::new());
    let result = c
        .compile(&nested, &|r| previews.lock().unwrap().push(r.clone()))
        .unwrap();
    assert!(!result
        .diagnostics
        .iter()
        .any(|d| d.severity == Severity::Error));
    assert!(
        !previews.lock().unwrap().is_empty(),
        "nested include references were unresolved in the warm preview"
    );
}

#[test]
fn preamble_cache_preserves_lines_and_invalidates_included_preamble() {
    let Some((temp, c)) = resources() else {
        return;
    };
    let source="\\documentclass{article}\n\\input{settings}\n\\begin{document}\nFirst body.\n\\end{document}\n";
    let mut p = project(&c, source);
    let settings = b"\\newcommand{\\testvalue}{First}\n";
    let hash = content_hash(settings);
    c.put_blob(&hash, settings).unwrap();
    p.files.insert("settings.tex".into(), hash);
    let first = c.compile_request("cache-session", &p, &|_| {}).unwrap();
    assert!(first.pdf.is_some(), "{:?}", first.diagnostics);
    let cache = temp
        .path()
        .join("projects")
        .join(content_hash(p.id.as_bytes()))
        .join(format!("pdftex-{}", content_hash(p.main_file.as_bytes())))
        .join("engine-cache");
    let deadline = Instant::now() + Duration::from_secs(5);
    while !cache.join("preamble.json").exists() && !cache.join("preamble.failed").exists() {
        assert!(Instant::now() < deadline, "cache build did not finish");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(
        cache.join("preamble.json").exists(),
        "preamble failed: {:?}",
        fs::read_to_string(cache.join("preamble.fls"))
    );
    let edited = source.replace("First body.", "Second body.");
    let hash = content_hash(edited.as_bytes());
    c.put_blob(&hash, edited.as_bytes()).unwrap();
    p.files.insert("main.tex".into(), hash);
    let edited = c.compile_request("cache-session", &p, &|_| {}).unwrap();
    assert!(edited.pdf.is_some());
    assert!(c.forward(&p.id, "main.tex", 4).is_some());
    let broken = source.replace("First body.", "\\UndefinedBodyCommand");
    let hash = content_hash(broken.as_bytes());
    c.put_blob(&hash, broken.as_bytes()).unwrap();
    p.files.insert("main.tex".into(), hash);
    let result = c.compile(&p, &|_| {}).unwrap();
    assert!(
        result
            .diagnostics
            .iter()
            .any(|d| d.line == 4 && d.message.contains("Undefined command")),
        "{:?}",
        result.diagnostics
    );
    let repaired = source.replace("First body.", "Repaired body.");
    let hash = content_hash(repaired.as_bytes());
    c.put_blob(&hash, repaired.as_bytes()).unwrap();
    p.files.insert("main.tex".into(), hash);
    assert!(!c
        .compile(&p, &|_| {})
        .unwrap()
        .diagnostics
        .iter()
        .any(|d| d.severity == Severity::Error));
    assert!(
        cache.join("preamble.json").exists(),
        "body errors disabled a valid preamble cache"
    );
    let bad = b"\\UndefinedPreambleCommand\n";
    let hash = content_hash(bad);
    c.put_blob(&hash, bad).unwrap();
    p.files.insert("settings.tex".into(), hash);
    let hash = content_hash(source.as_bytes());
    p.files.insert("main.tex".into(), hash);
    let result = c.compile(&p, &|_| {}).unwrap();
    assert!(
        result
            .diagnostics
            .iter()
            .any(|d| d.file == "settings.tex" && d.line == 1),
        "{:?}",
        result.diagnostics
    );
    let source="\\documentclass{article}\n\\ifdefined\\memnoterDump \\UndefinedDuringDump \\fi\n\\begin{document}\nNormal body.\n\\end{document}\n";
    let mut failing = project(&c, source);
    failing.id = "failed-cache".into();
    let result = c.compile(&failing, &|_| {}).unwrap();
    assert!(result.pdf.is_some());
    let cache = temp
        .path()
        .join("projects")
        .join(content_hash(failing.id.as_bytes()))
        .join(format!("pdftex-{}", content_hash(b"main.tex")))
        .join("engine-cache");
    let deadline = Instant::now() + Duration::from_secs(5);
    while !cache.join("preamble.failed").exists() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    let failed_at = fs::metadata(cache.join("preamble.failed"))
        .unwrap()
        .modified()
        .unwrap();
    let changed = source.replace("Normal body.", "Edited body.");
    let hash = content_hash(changed.as_bytes());
    c.put_blob(&hash, changed.as_bytes()).unwrap();
    failing.files.insert("main.tex".into(), hash);
    assert!(c.compile(&failing, &|_| {}).unwrap().pdf.is_some());
    assert_eq!(
        failed_at,
        fs::metadata(cache.join("preamble.failed"))
            .unwrap()
            .modified()
            .unwrap(),
        "failed signature was retried"
    );
}

#[test]
fn cyrillic_fonts_compile_offline_with_cached_cm_super() {
    let Some(tree) = std::env::var_os("MEMNOTER_LATEX_TREE").map(PathBuf::from) else {
        eprintln!("SKIP Cyrillic fonts: set MEMNOTER_LATEX_TREE");
        return;
    };
    let archives = std::env::var_os("MEMNOTER_LATEX_ARCHIVES")
        .map(PathBuf::from)
        .unwrap_or_else(|| tree.parent().unwrap().join("archives"));
    let manifest: serde_json::Value = serde_json::from_str(include_str!("../manifest.json")).unwrap();
    let filename = format!(
        "cm-super.r{}.tar.xz", manifest["packages"]["cm-super"]["revision"]
    );
    let archive = archives.join(&filename);
    if !archive.is_file() {
        eprintln!("SKIP Cyrillic fonts: cm-super archive is not cached at {}", archive.display());
        return;
    }
    let (temp, c) = resources_at("http://127.0.0.1:1/offline").unwrap();
    let dest = temp.path().join("bundle/archives");
    fs::create_dir_all(&dest).unwrap();
    fs::copy(archive, dest.join(filename)).unwrap();
    let metrics = temp
        .path()
        .join("bundle/tree/texmf-var/fonts/tfm/public/lh");
    if metrics.exists() {
        fs::remove_dir_all(metrics).unwrap();
    }
    let p=project(&c,"\\documentclass{article}\n\\usepackage[T2A]{fontenc}\n\\usepackage[english,russian,ukrainian]{babel}\n\\begin{document}\n\\selectlanguage{russian}Русский текст.\n\\selectlanguage{ukrainian}Український текст.\n\\end{document}");
    let result = c.compile(&p, &|_| {}).unwrap();
    assert!(result.pdf.is_some());
    assert!(
        !result
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error),
        "{:?}",
        result.diagnostics
    );
    c.shutdown();
}

#[test]
fn native_engine_selection_unicode_and_project_font() {
    let Some((temp, c)) = resources_at("http://127.0.0.1:1/offline") else {
        return;
    };
    let p=project(&c,"\\documentclass{article}\n\\usepackage[T1]{fontenc}\\usepackage{lmodern}\n\\begin{document}\nGrüße, français, español \u{2014} café.\n\\end{document}");
    let r = c.compile(&p, &|_| {}).unwrap();
    assert!(r.pdf.is_some());
    assert!(
        !r.diagnostics.iter().any(|d| d.severity == Severity::Error),
        "{:?}",
        r.diagnostics
    );
    let mut unused=project(&c,"\\documentclass{article}\n\\begin{document}\n\\ifnum\\pdfoutput=1 PDFTeX default.\\fi\n\\end{document}");
    let bytes = b"\\RequirePackage{fontspec}\n";
    let hash = content_hash(bytes);
    c.put_blob(&hash, bytes).unwrap();
    unused.files.insert("unused.sty".into(), hash);
    let result = c.compile(&unused, &|_| {}).unwrap();
    assert!(
        !result
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error),
        "unused package changed the engine: {:?}",
        result.diagnostics
    );
    let tree = PathBuf::from(std::env::var_os("MEMNOTER_LATEX_TREE").unwrap());
    let font =
        fs::read(tree.join("texmf-dist/fonts/opentype/public/lm/lmroman10-regular.otf")).unwrap();
    for (directive, local_package) in [
        ("", false),
        ("% !TeX program = xelatex\n", false),
        ("", true),
    ] {
        let mut p=project(&c,&format!("{directive}\\documentclass{{article}}\n\\usepackage{{fontspec}}\n\\setmainfont{{myfont.otf}}[Path=fonts/]\n\\begin{{document}}\nUnicode Grüße \u{2014} café.\n\\end{{document}}"));
        if local_package {
            let source = fs::read_to_string(temp.path().join("blobs").join(&p.files["main.tex"]))
                .unwrap()
                .replace("\\usepackage{fontspec}", "\\usepackage{local-fonts}");
            let hash = content_hash(source.as_bytes());
            c.put_blob(&hash, source.as_bytes()).unwrap();
            p.files.insert("main.tex".into(), hash);
            let bytes = b"\\RequirePackage{fontspec}\n";
            let hash = content_hash(bytes);
            c.put_blob(&hash, bytes).unwrap();
            p.files.insert("local-fonts.sty".into(), hash);
        }
        let hash = content_hash(&font);
        c.put_blob(&hash, &font).unwrap();
        p.files.insert("fonts/myfont.otf".into(), hash);
        let r = c.compile(&p, &|_| {}).unwrap();
        assert!(r.pdf.is_some(), "{:?}", r.diagnostics);
        assert!(
            !r.diagnostics.iter().any(|d| d.severity == Severity::Error),
            "{:?}",
            r.diagnostics
        );
    }
    #[cfg(target_os = "macos")]
    for font in ["Helvetica", "Times", "Menlo", "Avenir"] {
        let source = format!("\\documentclass{{article}}\n\\usepackage{{fontspec}}\n\\setmainfont{{{font}}}\n\\begin{{document}}\nSystem font: {font}.\n\\end{{document}}\n");
        let p = project(&c, &source);
        let result = c.compile(&p, &|_| {}).unwrap();
        assert!(result.pdf.is_some(), "{font}: {:?}", result.diagnostics);
        assert!(
            !result
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error),
            "{font}: {:?}",
            result.diagnostics
        );
        assert!(
            c.forward(&p.id, "main.tex", 5).is_some(),
            "{font}: missing source map"
        );
    }
    let p = project(
        &c,
        "% !TeX program = lualatex\n\\documentclass{article}\\begin{document}No\\end{document}",
    );
    assert!(c
        .compile(&p, &|_| {})
        .unwrap_err()
        .to_string()
        .contains("not supported"));
}
