use crate::{db_err, CommandResult};
use serde::Deserialize;
use std::fmt::Write;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(super) enum Segment {
    Text {
        text: String,
        #[serde(default)]
        marks: Vec<String>,
    },
    Math {
        tex: String,
        #[serde(default)]
        display: bool,
    },
    Image {
        #[serde(rename = "fileId")]
        file_id: String,
        #[serde(default)]
        alt: String,
    },
    Break,
    Cloze {
        children: Vec<Self>,
    },
    Blank,
    Hidden {
        children: Vec<Self>,
    },
    Block {
        children: Vec<Self>,
        depth: Option<u8>,
        marker: Option<serde_json::Value>,
        #[serde(default, rename = "revealStep")]
        reveal_step: bool,
    },
}

pub(super) fn read(value: &str) -> CommandResult<Vec<Segment>> {
    serde_json::from_str(value).map_err(db_err)
}

pub(super) fn escape(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    for ch in text.chars() {
        result.push_str(match ch {
            '&' => "&amp;",
            '<' => "&lt;",
            '>' => "&gt;",
            '"' => "&quot;",
            '{' => "&#123;",
            '}' => "&#125;",
            ':' => "&#58;",
            '\x1f' => "&#31;",
            '\0' | '\u{2063}' => "",
            _ => {
                result.push(ch);
                continue;
            }
        });
    }
    result
}

pub(super) type MediaRef<'a> = dyn FnMut(&str) -> CommandResult<Option<String>> + 'a;

struct Cloze<'a> {
    numbers: &'a [Option<u16>],
    answers: std::slice::Iter<'a, &'a [Segment]>,
    index: usize,
}

impl Cloze<'_> {
    fn next(&mut self) -> Option<u16> {
        let number = self.numbers.get(self.index).copied().flatten();
        self.index += 1;
        number
    }
}

fn media_alt(alt: &str) -> &str {
    alt.strip_prefix("memnoter-cloze-back:").unwrap_or(alt)
}

fn audio_name(alt: &str) -> Option<&str> {
    media_alt(alt)
        .strip_prefix("memnoter-audio:")?
        .split_once(':')
        .map(|(_, name)| name)
}

fn marker(marker: Option<&serde_json::Value>) -> String {
    match marker {
        Some(value) if value.is_number() => format!("{value}. "),
        Some(value) if value == "bullet" => "- ".into(),
        _ => String::new(),
    }
}

pub(super) fn plain(value: &str) -> CommandResult<String> {
    fn append(out: &mut String, segments: &[Segment]) {
        for segment in segments {
            match segment {
                Segment::Text { text, .. } => out.push_str(&text.replace('\u{2063}', "")),
                Segment::Math { tex, .. } => out.push_str(tex),
                Segment::Image { alt, .. } => {
                    let _ = write!(
                        out,
                        "[{}]",
                        match audio_name(alt) {
                            Some("") => "Audio".into(),
                            Some(name) => format!("Audio: {name}"),
                            None if media_alt(alt).trim().is_empty() => "Image".into(),
                            None => format!("Image: {}", media_alt(alt)),
                        }
                    );
                }
                Segment::Break => out.push('\n'),
                Segment::Blank => out.push_str("[…]"),
                Segment::Hidden { children } | Segment::Cloze { children } => append(out, children),
                Segment::Block {
                    children,
                    marker: label,
                    depth,
                    ..
                } => {
                    if !out.is_empty() && !out.ends_with('\n') {
                        out.push('\n');
                    }
                    for _ in 0..depth.unwrap_or(0).min(32) {
                        out.push_str("  ");
                    }
                    out.push_str(&marker(label.as_ref()));
                    append(out, children);
                    out.push('\n');
                }
            }
        }
    }
    let mut text = String::new();
    append(&mut text, &read(value)?);
    Ok(text.trim_end_matches('\n').into())
}

fn append_html(
    out: &mut String,
    segments: &[Segment],
    media: &mut MediaRef<'_>,
    mut cloze: Option<&mut Cloze<'_>>,
) -> CommandResult<()> {
    for segment in segments {
        match segment {
            Segment::Text { text, marks } => {
                let mut body = escape(text);
                for mark in marks {
                    let tag = match mark.as_str() {
                        "bold" => "strong",
                        "italic" => "em",
                        "underline" => "u",
                        "strike" => "s",
                        "code" => "code",
                        "highlight" => "mark",
                        _ => continue,
                    };
                    body = format!("<{tag}>{body}</{tag}>");
                }
                out.push_str(&body);
            }
            Segment::Math { tex, display } => {
                let (open, close) = if *display {
                    ("\\[", "\\]")
                } else {
                    ("\\(", "\\)")
                };
                let _ = write!(out, "{open}{}{close}", escape(tex));
            }
            Segment::Image { file_id, alt } => {
                if let Some(name) = media(file_id)? {
                    if audio_name(alt).is_some() {
                        let _ = write!(out, "[sound:{name}]");
                    } else {
                        let _ = write!(
                            out,
                            "<img src=\"{name}\" alt=\"{}\">",
                            escape(media_alt(alt))
                        );
                    }
                } else {
                    out.push_str(if audio_name(alt).is_some() {
                        "[Audio unavailable]"
                    } else {
                        "[Image unavailable]"
                    });
                }
            }
            Segment::Break => out.push_str("<br>"),
            Segment::Cloze { children } => append_html(out, children, media, None)?,
            Segment::Hidden { children } => {
                let number = cloze.as_deref_mut().and_then(Cloze::next);
                append_blank(out, children, number, media)?;
            }
            Segment::Blank => {
                if let Some(cloze) = cloze.as_deref_mut() {
                    let number = cloze.next();
                    append_blank(
                        out,
                        cloze.answers.next().copied().unwrap_or(&[]),
                        number,
                        media,
                    )?;
                } else {
                    out.push_str("[…]");
                }
            }
            Segment::Block {
                children,
                marker: label,
                depth,
                ..
            } => {
                let _ = write!(
                    out,
                    "<div style=\"margin-left:{}em\">{}",
                    depth.unwrap_or(0).min(32),
                    marker(label.as_ref())
                );
                append_html(out, children, media, cloze.as_deref_mut())?;
                out.push_str("</div>");
            }
        }
    }
    Ok(())
}

fn append_blank(
    out: &mut String,
    children: &[Segment],
    number: Option<u16>,
    media: &mut MediaRef<'_>,
) -> CommandResult<()> {
    if let Some(number) = number {
        let _ = write!(out, "{{{{c{number}::");
        append_html(out, children, media, None)?;
        out.push_str("}}");
    } else {
        append_html(out, children, media, None)?;
    }
    Ok(())
}

pub(super) fn html(segments: &[Segment], media: &mut MediaRef<'_>) -> CommandResult<String> {
    let mut out = String::new();
    append_html(&mut out, segments, media, None)?;
    Ok(out)
}

/// What a revealed face says, one entry per character or object, so siblings can
/// be compared however their own answers split the text into segments.
pub(super) fn content(segments: &[Segment], output: &mut Vec<String>) {
    for segment in segments {
        match segment {
            Segment::Text { text, marks } => {
                output.extend(text.chars().map(|ch| format!("{ch}{marks:?}")));
            }
            Segment::Cloze { children } | Segment::Hidden { children } => content(children, output),
            Segment::Block {
                children,
                depth,
                marker,
                ..
            } => {
                output.push(format!("block {depth:?} {marker:?}"));
                content(children, output);
                output.push("end".into());
            }
            Segment::Math { tex, display } => output.push(format!("math {display} {tex}")),
            Segment::Image { file_id, alt } => output.push(format!("image {file_id} {alt}")),
            Segment::Break => output.push("break".into()),
            Segment::Blank => output.push("blank".into()),
        }
    }
}

pub(super) fn holes(segments: &[Segment], output: &mut Vec<bool>) {
    for segment in segments {
        match segment {
            Segment::Blank => output.push(true),
            Segment::Hidden { .. } => output.push(false),
            Segment::Block { children, .. } => holes(children, output),
            _ => {}
        }
    }
}

fn back_parts<'a>(
    segments: &'a [Segment],
    answers: &mut Vec<&'a [Segment]>,
    extra: &mut Vec<&'a Segment>,
) {
    for segment in segments {
        match segment {
            Segment::Cloze { children } => answers.push(children),
            Segment::Block { children, .. } => back_parts(children, answers, extra),
            Segment::Image { alt, .. } if alt.starts_with("memnoter-cloze-back:") => {
                extra.push(segment)
            }
            _ => {}
        }
    }
}

pub(super) fn cloze_html(
    front: &[Segment],
    back: &[Segment],
    numbers: &[Option<u16>],
    media: &mut MediaRef<'_>,
) -> CommandResult<Option<(String, String)>> {
    let (mut answers, mut extra) = (Vec::new(), Vec::new());
    back_parts(back, &mut answers, &mut extra);
    let mut targets = Vec::new();
    holes(front, &mut targets);
    if answers.len() != targets.iter().filter(|&&target| target).count() || answers.is_empty() {
        return Ok(None);
    }
    let mut out = String::new();
    append_html(
        &mut out,
        front,
        media,
        Some(&mut Cloze {
            numbers,
            answers: answers.iter(),
            index: 0,
        }),
    )?;
    let mut extras = String::new();
    for segment in extra {
        append_html(&mut extras, std::slice::from_ref(segment), media, None)?;
    }
    Ok(Some((out, extras)))
}

pub(super) fn list(segments: &[Segment]) -> bool {
    segments.iter().any(|segment| {
        matches!(
            segment,
            Segment::Block {
                reveal_step: true,
                ..
            }
        )
    })
}
