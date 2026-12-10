//! Exercise the OS profile itself, independently of Tectonic's own untrusted mode.
use super::*;
use std::net::TcpListener;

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
    fs::create_dir_all(bundle.path().parent().unwrap()).unwrap();
    fs::write(bundle.path(), b"bundle sentinel").unwrap();
    let compiler = Compiler::with_resources(temp.path().into(), engine.clone(), bundle);
    let dirs = ["project", "output", "neutral", "cache"].map(|name| temp.path().join(name));
    for dir in &dirs {
        fs::create_dir(dir).unwrap();
    }
    let workspace = Workspace {
        input: &dirs[0],
        out: &dirs[1],
        neutral: &dirs[2],
        cache: &dirs[3],
    };
    let run = |sandboxed: bool, operation: &str, target: &Path| {
        let mut command = if sandboxed {
            compiler.command(&workspace).unwrap()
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
    assert_access("read", &compiler.bundle.path(), true);
    assert_access("write", &dirs[0].join("written"), false);
    assert_access("write", &dirs[1].join("written"), true);
    assert_access("write", &dirs[3].join("written"), true);
    let biber = dirs[0].join("tectonic-biber");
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
