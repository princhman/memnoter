//! Exercise the OS profile independently of engine policy.
use super::*;
use std::net::TcpListener;

#[test]
fn a_new_pdf_replaces_or_clears_its_synctex_map() {
    use std::io::Write;
    let temp = tempfile::tempdir().unwrap();
    let c = Compiler::new(temp.path().into());
    let p = Project {
        id: "map-lifecycle".into(),
        main_file: "main.tex".into(),
        files: BTreeMap::from([("main.tex".into(), crate::content_hash(b"source"))]),
    };
    let gzip = |text: &[u8]| {
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        encoder.write_all(text).unwrap();
        encoder.finish().unwrap()
    };
    let good = gzip(b"SyncTeX Version:1\nInput:1:/project/main.tex\n{1\n(1,3:100,200:100,20,0\n}1");
    let mut output = CompileOutput {
        pdf: Some(b"%PDF".to_vec()),
        synctex: Some(good.clone()),
        diagnostics: vec![],
        ms: 1,
        sandboxed: true,
        final_pass: true,
        instant: false,
        instant_disabled: false,
    };
    for unusable in [
        None,
        Some(b"invalid gzip".to_vec()),
        Some(gzip(
            b"SyncTeX Version:1\nInput:1:/not-a-project.tex\n{1\n(1,3:100,200:100,20,0\n}1",
        )),
    ] {
        output.pdf = Some(b"%PDF".to_vec());
        output.synctex = Some(good.clone());
        c.update_map(&p, &output, temp.path()).unwrap();
        assert!(c.forward(&p.id, "main.tex", 3).is_some());
        output.pdf = None;
        output.synctex = None;
        c.update_map(&p, &output, temp.path()).unwrap();
        assert!(
            c.forward(&p.id, "main.tex", 3).is_some(),
            "failed compile lost the displayed PDF's map"
        );
        output.pdf = Some(b"%PDF new".to_vec());
        output.synctex = unusable;
        c.update_map(&p, &output, temp.path()).unwrap();
        assert!(
            c.forward(&p.id, "main.tex", 3).is_none(),
            "new PDF retained a stale map"
        );
        assert!(c.inverse(&p.id, 1, 0.0, 0.0).is_none());
    }
}

#[test]
fn macos_profile_confines_files_network_and_executables() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("probe.c");
    fs::write(&source, include_str!("../tests/fixtures/sandbox_probe.c")).unwrap();
    let engine = temp.path().join("probe");
    let built = Command::new("/usr/bin/cc")
        .arg(&source)
        .arg("-o")
        .arg(&engine)
        .output()
        .unwrap();
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    let bundle = BundleStore::new(temp.path().join("bundle"), crate::BUNDLE_URL.into());
    fs::create_dir_all(bundle.path()).unwrap();
    fs::write(bundle.path().join("sentinel"), b"bundle sentinel").unwrap();
    let compiler = Compiler::with_resources(temp.path().into(), engine.clone(), bundle);
    let dirs = ["project", "output", "neutral", "cache"].map(|name| temp.path().join(name));
    for dir in &dirs {
        fs::create_dir(dir).unwrap();
    }
    let workspace = Workspace {
        instant: None,
        input: &dirs[0],
        out: &dirs[1],
        neutral: &dirs[2],
        cache: &dirs[3],
    };
    let run = |sandboxed: bool, operation: &str, target: &Path| {
        let mut command = if sandboxed {
            compiler.command(&workspace, &engine).unwrap()
        } else {
            Command::new(&engine)
        };
        command.arg(operation).arg(target).output().unwrap()
    };
    let assert_access = |operation: &str, target: &Path, allowed: bool| {
        let control = run(false, operation, target);
        assert!(
            control.status.success(),
            "unsandboxed control {operation} {}: {}",
            target.display(),
            String::from_utf8_lossy(&control.stderr)
        );
        let result = run(true, operation, target);
        assert_eq!(
            result.status.code(),
            Some(if allowed { 0 } else { 77 }),
            "{operation} {}: {}",
            target.display(),
            String::from_utf8_lossy(&result.stderr)
        );
    };
    // Fresh sentinels only: never inspect the user's existing files.
    let home = std::env::var_os("HOME").unwrap();
    let outside = [
        tempfile::tempdir_in(home).unwrap(),
        tempfile::tempdir_in("/Users/Shared").unwrap(),
        tempfile::tempdir_in("/private/tmp").unwrap(),
        tempfile::tempdir().unwrap(), // macOS /private/var/folders, outside every workspace
    ];
    for dir in &outside {
        let secret = dir.path().join("sentinel.tex");
        fs::write(&secret, "private sentinel").unwrap();
        assert_access("read", &secret, false);
        let alias = PathBuf::from(format!(
            "/System/Volumes/Data{}",
            fs::canonicalize(&secret).unwrap().display()
        ));
        if alias.is_file() {
            assert_access("read", &alias, false);
        }
        assert_access("write", &dir.path().join("written"), false);
    }
    let input = dirs[0].join("main.tex");
    fs::write(&input, "project sentinel").unwrap();
    assert_access("read", &input, true);
    assert_access("read", &compiler.bundle.path().join("sentinel"), true);
    assert_access("write", &dirs[0].join("written"), false);
    assert_access("write", &dirs[1].join("written"), true);
    assert_access("write", &dirs[3].join("written"), true);
    let biber = dirs[0].join("biber");
    fs::copy(&engine, &biber).unwrap();
    assert_access("chdir", &dirs[0], true);
    assert_access("exec", &biber, false);
    assert_access("fork", Path::new("unused"), false);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    assert_access(
        "network",
        Path::new(&listener.local_addr().unwrap().port().to_string()),
        false,
    );
}
