# memnoter-latex

A Tauri-independent service for the official Tectonic 0.16.0 CLI. The engine
is downloaded from GitHub into app data after archive SHA-256 verification. No
engine code, executable, or support files are linked or included in Memnoter.
`manifest.json` lists the observed bootstrap resources with their sizes and
SHA-256 digests; the service obtains those resources directly from the public
Tectonic bundle and builds a local ZIP. The bootstrap covers the CM, AMS, LaTeX symbol, Latin Modern and URW font
families, standard classes, PGF/TikZ, AMS, Beamer, KOMA, BibLaTeX/BibTeX, Babel,
siunitx and listings resources. Optional Libertine and Source Serif faces remain
on demand. Missing resources are fetched in batches, with at most eight retries. The upstream bundle
index supplies offsets and sizes, but no digests for additional packages.

`Compiler` accepts project-relative file names and content hashes. Upload new
byte blobs with `put_blob`; `missing_blobs` handles cache eviction. Each compile
uses a fresh snapshot, read-only project working directory, isolated output and sanitized
environment. Linux uses bubblewrap and macOS uses sandbox-exec. A missing or
broken sandbox makes compilation unavailable, including on Windows until a
Windows sandbox is implemented. No caller can opt into unsandboxed execution.

Compiles are serialized, and a new request cancels the previous request. The
preview callback receives the first pass; the return value contains the final
pass when references require one. SyncTeX maps update with each preview. The
service keeps up to 500 MB of project intermediates in LRU order and separately
bounds its blob cache. PDFs are limited to 100 MB; Linux engine address space
is limited to 2 GB. Download cancellation drops outstanding HTTP requests, including stalled
headers and body reads.

Run unit tests with `CARGO_BUILD_JOBS=4 cargo test -p memnoter-latex`. To include
the real engine, security, cancellation, offline compilation and range hydration
checks, set `MEMNOTER_LATEX_ENGINE` to the external executable and
`MEMNOTER_LATEX_BUNDLE` to an existing bootstrap ZIP. These checks print a skip
reason when those resources are absent. They never download an engine implicitly.

For an explicit first-use download and compile smoke check, run
`CARGO_BUILD_JOBS=4 cargo run -p memnoter-latex --example first_use -- <new-data-dir>`.
An optional second argument selects a single-file TeX source.
