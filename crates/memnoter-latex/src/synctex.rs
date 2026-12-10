use crate::validate_name;
use anyhow::{bail, Result};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, io::Read};
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SyncPoint {
    pub page: u32,
    pub rect: [f64; 4],
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SourceLocation {
    pub file: String,
    pub line: u32,
}
struct Record {
    source: SourceLocation,
    point: SyncPoint,
}
pub struct SyncTex {
    records: Vec<Record>,
    files: BTreeMap<String, BTreeMap<u32, Vec<usize>>>,
    pages: BTreeMap<u32, Vec<usize>>,
}
impl SyncTex {
    pub fn parse_gzip(bytes: &[u8], files: &[String]) -> Result<Self> {
        let mut text = String::new();
        GzDecoder::new(bytes)
            .take(64 * 1024 * 1024 + 1)
            .read_to_string(&mut text)?;
        if text.len() > 64 * 1024 * 1024 {
            bail!("SyncTeX exceeds limit");
        }
        Self::parse(&text, files)
    }
    pub fn parse(text: &str, allowed: &[String]) -> Result<Self> {
        if !text.starts_with("SyncTeX Version:1") {
            bail!("Unsupported SyncTeX version");
        }
        let mut result = Self {
            records: Vec::new(),
            files: BTreeMap::new(),
            pages: BTreeMap::new(),
        };
        let mut inputs = BTreeMap::new();
        let mut page = 0;
        let mut unit = 1.0;
        let mut mag = 1000.0;
        let mut x_offset = 0.0;
        let mut y_offset = 0.0;
        for line in text.lines() {
            if let Some(value) = line.strip_prefix("Input:") {
                if let Some((id, path)) = value.split_once(':') {
                    let path = path
                        .strip_prefix("/project/")
                        .or_else(|| path.strip_prefix("./"))
                        .unwrap_or(path);
                    if validate_name(path).is_ok() && allowed.iter().any(|f| f == path) {
                        inputs.insert(id.to_string(), path.to_string());
                    }
                }
                continue;
            }
            if let Some(v) = line.strip_prefix("Unit:") {
                unit = v.parse()?;
                continue;
            }
            if let Some(v) = line.strip_prefix("Magnification:") {
                mag = v.parse()?;
                continue;
            }
            if let Some(v) = line.strip_prefix("X Offset:") {
                x_offset = v.parse()?;
                continue;
            }
            if let Some(v) = line.strip_prefix("Y Offset:") {
                y_offset = v.parse()?;
                continue;
            }
            if let Some(v) = line.strip_prefix('{') {
                page = v.parse().unwrap_or(0);
                continue;
            }
            if line.starts_with('}') {
                page = 0;
                continue;
            }
            if page == 0 || !line.starts_with('(') {
                continue;
            }
            let numbers: Vec<_> = line[1..].split([':', ',']).collect();
            if numbers.len() < 7 {
                continue;
            }
            let Some(file) = inputs.get(numbers[0]) else {
                continue;
            };
            let source_line = numbers[1].parse()?;
            let values: Vec<f64> = numbers[2..7]
                .iter()
                .map(|s| s.parse())
                .collect::<std::result::Result<_, _>>()?;
            let scale = unit * mag / 1000.0 / 65781.76;
            let rect = [
                (values[0] + x_offset) * scale,
                (values[1] - values[3] + y_offset) * scale,
                values[2].abs() * scale,
                (values[3] + values[4]).abs() * scale,
            ];
            if !rect.iter().all(|v| v.is_finite()) {
                continue;
            }
            let index = result.records.len();
            result
                .files
                .entry(file.clone())
                .or_default()
                .entry(source_line)
                .or_default()
                .push(index);
            result.pages.entry(page).or_default().push(index);
            result.records.push(Record {
                source: SourceLocation {
                    file: file.clone(),
                    line: source_line,
                },
                point: SyncPoint { page, rect },
            });
        }
        Ok(result)
    }
    pub fn forward(&self, file: &str, line: u32) -> Option<SyncPoint> {
        let lines = self.files.get(file)?;
        let before = lines.range(..=line).next_back();
        let after = lines.range(line..).next();
        let (_, indices) = [before, after]
            .into_iter()
            .flatten()
            .min_by_key(|(l, _)| l.abs_diff(line))?;
        Some(self.records[*indices.first()?].point.clone())
    }
    pub fn inverse(&self, page: u32, x: f64, y: f64) -> Option<SourceLocation> {
        if !x.is_finite() || !y.is_finite() {
            return None;
        }
        let index = self.pages.get(&page)?.iter().min_by(|a, b| {
            distance(&self.records[**a].point.rect, x, y).total_cmp(&distance(
                &self.records[**b].point.rect,
                x,
                y,
            ))
        })?;
        Some(self.records[*index].source.clone())
    }
}
fn distance(r: &[f64; 4], x: f64, y: f64) -> f64 {
    let dx = (r[0] - x).max(0.0).max(x - r[0] - r[2]);
    let dy = (r[1] - y).max(0.0).max(y - r[1] - r[3]);
    dx * dx + dy * dy
}
