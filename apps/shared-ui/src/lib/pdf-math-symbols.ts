/** Characters that PDF maths fonts produce, as the TeX that draws them. */
const table = (source: string) => new Map(source.trim().split(/\s+/).map(pair => {
  const [char, tex] = pair.split("=", 2);
  return [char, tex] as const;
}));

export const MATH_SYMBOLS = table(String.raw`
α=\alpha β=\beta γ=\gamma δ=\delta ε=\varepsilon ϵ=\epsilon ζ=\zeta η=\eta θ=\theta ϑ=\vartheta ι=\iota κ=\kappa
λ=\lambda μ=\mu µ=\mu ν=\nu ξ=\xi π=\pi ϖ=\varpi ρ=\rho ϱ=\varrho σ=\sigma ς=\varsigma τ=\tau υ=\upsilon φ=\varphi
ϕ=\phi χ=\chi ψ=\psi ω=\omega Γ=\Gamma Δ=\Delta ∆=\Delta Θ=\Theta Λ=\Lambda Ξ=\Xi Π=\Pi Σ=\Sigma Υ=\Upsilon Φ=\Phi
Ψ=\Psi Ω=\Omega Ω=\Omega ı=\imath ȷ=\jmath ℓ=\ell ℏ=\hbar ℘=\wp ℜ=\Re ℑ=\Im ∂=\partial ∇=\nabla ∞=\infty ∅=\emptyset
ℵ=\aleph ∀=\forall ∃=\exists ∄=\nexists ¬=\neg ⊤=\top ⊥=\bot ∠=\angle △=\triangle □=\square ◇=\diamond ⋆=\star
−=- –=- ∓=\mp ±=\pm ×=\times ÷=\div ∗=* ∘=\circ ◦=\circ ∙=\bullet ⊕=\oplus ⊖=\ominus
⊗=\otimes ⊘=\oslash ⊙=\odot ∧=\wedge ∨=\vee ∩=\cap ∪=\cup ⊎=\uplus ⊓=\sqcap ⊔=\sqcup ∖=\setminus †=\dagger ‡=\ddagger
≤=\leq ≥=\geq ⩽=\leqslant ⩾=\geqslant ≪=\ll ≫=\gg ≠=\neq ≡=\equiv ≈=\approx ≃=\simeq ≅=\cong ∼=\sim ≍=\asymp ≐=\doteq
∝=\propto ≺=\prec ≻=\succ ⪯=\preceq ⪰=\succeq ≲=\lesssim ≳=\gtrsim ⊂=\subset ⊃=\supset ⊆=\subseteq ⊇=\supseteq
⊊=\subsetneq ⊏=\sqsubset ⊑=\sqsubseteq ⊒=\sqsupseteq ∈=\in ∋=\ni ∉=\notin ⊢=\vdash ⊣=\dashv ⊨=\models ≜=\triangleq
≔=\coloneqq ∣=\mid ∥=\parallel ←=\leftarrow →=\to ↔=\leftrightarrow ⇐=\Leftarrow ⇒=\Rightarrow ⇔=\Leftrightarrow
↦=\mapsto ⟵=\longleftarrow ⟶=\longrightarrow ⟷=\longleftrightarrow ⟸=\Longleftarrow ⟹=\Longrightarrow ⟺=\iff
↪=\hookrightarrow ↩=\hookleftarrow ↑=\uparrow ↓=\downarrow ⇑=\Uparrow ⇓=\Downarrow ⇀=\rightharpoonup ⇌=\rightleftharpoons
∴=\therefore ∵=\because …=\dots ⋯=\cdots ⋮=\vdots ⋱=\ddots ′=\prime ♯=\sharp ♭=\flat ♮=\natural ℂ=\mathbb{C}
ℝ=\mathbb{R} ℕ=\mathbb{N} ℤ=\mathbb{Z} ℚ=\mathbb{Q} ℙ=\mathbb{P} ℍ=\mathbb{H} 𝟙=\mathbb{1}
{=\{ }=\} %=\% #=\# &=\& $=\$ _=\_ ⌊=\lfloor ⌋=\rfloor ⌈=\lceil ⌉=\rceil ⟨=\langle ⟩=\rangle 〈=\langle 〉=\rangle
〈=\langle 〉=\rangle ‖=\|
`);
MATH_SYMBOLS.set("·", "\\cdot").set("⋅", "\\cdot").set("•", "\\bullet"); // lint-allow: middle-dot

export const BIG_OPERATORS = table(String.raw`
∑=\sum ∏=\prod ∐=\coprod ∫=\int ∬=\iint ∭=\iiint ∮=\oint ⋃=\bigcup ⋂=\bigcap ⋁=\bigvee ⋀=\bigwedge ⨁=\bigoplus
⨂=\bigotimes ⨀=\bigodot ⨄=\biguplus ⨆=\bigsqcup
`);

export const ACCENTS = table(String.raw`
^=\hat ˆ=\hat ̂=\hat ~=\tilde ˜=\tilde ̃=\tilde ¯=\bar ˉ=\bar ̄=\bar ˙=\dot ̇=\dot ¨=\ddot ̈=\ddot ⃗=\vec ˇ=\check ̌=\check ˘=\breve ̆=\breve
`);

/** Function names with their own command. Others are written with \operatorname. */
export const FUNCTIONS = new Set(("arccos arcsin arctan arg cos cosh cot coth csc deg det dim exp gcd hom inf ker lg lim liminf limsup ln log max min " +
  "Pr sec sin sinh sup tan tanh").split(" "));

/** Names that belong to a formula even when a space, not a bracket, follows. */
export const OPERATOR_NAMES = new Set([...FUNCTIONS, "argmax", "argmin", "softmax", "sigmoid", "diag", "tr", "rank", "sgn", "sign", "Var", "Cov", "span", "mod"]);

/** Bracket pieces that TeX stacks into tall delimiters, by the delimiter they build. */
export const BRACKET_PIECES = new Map<string, string>();
for (const [pieces, delimiter] of [
  ["⎛⎜⎝\uF8EB\uF8EC\uF8ED", "("], ["⎞⎟⎠\uF8F6\uF8F7\uF8F8", ")"], ["⎡⎢⎣\uF8EE\uF8EF\uF8F0", "["], ["⎤⎥⎦\uF8F9\uF8FA\uF8FB", "]"],
  ["⎧⎨⎩\uF8F1\uF8F2\uF8F3", "{"], ["⎫⎬⎭\uF8FC\uF8FD\uF8FE", "}"],
] as const) for (const piece of pieces) BRACKET_PIECES.set(piece, delimiter);

export const OPENERS = new Map([["(", ")"], ["[", "]"], ["{", "}"], ["⌊", "⌋"], ["⌈", "⌉"], ["⟨", "⟩"]]);
export const CLOSERS = new Set(OPENERS.values());
/** Signs with a statement on each side. */
export const COMPARISONS = new Set("=<>≤≥⩽⩾≪≫≠≡≈≃≅∼∝≺≻≲≳⊂⊃⊆⊇∈∋∉→←↔⇒⇐⇔↦⟶⟹⟺≜≔");
export const RELATIONS = new Set([...COMPARISONS, ..."+−±∓×÷\u00B7⋅∗∪∩∧∨⊕⊗⊙∘:/|∣∥"]); // lint-allow: middle-dot
/** The TeX of those signs, to line up the rows of an equation. */
export const COMPARISON_TEX = new Set([...COMPARISONS].map(char => MATH_SYMBOLS.get(char) ?? char));

// Classic TeX fonts often embed no Unicode names for some glyphs, and pdf.js then hands over the raw character code.
const raw = (first: number, chars: string) => [...chars].map((char, index) => [first + index, char] as const);
const SYMBOL_CODES = new Map([
  ...raw(0x00, "−\u00B7×∗÷◇±∓⊕⊖⊗⊘⊙○∘•≍≡⊆⊇≤≥⪯⪰∼≈⊂⊃≪≫≺≻←→↑↓↔↗↘≃⇐⇒⇑⇓⇔↖↙∝′∞∈∋△▽\u0338\uFFFD∀∃¬∅ℜℑ⊤⊥ℵ"), // lint-allow: middle-dot
  ...raw(0x5B, "∪∩⊎∧∨⊢⊣⌊⌋⌈⌉{}⟨⟩∣∥↕⇕\\≀√∐∇∫⊔⊓⊑⊒§†‡¶"),
]);
const LETTER_CODES = new Map([
  ...raw(0x00, "ΓΔΘΛΞΠΣΥΦΨΩαβγδϵζηθικλμνξπρστυϕχψωεϑϖϱςφ"), ...raw(0x3F, "⋆∂"), ...raw(0x5B, "♭♮♯"), [0x60, "ℓ"], [0x7B, "ı"], [0x7C, "ȷ"], [0x7D, "℘"], [0x7E, "⃗"],
]);
const EXTENSION_CODES = new Map([
  ...raw(0x00, "()[]⌊⌋⌈⌉{}⟨⟩∣∥/\\()()[]⌊⌋⌈⌉{}⟨⟩/\\"), ...raw(0x30, "⎛⎞⎡⎤⎣⎦⎢⎥⎧⎫⎩⎭⎨⎬⎪"), ...raw(0x40, "⎝⎠⎜⎟⟨⟩⨆⨆∮∮⨀⨀⨁⨁⨂⨂∑∏∫⋃⋂⨄⋀⋁∑∏∫⋃⋂⨄⋀⋁∐∐^^^~~~"),
  ...raw(0x70, "√√√√"),
]);

const AMS_CODES = new Map([[0x03, "□"], [0x26, "≳"], [0x2C, "≜"], [0x2E, "≲"], [0x36, "⩽"], [0x3E, "⩾"]]);

/** The character a glyph really shows, for fonts whose codes are not Unicode. Null when that is unknown. */
export function decodeMathGlyph(char: string, font: string): string | null {
  const code = char.codePointAt(0)!;
  // Old names for the two epsilons that pdf.js maps to a Latin letter.
  if (char === "ǫ") return "ϵ";
  // The upright names of TeX's maths italic: "phi" is the open one.
  if (char === "φ" && /^CMMI/.test(font)) return "ϕ";
  if (code >= 0x7F) return char;
  if (/^CMB?SY/.test(font)) return /[A-Z{}|*]/.test(char) ? char : SYMBOL_CODES.get(code) ?? null;
  if (/^CMMI/.test(font)) return /[A-Za-z0-9.,<>/]/.test(char) ? char : LETTER_CODES.get(code) ?? null;
  if (/^CMEX/.test(font)) return /[()[\]{}|/\\^~]/.test(char) ? char : EXTENSION_CODES.get(code) ?? null;
  if (/^MS[AB]M/.test(font)) return /[A-Z]/.test(char) ? char : font.startsWith("MSAM") ? AMS_CODES.get(code) ?? null : null;
  return code < 0x20 ? null : char;
}

export const MATH_FONT = /^(?:CMMI|CMSY|CMEX|CMMIB|CMBSY|MSAM|MSBM|EUFM|EUSM|RSFS|KaTeX_|MathJax_|MJX|MTMI|MTSY|MTEX|(?:rn?)?tx(?:b?mi|b?sy|b?ex)|px(?:mi|sy|ex)|NewTXMI|NewPXMI|BBOLD|DSROM|esint|stmary|wasy|Symbol)|Math/i;
/** Computer Modern text fonts, which formulas also use for digits, vectors and function names. */
export const TEX_TEXT_FONT = /^(?:CMR|CMBX|CMSS|CMTI|LMRoman|LMSans|SFRM|SFBX)/;
/** Upright letters: words and names, unlike the variables of a maths italic. */
export const isUpright = (font: string) => !MATH_FONT.test(font) || /KaTeX_(?!Math|Cal|Fraktur|Script|AMS|Size)|MathJax_(?:Main|SansSerif|Typewriter)|CambriaMath|LatinModern-?Math|STIX|XITS|Asana/i.test(font);

// The oldest WebKit we support lacks at() and findLast().
export const lastOf = <T>(list: readonly T[]) => list[list.length - 1] as T | undefined;
export function findLastIndex<T>(list: readonly T[], accepts: (item: T) => boolean): number {
  let index = list.length - 1;
  while (index >= 0 && !accepts(list[index])) index--;
  return index;
}
export const findLast = <T>(list: readonly T[], accepts: (item: T) => boolean): T | undefined => list[findLastIndex(list, accepts)];
