use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
    Info,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct Diagnostic {
    pub severity: Severity,
    pub file: String,
    pub line: u32,
    pub message: String,
}
pub fn parse_diagnostics(text: &str, main: &str, project_files: &[String]) -> Vec<Diagnostic> {
    let located = Regex::new(r"^(?:error|warning): (.*?):(\d+):\s*(.*)$").unwrap();
    let plain = Regex::new(r"^(error|warning):\s*(.*)$").unwrap();
    let mut result = BTreeSet::new();
    for line in text.lines() {
        let (severity, file, line_num, message) = if let Some(c) = located.captures(line) {
            (
                if line.starts_with("error:") {
                    Severity::Error
                } else {
                    Severity::Warning
                },
                c[1].to_owned(),
                c[2].parse().unwrap_or(1),
                c[3].to_owned(),
            )
        } else if let Some(c) = plain.captures(line) {
            (
                if &c[1] == "error" {
                    Severity::Error
                } else {
                    Severity::Warning
                },
                main.into(),
                1,
                c[2].to_owned(),
            )
        } else {
            continue;
        };
        let file = file
            .trim_start_matches("/project/")
            .trim_start_matches("./");
        let file = project_files
            .iter()
            .find(|f| f.as_str() == file)
            .cloned()
            .unwrap_or_else(|| main.into());
        let severity = if message.contains("Overfull ") || message.contains("Underfull ") {
            Severity::Info
        } else {
            severity
        };
        let message = message.replace("/project/", "");
        result.insert(Diagnostic {
            severity,
            file,
            line: line_num,
            message,
        });
    }
    result.into_iter().collect()
}
pub(crate) fn missing_files(text: &str) -> Vec<String> {
    let regex=Regex::new(r#"(?:File [`']([^`']+)[`'] not found|could not find (?:input )?file [`']([^`']+)[`']|could not open (?:input )?file [`']([^`']+)[`']|kpathsea library can find this font: ([^\s]+)|I couldn't open style file ([^\s]+))"#).unwrap();
    let mut missing: BTreeSet<String> = regex
        .captures_iter(text)
        .filter_map(|c| {
            (1..=5)
                .find_map(|i| c.get(i))
                .map(|m| m.as_str().to_owned())
        })
        .collect();
    // XeTeX reports missing font metrics and OpenType faces differently from
    // package lookups. Collect all faces in the pass before retrying.
    let metrics = Regex::new(r"Font [^\r\n=]+=([A-Za-z0-9_-]+) at [^\r\n]+not loadable").unwrap();
    for c in metrics.captures_iter(text) {
        if &c[1] != "nullfont" {
            missing.insert(format!("{}.tfm", &c[1]));
        }
    }
    let opentype = Regex::new(r"Font [^\r\n=]+=\[([A-Za-z0-9_-]+)\][^\r\n]+not loadable").unwrap();
    for c in opentype.captures_iter(text) {
        missing.insert(format!("{}.otf", &c[1]));
    }
    missing.into_iter().collect()
}
