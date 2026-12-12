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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<String>,
}
// TeX writes diagnostics as blocks: a header, optional wrapped text, then
// source context (`l.NNN`). Bang errors often have no file/line in the header.
// Keep the input stack and the pending block until its context arrives.
pub fn parse_diagnostics(text: &str, main: &str, project_files: &[String]) -> Vec<Diagnostic> {
    let located = Regex::new(r"^(error|warning): (.*?):(\d+):\s*(.*)$").unwrap();
    let native = Regex::new(r"^(.*?\.(?:tex|sty|cls|ltx|def|cfg)):(\d+):\s*(.*)$").unwrap();
    let plain = Regex::new(r"^(error|warning):\s*(.*)$").unwrap();
    let engine_error =
        Regex::new(r"^(?:!?(?:pdfTeX|XeTeX) error:|xdvipdfmx:(?:fatal|error):)\s*(.*)$").unwrap();
    let warning =
        Regex::new(r"^(?:LaTeX(?: Font)?|Package \S+|Class \S+) Warning:\s*(.*)$").unwrap();
    let input_line = Regex::new(r" on input line (\d+)\.?").unwrap();
    let context = Regex::new(r"^l\.(\d+)\s*(.*)$").unwrap();
    let boxes = Regex::new(r"^(Overfull|Underfull) .*?(?:at lines?|at line) (\d+)").unwrap();
    let file_open = Regex::new(r"^([^\s()]+\.(?:tex|sty|cls|ltx|def|cfg))(?:\s|$)").unwrap();
    let continuation = Regex::new(r"^\([A-Za-z][A-Za-z0-9_-]*\)\s+(.*)$").unwrap();
    let commands = Regex::new(r"\\[a-zA-Z]+\*?").unwrap();
    let resolve_file = |name: &str| {
        let name = name
            .trim_start_matches("/project/")
            .trim_start_matches("./");
        project_files
            .iter()
            .find(|f| f.as_str() == name)
            .or_else(|| {
                project_files
                    .iter()
                    .filter(|f| name.ends_with(&format!("/{f}")))
                    .max_by_key(|f| f.len())
            })
            .cloned()
    };
    // pdfTeX hard-wraps both filenames and messages at max_print_line. Its
    // default is 79; the native runner uses 1000. Join without inventing spaces
    // inside a split command, filename, citation key or environment name.
    let mut lines: Vec<String> = Vec::new();
    let mut previous_width = 0;
    for line in text.lines() {
        if matches!(previous_width, 79 | 1000) && !line.is_empty() && !line.starts_with("Checksum:")
        {
            lines.last_mut().unwrap().push_str(line);
        } else {
            lines.push(line.into());
        }
        previous_width = line.chars().count();
    }
    let mut result: Vec<Diagnostic> = Vec::new();
    let mut stack: Vec<Option<String>> = Vec::new();
    let mut pending: Option<usize> = None;
    for line in &lines {
        let current_file = stack
            .iter()
            .rev()
            .find_map(Clone::clone)
            .unwrap_or_else(|| main.into());
        let header = if let Some(c) = located.captures(line) {
            Some((
                if &c[1] == "error" {
                    Severity::Error
                } else {
                    Severity::Warning
                },
                resolve_file(&c[2]).unwrap_or_else(|| c[2].to_owned()),
                c[3].parse().unwrap_or(0),
                c[4].to_owned(),
            ))
        } else if let Some(c) = native.captures(line) {
            Some((
                Severity::Error,
                resolve_file(&c[1]).unwrap_or_else(|| c[1].to_owned()),
                c[2].parse().unwrap_or(0),
                c[3].to_owned(),
            ))
        } else if let Some(message) = line.strip_prefix("! ") {
            Some((Severity::Error, current_file.clone(), 0, message.to_owned()))
        } else if let Some(c) = engine_error.captures(line) {
            Some((Severity::Error, current_file.clone(), 0, c[1].to_owned()))
        } else if let Some(c) = warning.captures(line) {
            Some((Severity::Warning, current_file.clone(), 1, c[1].to_owned()))
        } else if let Some(c) = boxes.captures(line) {
            Some((
                Severity::Info,
                current_file.clone(),
                c[2].parse().unwrap_or(1),
                line.to_owned(),
            ))
        } else {
            plain.captures(line).map(|c| {
                (
                    if &c[1] == "error" {
                        Severity::Error
                    } else {
                        Severity::Warning
                    },
                    current_file.clone(),
                    if &c[1] == "error" { 0 } else { 1 },
                    c[2].to_owned(),
                )
            })
        };
        if let Some((mut severity, file, mut number, mut message)) = header {
            message = message.trim().replace("/project/", "");
            if message.starts_with("Emergency stop") || message.starts_with("==> Fatal error") {
                // Missing-file errors are followed by Emergency stop at the
                // caller's true location. Keep that location on the real error.
                if let Some(index) = pending {
                    if number > 0 && result[index].line == 0 {
                        result[index].line = number;
                        result[index].file = file.clone();
                    }
                }
                if pending.is_some() || message.starts_with("==> Fatal error") {
                    continue;
                }
            }
            if message.starts_with("errors were issued by the TeX engine")
                || message.starts_with("warnings were issued by the TeX engine")
                || message == "Shell escape feature is not enabled."
            {
                continue;
            }
            if let Some(c) = input_line.captures(&message) {
                number = c[1].parse().unwrap_or(number);
                if severity != Severity::Error {
                    message = input_line
                        .replace(&message, "")
                        .trim_end_matches('.')
                        .into();
                }
            }
            if message.contains("Overfull ") || message.contains("Underfull ") {
                severity = Severity::Info;
            }
            pending = Some(result.len());
            result.push(Diagnostic {
                excerpt: (severity == Severity::Error).then(|| line.chars().take(1000).collect()),
                severity,
                file,
                line: number,
                message,
            });
            continue;
        }
        if let Some(c) = context.captures(line) {
            if let Some(index) = pending {
                let diagnostic = &mut result[index];
                if let Some(excerpt) = &mut diagnostic.excerpt {
                    if !excerpt.contains('\n') {
                        excerpt.push('\n');
                        excerpt.extend(line.chars().take(1000));
                    }
                }
                if !diagnostic.message.contains("ended by") {
                    diagnostic.line = c[1].parse().unwrap_or(diagnostic.line);
                }
                if diagnostic.message.contains("Undefined control sequence") {
                    if let Some(command) = commands.find_iter(&c[2]).last() {
                        diagnostic.message = format!("Undefined command {}", command.as_str());
                    }
                }
            }
            continue;
        }
        // Package warnings explicitly continue with `(package) ...`.
        if let Some(index) = pending {
            let d = &mut result[index];
            if let Some(c) = continuation
                .captures(line)
                .filter(|_| d.severity == Severity::Warning)
            {
                d.message.push(' ');
                d.message.push_str(c[1].trim());
                if let Some(c) = input_line.captures(&d.message) {
                    d.line = c[1].parse().unwrap_or(1);
                    d.message = input_line
                        .replace(&d.message, "")
                        .trim_end_matches('.')
                        .into();
                }
                continue;
            }
        }
        // Parentheses in diagnostic/help/source blocks are not input events.
        if line.starts_with('(')
            || line.starts_with(')')
            || line.starts_with('[')
            || line.starts_with(']')
            || line.contains("(./")
            || line.contains("(/")
        {
            for (offset, character) in line.char_indices() {
                match character {
                    '(' => stack.push(
                        file_open
                            .captures(&line[offset + 1..])
                            .and_then(|c| resolve_file(&c[1])),
                    ),
                    ')' => {
                        stack.pop();
                    }
                    _ => (),
                }
            }
        }
    }
    if result.iter().any(|d| {
        d.severity == Severity::Warning
            && (d.message.starts_with("Citation ") || d.message.starts_with("Reference "))
            && d.message.contains("undefined")
    }) {
        result.retain(|d| !d.message.starts_with("There were undefined references."));
    }
    result.sort();
    result.dedup_by(|a, b| {
        (&a.severity, &a.file, a.line, &a.message) == (&b.severity, &b.file, b.line, &b.message)
    });
    result
}

// TeX reports an unterminated argument/math group at EOF or \end{document}.
// The log identifies the failure; the submitted source identifies its opening.
pub(crate) fn locate_incomplete(
    diagnostics: &mut [Diagnostic],
    sources: &std::collections::BTreeMap<String, String>,
) {
    let mut braces = Vec::new();
    let mut math = Vec::new();
    for (file, source) in sources {
        let mut groups = Vec::new();
        let mut formula = Vec::new();
        let mut line = 1;
        let mut chars = source.chars().peekable();
        while let Some(ch) = chars.next() {
            match ch {
                '\n' => line += 1,
                '%' => {
                    for ch in chars.by_ref() {
                        if ch == '\n' {
                            line += 1;
                            break;
                        }
                    }
                }
                '\\' => match chars.peek().copied() {
                    Some('(' | '[') => {
                        let delimiter = chars.next().unwrap();
                        formula.push((delimiter, line));
                    }
                    Some(')' | ']') => {
                        chars.next();
                        formula.pop();
                    }
                    Some(c) if !c.is_alphabetic() => {
                        chars.next();
                    }
                    Some(_) => {
                        let mut command = String::new();
                        while chars.peek().is_some_and(|c| c.is_alphabetic()) {
                            command.push(chars.next().unwrap());
                        }
                        if command == "verb" {
                            if chars.peek() == Some(&'*') {
                                chars.next();
                            }
                            if let Some(delimiter) = chars.next() {
                                for ch in chars.by_ref() {
                                    if ch == '\n' {
                                        line += 1;
                                    }
                                    if ch == delimiter {
                                        break;
                                    }
                                }
                            }
                        } else if command == "begin" {
                            let mut ahead = chars.clone();
                            if ahead.next() == Some('{') {
                                let environment: String = ahead.take_while(|c| *c != '}').collect();
                                if ["verbatim", "verbatim*", "lstlisting", "minted", "comment"]
                                    .contains(&environment.as_str())
                                {
                                    let ending = format!("\\end{{{environment}}}");
                                    let mut matched = 0;
                                    for ch in chars.by_ref() {
                                        if ch == '\n' {
                                            line += 1;
                                        }
                                        if ch == ending.as_bytes()[matched] as char {
                                            matched += 1;
                                            if matched == ending.len() {
                                                break;
                                            }
                                        } else {
                                            matched = usize::from(ch == '\\');
                                        }
                                    }
                                }
                            }
                        }
                    }
                    _ => (),
                },
                '{' => groups.push(line),
                '}' => {
                    groups.pop();
                }
                '$' => {
                    let display = chars.peek() == Some(&'$');
                    if display {
                        chars.next();
                    }
                    let kind = if display { 'D' } else { '$' };
                    if formula.last().is_some_and(|(k, _)| *k == kind) {
                        formula.pop();
                    } else {
                        formula.push((kind, line));
                    }
                }
                _ => (),
            }
        }
        if let Some(line) = groups.first() {
            braces.push((file.clone(), *line));
        }
        if let Some((_, line)) = formula.first() {
            math.push((file.clone(), *line));
        }
    }
    let environment = Regex::new(r"\\begin\{([^}]+)\} on input line (\d+) ended by").unwrap();
    for diagnostic in diagnostics {
        if let Some(capture) = environment.captures(&diagnostic.message) {
            let number = capture[2].parse::<usize>().unwrap_or(1);
            let command = format!("\\begin{{{}}}", &capture[1]);
            let locations: Vec<_> = sources
                .iter()
                .filter(|(_, source)| {
                    source
                        .lines()
                        .nth(number.saturating_sub(1))
                        .is_some_and(|line| {
                            !line.trim_start().starts_with('%') && line.contains(&command)
                        })
                })
                .collect();
            if let Some((file, _)) = locations
                .iter()
                .find(|(file, _)| **file == diagnostic.file)
                .or_else(|| {
                    if locations.len() == 1 {
                        locations.first()
                    } else {
                        None
                    }
                })
            {
                diagnostic.file = (*file).clone();
                diagnostic.line = number as u32;
            }
        }
        let candidates = if diagnostic.message.contains("File ended while scanning")
            || diagnostic.message.contains("Paragraph ended before")
        {
            &braces
        } else if diagnostic.message.contains("Missing $ inserted")
            || diagnostic.message.contains("Display math should end")
        {
            &math
        } else {
            continue;
        };
        if let Some((file, line)) = candidates
            .iter()
            .find(|(file, _)| file == &diagnostic.file)
            .or_else(|| {
                if candidates.len() == 1 {
                    candidates.first()
                } else {
                    None
                }
            })
        {
            diagnostic.file = file.clone();
            diagnostic.line = *line;
        }
    }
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
    let cm_super =
        Regex::new(r"(?i)(?:font|mktexpk[^\r\n]*) ((?:ec|tc)[a-z]+[0-9]+)(?: at| not found|$)")
            .unwrap();
    for c in cm_super.captures_iter(text) {
        missing.insert(format!("{}.tfm", &c[1]));
    }
    let file_font =
        Regex::new(r"\(file ((?:(?:ec|tc)[a-z]+|l[abcdhl][bcdfiorstuvx][a-z]*)[0-9]+)\)").unwrap();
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
    use super::{missing_files, parse_diagnostics, Severity};
    #[test]
    fn pdftex_blocks_keep_wrapped_messages_context_and_nested_file_locations() {
        let files = vec!["main.tex".into(), "chapters/results.tex".into()];
        // Excerpts from native pdfTeX 2025 logs, including default 79-column
        // hard wrapping and the bang/context form used for missing inputs.
        for (log, file, line, message) in [
            ("(./main.tex\n(./chapters/results.tex\n./chapters/results.tex:161: Undefined control sequence.\nl.161 \\brokencommand\n)", "chapters/results.tex", 161, "Undefined command \\brokencommand"),
            ("(./main.tex\n(./chapters/results.tex\n! LaTeX Error: File `missing-chapter.tex' not found.\n\n./chapters/results.tex:161: Emergency stop.\n<read *>\nl.161 \\input{missing-chapter}\n!  ==> Fatal error occurred, no output PDF file produced!", "chapters/results.tex", 161, "LaTeX Error: File `missing-chapter.tex' not found."),
            ("(./main.tex\n./main.tex:4: LaTeX Error: \\begin{itemize} on input line 3 ended by \\end{docume\nnt}.\n\nl.4 \\end{document}", "main.tex", 3, "LaTeX Error: \\begin{itemize} on input line 3 ended by \\end{document}."),
            ("(./main.tex\nRunaway argument?\n{Unclosed \\end {document}\n! File ended while scanning use of \\@xdblarg.\n<inserted text>\n \\par\n<*> ./main.tex\n! Emergency stop.", "main.tex", 1, "File ended while scanning use of \\@xdblarg."),
        ] {
            let diagnostics = parse_diagnostics(log, "main.tex", &files);
            let errors: Vec<_> = diagnostics.iter().filter(|d| d.severity == Severity::Error).collect();
            assert_eq!(errors.len(), 1, "{log}: {diagnostics:?}");
            assert_eq!((&*errors[0].file, errors[0].line, &*errors[0].message), (file, line, message));
        }
        let diagnostics = parse_diagnostics("(./main.tex\n[14\n] (./chapters/results.tex\nLaTeX Warning: Citation `unknown' on page 1 undefined on input line 161.\nOverfull \\hbox (112.38803pt too wide) detected at line 162\n)", "main.tex", &files);
        assert_eq!(diagnostics.len(), 2);
        assert!(diagnostics
            .iter()
            .all(|d| d.severity != Severity::Error && d.file == "chapters/results.tex"));
        assert_eq!(diagnostics[0].line, 161);
        assert_eq!(diagnostics[1].line, 162);
    }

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
