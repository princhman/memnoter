# memnoter-latex

A Tauri-independent service for native TeX Live command-line programs. Memnoter
downloads the programs separately on first use. No TeX engine or runtime tree is
included in the app installer or linked into the app.

`manifest.json` pins the frozen TeX Live 2025 final repository, with archive
revisions, sizes, SHA-512 digests, dependencies and font maps. Utah and Chemnitz
serve the same snapshot. `file-index.json.gz` maps runtime filenames to packages.
Regenerate both with `python3 tools/pin-texlive.py <texlive.tlpdb>` from this
crate's directory. Downloads run in parallel. Verified archives survive an
interruption, and extracted trees replace the previous generation after setup.
Archive links are ignored. Traversal and special entries are rejected.

The starter includes pdfTeX, XeTeX, xdvipdfmx and BibTeX, standard classes,
Beamer, KOMA, memoir, IEEEtran, AMS fonts and mathematics, PGF/TikZ, pgfplots,
Babel language support, biblatex, listings, microtype, siunitx and Latin Modern.
CM-Super is downloaded when EC/T1 Computer Modern needs scalable fonts.
Missing files resolve through the pinned package index, including dependencies.
Compilation retries at most eight package-resolution rounds.

`Compiler` accepts project-relative filenames and content hashes. New blobs
arrive through `put_blob`. Every compile uses a fresh byte-only snapshot, an
isolated output directory and a clean environment. Linux requires bubblewrap.
macOS requires sandbox-exec. Compilation fails closed on other platforms until
a native sandbox exists. Shell escape and automatic helper execution are
disabled. The app launches BibTeX and xdvipdfmx as separate sandboxed children.
Biber and LuaLaTeX are unsupported.

pdfLaTeX is the default. A TeX engine directive or a package that requires XeTeX
selects XeLaTeX. The preview uses one pass with retained auxiliaries. The settled
result runs BibTeX when needed and converges within four TeX passes. Successful
projects can build a local preamble format in the background. Formats are scoped
to a project and validated against the preamble and dump dependencies. acmart and
hyperxmp bypass this cache. Nested main files currently bypass the preamble cache.

New requests cancel previous work. Child processes are reaped before the next
request runs. Output files are limited to 100 MB, intermediates to 500 MB, and
Linux engine address space to 2 GB. Project and blob caches each have a 500 MB
budget. Downloads and child processes support cancellation and deadlines.

Run `CARGO_BUILD_JOBS=4 cargo test -p memnoter-latex`. Set
`MEMNOTER_LATEX_TREE` to an installed native tree to run real-engine cases.
Set `MEMNOTER_LATEX_ARCHIVES` to its sibling `archives` directory for the local
archive-server integrity and resume test. Resource-dependent cases print a skip
reason when their inputs are absent.

For an explicit first-use check, run
`CARGO_BUILD_JOBS=4 cargo run -p memnoter-latex --example first_use -- <data-dir>`.
An optional second argument selects a single-file source.
