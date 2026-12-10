//! Test-only JSON-lines bridge around the same sandboxed compiler used by Tauri.
use anyhow::{anyhow, Result};
use memnoter_latex::{BundleStore, CompileOutput, Compiler, Project, BUNDLE_URL};
use serde_json::{json, Value};
use std::{
    io::{BufRead, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
};
fn output(result: &CompileOutput) -> Value {
    json!({"pdf":result.pdf,"synctex":result.synctex,"diagnostics":result.diagnostics,"ms":result.ms})
}
fn main() -> Result<()> {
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
    for line in std::io::stdin().lock().lines() {
        let request: Value = serde_json::from_str(&line?)?;
        let service = service.clone();
        let stdout = stdout.clone();
        jobs.push(std::thread::spawn(move || {
            let id = request["id"].clone();
            let send = |kind: &str, result: Value| {
                let mut stream = stdout.lock().unwrap();
                let _ = writeln!(stream, "{}", json!({"id":id,"type":kind,"result":result}));
                let _ = stream.flush();
            };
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
                            service.put_blob(
                                args["hash"]
                                    .as_str()
                                    .ok_or_else(|| anyhow!("missing hash"))?,
                                &serde_json::from_value::<Vec<u8>>(args["bytes"].clone())?,
                            )?;
                            Value::Null
                        }
                        "latex_compile" => {
                            let request_id=args["requestId"].as_str().unwrap_or("proof");
                            let project=serde_json::from_value::<Project>(args["project"].clone())?;
                            output(&service.compile_request_with_progress(request_id,&project,
                                &|preview|send("preview",output(preview)),
                                &|progress|send("progress",json!({"requestId":request_id,"phase":progress.phase,"bytes":progress.bytes,"total":progress.total})))?)
                        },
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
    service.cancel();
    for job in jobs {
        let _ = job.join();
    }
    Ok(())
}
