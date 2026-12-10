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
    let regex=Regex::new(r#"(?:File [`']([^`']+)[`'] not found|could not find (?:input )?file [`']([^`']+)[`']|could not open (?:input )?file [`']([^`']+)[`'])"#).unwrap();
    regex
        .captures_iter(text)
        .filter_map(|c| {
            (1..=3)
                .find_map(|i| c.get(i))
                .map(|m| m.as_str().to_owned())
        })
        .collect()
}
