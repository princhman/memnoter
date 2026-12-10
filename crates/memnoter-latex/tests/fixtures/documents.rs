pub const ARTICLE: &str =
    "\\documentclass{article}\n\\begin{document}\nA short article with $E=mc^2$.\n\\end{document}";
pub const SAMPLE: &str = include_str!("../../../../apps/shared-ui/src/lib/latex/sample/main.tex");
pub const CHAPTER: &str =
    include_str!("../../../../apps/shared-ui/src/lib/latex/sample/chapter.tex");
pub const REFERENCES: &[u8] = b"@article{research, author={Ada Lovelace}, title={A reproducible paper}, journal={Research Notes}, year={2026}, volume={1}, pages={1--30}}";
pub const IMAGE: &[u8] = include_bytes!("figure.png");
pub const BEAMER: &str = r"\documentclass{beamer}
\usetheme{Madrid}
\usepackage{graphicx}
\title{Research notes}
\begin{document}
\begin{frame}\titlepage\end{frame}
\begin{frame}{Model}\begin{itemize}\item Durable operations\item Offline retrieval\end{itemize}\[R(t,S)=e^{-t/S}\]\end{frame}
\begin{frame}{Figure}\includegraphics[width=3cm]{figure.png}\end{frame}
\end{document}";

pub fn paper() -> String {
    let mut text = String::from(
        r"\documentclass[10pt]{article}
\usepackage[a4paper,margin=24mm]{geometry}
\usepackage{amsmath,graphicx,booktabs,hyperref}
\begin{document}
",
    );
    for page in 1..=29 {
        text.push_str(&format!(
            "\\section{{Research model {page}}}\\label{{sec:{page}}}\n"
        ));
        for _ in 0..4 {
            text.push_str("A local operation is acknowledged after its record is durable. A disconnected replica continues accepting edits independently of network delivery. We distinguish durability, convergence, and responsiveness and replay the same operation history under reordered delivery. The evaluation preserves authorship and context while making retrieval easy to schedule.\n\n");
        }
        text.push_str(r"\begin{equation}R(t,S)=\exp(-t/S),\quad S_{n+1}=S_n(1+\alpha(1-R_n))\end{equation}
\noindent\includegraphics[width=15mm]{figure.png}
\begin{center}\begin{tabular}{lrr}\toprule Trace & Replicas & Operations\\\midrule Offline & 3 & 1200\\Concurrent & 5 & 2400\\\bottomrule\end{tabular}\end{center}
The method follows the reproducible evaluation in \cite{research}; see Section~\ref{sec:1}.
\clearpage
");
    }
    text.push_str("\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}");
    text
}
