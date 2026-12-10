use crate::Cancellation;
use anyhow::{bail, Result};
use std::{sync::LazyLock, time::Duration};
static RUNTIME: LazyLock<tokio::runtime::Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("LaTeX download runtime")
});
static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .expect("LaTeX HTTP client")
});

/// Keep the synchronous service API while dropping the entire HTTP future on
/// cancellation, including when DNS, headers or the next body chunk stalls.
pub(crate) fn download(
    url: &str,
    range: Option<(u64, u64)>,
    limit: u64,
    cancel: &Cancellation,
    progress: &(dyn Fn(u64, u64) + Sync),
) -> Result<Vec<u8>> {
    cancel.check()?;
    RUNTIME.block_on(async {
        let fetch = async {
            let mut request = CLIENT
                .get(url)
                .timeout(cancel.timeout(Duration::from_secs(30)));
            if let Some((start, end)) = range {
                request = request.header("Range", format!("bytes={start}-{}", end - 1));
            }
            let mut response = request.send().await?.error_for_status()?;
            if let Some((start, end)) = range {
                if response.status() != reqwest::StatusCode::PARTIAL_CONTENT
                    || response
                        .headers()
                        .get("content-range")
                        .and_then(|v| v.to_str().ok())
                        .is_none_or(|v| !v.starts_with(&format!("bytes {start}-{}/", end - 1)))
                {
                    bail!("Bundle server did not honor byte range");
                }
            }
            let total = response.content_length().unwrap_or(0);
            let mut data = Vec::new();
            while let Some(chunk) = response.chunk().await? {
                cancel.check()?;
                if data.len() as u64 + chunk.len() as u64 > limit {
                    bail!("Download exceeds size limit");
                }
                data.extend_from_slice(&chunk);
                progress(chunk.len() as u64, total);
            }
            if let Some((start, end)) = range {
                if data.len() as u64 != end - start {
                    bail!("Truncated range response");
                }
            }
            Ok(data)
        };
        tokio::pin!(fetch);
        loop {
            tokio::select! {
                result = &mut fetch => return result,
                _ = tokio::time::sleep(Duration::from_millis(25)) => cancel.check()?,
            }
        }
    })
}

pub(crate) fn content_length(url: &str, cancel: &Cancellation) -> Result<u64> {
    cancel.check()?;
    RUNTIME.block_on(async {
        let fetch = async {
            let response = CLIENT
                .head(url)
                .timeout(cancel.timeout(Duration::from_secs(30)))
                .send()
                .await?
                .error_for_status()?;
            response
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<u64>().ok())
                .filter(|size| *size > 0)
                .ok_or_else(|| anyhow::anyhow!("Download size unavailable"))
        };
        tokio::pin!(fetch);
        loop {
            tokio::select! {
                result = &mut fetch => return result,
                _ = tokio::time::sleep(Duration::from_millis(25)) => cancel.check()?,
            }
        }
    })
}
