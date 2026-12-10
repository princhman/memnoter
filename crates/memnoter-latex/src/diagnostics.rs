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
    let native = Regex::new(r"^(.*?\.(?:tex|sty|cls|ltx|def|cfg)):(\d+):\s*(.*)$").unwrap();
    let boxes = Regex::new(r"^(Overfull|Underfull) .*? at lines? (\d+)").unwrap();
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
        } else if let Some(c) = native.captures(line) {
            (
                Severity::Error,
                c[1].to_owned(),
                c[2].parse().unwrap_or(1),
                c[3].to_owned(),
            )
        } else if let Some(message) = line.strip_prefix("LaTeX Warning: ") {
            let (message, line) =
                message
                    .rsplit_once(" on input line ")
                    .map_or((message, 1), |(message, line)| {
                        (
                            message,
                            line.trim_end_matches('.').parse::<u32>().unwrap_or(1),
                        )
                    });
            (Severity::Warning, main.into(), line, message.to_owned())
        } else if let Some(c) = boxes.captures(line) {
            (
                Severity::Info,
                main.into(),
                c[2].parse().unwrap_or(1),
                line.to_owned(),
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
        if message.starts_with("Emergency stop") || message.starts_with("==> Fatal error") {
            continue;
        }
        if message.starts_with("errors were issued by the TeX engine")
            || message.starts_with("warnings were issued by the TeX engine")
        {
            continue;
        }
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
    let ec =
        Regex::new(r"(?i)(?:font|mktexpk[^\r\n]*) (ec[a-z]+[0-9]+)(?: at| not found|$)").unwrap();
    for c in ec.captures_iter(text) {
        missing.insert(format!("{}.tfm", &c[1]));
    }
    let file_font =
        Regex::new(r"\(file ((?:ec[a-z]+|l[abcdhl][bcdfiorstuvx][a-z]*)[0-9]+)\)").unwrap();
    for c in file_font.captures_iter(text) {
        missing.insert(format!("{}.tfm", &c[1]));
    }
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
    let files = Regex::new(r"(?i)([a-z0-9_+./-]+\.(?:tfm|pfb|otf|ttf|ttc|vf|enc|map|fd|clo|cfg|bst|lbx|sty|tex|def|ldf|bbx|cbx|dbx|pat|ini))").unwrap();
    let quoted =
        Regex::new(r#"(?i)(file|font|encoding|fontmap|mapping)\s+[`'\"]([^`'\"]+)[`'\"]"#).unwrap();
    let location = Regex::new(r"^(?:error|warning): .*?:\d+:\s*").unwrap();
    for line in text.lines() {
        let clean = location.replace(line, "");
        let line = clean.as_ref();
        let lower = line.to_ascii_lowercase();
        if [
            "not found",
            "not loadable",
            "could not",
            "couldn't",
            "can't find",
            "cannot find",
            "unable to",
            "failed to",
            "cannot open",
            "can't open",
            "cannot locate",
        ]
        .iter()
        .any(|word| lower.contains(word))
        {
            // Do not mistake the source location prefix for the missing resource.
            let message = line.split_once(": ").map_or(line, |(_, body)| body);
            for c in files.captures_iter(message) {
                missing.insert(c[1].to_owned());
            }
            for c in quoted.captures_iter(message) {
                let name = c[2].to_owned();
                if name == "nullfont" {
                    continue;
                }
                if !name.contains('.') && c[1].eq_ignore_ascii_case("file") {
                    missing.insert(format!("{name}.tex"));
                } else if !name.contains('.') {
                    // A host font name or XeTeX's internal null font is not an
                    // input filename. Actual metric misses are handled above.
                    continue;
                }
                missing.insert(name);
            }
        }
    }
    missing
        .into_iter()
        .filter(|name| crate::validate_name(name).is_ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::missing_files;
    #[test]
    fn missing_resources_cover_tex_bibtex_fonts_and_pdf_driver() {
        for (log, expected) in [
            ("error: main.tex:3: Font OT1/cmr/m/n/9=cmr9 at 9.0pt not loadable: Metric (TFM) file not found", "cmr9.tfm"),
            ("warning: Could not open font file 'cmr9.pfb'", "cmr9.pfb"),
            ("warning: Could not find encoding file \"8r.enc\"", "8r.enc"),
            ("warning: Unable to open fontmap file \"pdftex.map\"", "pdftex.map"),
            ("error: Font TU/lmr/m/n/10=[lmroman10-regular]:mapping=tex-text; at 10pt not loadable", "lmroman10-regular.otf"),
            ("! I can't find file `hyph-de-1996.tex'.", "hyph-de-1996.tex"),
            ("I couldn't open style file local.bst", "local.bst"),
            ("! LaTeX Error: File `ot1cmr.fd' not found.", "ot1cmr.fd"),
            ("! LaTeX Error: File `size11.clo' not found.", "size11.clo"),
            ("! LaTeX Error: File `fontspec.cfg' not found.", "fontspec.cfg"),
            ("! Package biblatex Error: File 'english.lbx' not found.", "english.lbx"),
            ("! I can't find file `tikzlibraryarrows.meta.code.tex'.", "tikzlibraryarrows.meta.code.tex"),
        ] {
            assert!(missing_files(log).iter().any(|name| name == expected), "{expected}: {log}");
        }
        assert!(
            missing_files("warning: could not represent character \"5\" in font \"nullfont\"")
                .is_empty()
        );
    }
}
