//! Test-only JSON-lines bridge around the same sandboxed compiler used by Tauri.
use anyhow::{anyhow, Result};
use memnoter_latex::{BundleStore, CompileOutput, Compiler, Project, BUNDLE_URL};
use serde_json::{json, Value};
use std::{
    io::{BufRead, Read, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
};
fn output(result: &CompileOutput) -> Value {
    json!({"pdf":result.pdf,"synctex":result.synctex,"diagnostics":result.diagnostics,"ms":result.ms,"instant":result.instant,"instant_disabled":result.instant_disabled,"final_pass":result.final_pass,"finalPass":result.final_pass})
}
fn packet(result: &CompileOutput) -> Vec<u8> {
    let json = serde_json::to_vec(result).unwrap();
    let pdf = result.pdf.as_deref().unwrap_or_default();
    // Match the desktop packet. SyncTeX stays native for forward/inverse calls.
    let mut bytes = Vec::with_capacity(12 + json.len() + pdf.len());
    for length in [json.len(), pdf.len(), 0] {
        bytes.extend_from_slice(&(length as u32).to_le_bytes());
    }
    bytes.extend_from_slice(&json);
    bytes.extend_from_slice(pdf);
    bytes
}
fn main() -> Result<()> {
    let binary = std::env::args().any(|arg| arg == "--binary");
    let root = PathBuf::from(
        std::env::args()
            .nth(1)
            .ok_or_else(|| anyhow!("host data path required"))?,
    );
    let service = if let Some(tree) = std::env::var_os("MEMNOTER_LATEX_TREE") {
        let tree = std::fs::canonicalize(tree)?;
        let arch = match std::env::consts::OS {
            "macos" => "universal-darwin",
            "linux" => "x86_64-linux",
            "windows" => "windows",
            _ => return Err(anyhow!("Unsupported native TeX Live platform")),
        };
        let bundle = BundleStore::new(
            tree.parent()
                .ok_or_else(|| anyhow!("Invalid native tree path"))?
                .into(),
            BUNDLE_URL.into(),
        );
        anyhow::ensure!(
            bundle.path() == tree,
            "MEMNOTER_LATEX_TREE must point to an installed Memnoter tree"
        );
        let engine = tree.join("bin").join(arch).join(if cfg!(windows) {
            "pdftex.exe"
        } else {
            "pdftex"
        });
        Compiler::with_resources(root, engine, bundle)
    } else {
        Compiler::new(root)
    };
    let service = Arc::new(service);
    let stdout = Arc::new(Mutex::new(std::io::stdout()));
    let mut jobs = Vec::new();
    let mut stdin = std::io::stdin().lock();
    loop {
        let mut line = String::new();
        if stdin.read_line(&mut line)? == 0 {
            break;
        }
        let request: Value = serde_json::from_str(&line)?;
        let raw_blob = if binary && request["command"] == "latex_put_blob" {
            let length = request["args"]["bytesLength"].as_u64().unwrap_or(0);
            anyhow::ensure!(length <= 100 * 1024 * 1024, "Oversized test-host blob");
            let mut bytes = vec![0; length as usize];
            stdin.read_exact(&mut bytes)?;
            Some(bytes)
        } else {
            None
        };
        let service = service.clone();
        let stdout = stdout.clone();
        jobs.push(std::thread::spawn(move || {
            let id = request["id"].clone();
            let send_bytes = |kind: &str, bytes: &[u8]| {
                let mut stream = stdout.lock().unwrap();
                let _ = stream.write_all(&(id.as_u64().unwrap() as u32).to_le_bytes());
                let tag = match kind { "preview" => 1, "error" => 3, "progress" => 4, _ => 2 };
                let _ = stream.write_all(&[tag]);
                let _ = stream.write_all(&(bytes.len() as u32).to_le_bytes());
                let _ = stream.write_all(bytes);
                let _ = stream.flush();
            };
            let send = |kind: &str, result: Value| {
                if binary { send_bytes(kind, &serde_json::to_vec(&result).unwrap()); return; }
                let mut stream = stdout.lock().unwrap();
                let _ = writeln!(stream, "{}", json!({"id":id,"type":kind,"result":result}));
                let _ = stream.flush();
            };
            if request["command"] == "latex_compile" {
                let args = &request["args"];
                let send_compile = |kind: &str, result: &CompileOutput| {
                    if binary { send_bytes(kind, &packet(result)); } else { send(kind, output(result)); }
                };
                let request_id = args["requestId"].as_str().unwrap_or("proof");
                let run = || -> Result<CompileOutput> {
                    service.compile_request_with_progress(request_id,
                        &serde_json::from_value::<Project>(args["project"].clone())?,
                        &|result| send_compile("preview", result),
                        &|p| send("progress", json!({"requestId":request_id,"phase":p.phase,"bytes":p.bytes,"total":p.total})))
                };
                match run() { Ok(result) => send_compile("result", &result), Err(error) => send("error", json!(error.to_string())) }
                return;
            }
            let run =
                || -> Result<Value> {
                    let args = &request["args"];
                    Ok(match request["command"].as_str().unwrap_or("") {
                        "latex_status" => serde_json::to_value(service.status())?,
                    "latex_install" => { let request_id=args["requestId"].as_str().unwrap_or("proof");service.install_request(request_id,&|progress|send("progress",json!({"requestId":request_id,"phase":progress.phase,"bytes":progress.bytes,"total":progress.total})))?;Value::Null },
                        "latex_missing_blobs" => serde_json::to_value(service.missing_blobs(
                            &serde_json::from_value::<Vec<String>>(args["hashes"].clone())?,
                        )?)?,
                        "latex_put_blob" => {
                            let bytes = match raw_blob { Some(bytes) => bytes, None => serde_json::from_value::<Vec<u8>>(args["bytes"].clone())? };
                            service.put_blob(
                                args["hash"]
                                    .as_str()
                                    .ok_or_else(|| anyhow!("missing hash"))?,
                                &bytes,
                            )?;
                            Value::Null
                        }
                        "latex_sync_forward" => serde_json::to_value(service.forward(
                            args["id"].as_str().unwrap_or(""),
                            args["file"].as_str().unwrap_or(""),
                            args["line"].as_u64().unwrap_or(1) as u32,
                        ))?,
                        "latex_sync_inverse" => serde_json::to_value(service.inverse(
                            args["id"].as_str().unwrap_or(""),
                            args["page"].as_u64().unwrap_or(1) as u32,
                            args["x"].as_f64().unwrap_or(0.0),
                            args["y"].as_f64().unwrap_or(0.0),
                        ))?,
                        "latex_warm_project" => { let project: Project = serde_json::from_value(args["project"].clone())?; serde_json::to_value(service.warm_project(args["requestId"].as_str().unwrap_or(""), &project)?)? }
                        "latex_close_project" => { service.close_project(args["id"].as_str().unwrap_or(""),args["requestId"].as_str().unwrap_or("")); Value::Null }
                        "latex_disable_instant" => { service.disable_instant(args["id"].as_str().unwrap_or(""),args["requestId"].as_str().unwrap_or("")); Value::Null }
                        "latex_cancel" => {
                            service.cancel_request(args["requestId"].as_str().unwrap_or("proof"));
                            Value::Null
                        }
                        _ => return Err(anyhow!("unsupported test-host command")),
                    })
                };
            match run() {
                Ok(result) => send("result", result),
                Err(error) => send("error", json!(error.to_string())),
            }
        }));
    }
    service.shutdown();
    for job in jobs {
        let _ = job.join();
    }
    Ok(())
}
