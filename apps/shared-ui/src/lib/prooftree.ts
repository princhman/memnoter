import katex from "katex";

const premiseCounts = new Map([
  ["\\AxiomC", 0],
  ["\\UnaryInfC", 1],
  ["\\BinaryInfC", 2],
  ["\\TrinaryInfC", 3],
]);

function renderTree(source: string, groupScripts: (tex: string) => string): string {
  const tokens = source.matchAll(/\\(?:[a-zA-Z]+|[\s\S])?|%[^\r\n]*|[{}$]|[^{}$\\%]+/g);
  const invalid = () => new katex.ParseError("Invalid prooftree commands or arguments");
  const stack: string[] = [];
  let left = "";
  let right = "";

  function nextCommandToken() {
    for (const token of tokens) {
      if (token[0].trim() && !token[0].startsWith("%")) return token;
    }
    return undefined;
  }

  function readArgument() {
    const opening = nextCommandToken();
    if (opening?.[0] !== "{") throw invalid();
    let depth = 1;
    let nextLiteral = opening.index + 1;
    let argument = "";
    let math: { start: number; close: string; depth: number } | undefined;
    for (const { 0: token, index } of tokens) {
      if (token === "{") depth++;
      if (token === "}" && --depth === 0) {
        return argument + source.slice(nextLiteral, index);
      }
      if (math) {
        if (token === math.close && depth === math.depth) {
          argument += source.slice(nextLiteral, math.start) + groupScripts(source.slice(math.start, index));
          nextLiteral = index;
          math = undefined;
        }
      } else if (token === "$" || token === "\\(") {
        math = { start: index + token.length, close: token === "$" ? "$" : "\\)", depth };
      }
    }
    throw invalid();
  }

  for (let token = nextCommandToken(); token; token = nextCommandToken()) {
    const command = token[0];
    const count = premiseCounts.get(command);
    if (count === undefined && command !== "\\LeftLabel" && command !== "\\RightLabel") throw invalid();

    // Bussproofs arguments are text boxes that can contain inline math and size commands.
    const argument = readArgument();
    const html = katex.renderToString("\\text{" + argument + "}", { throwOnError: true });
    if (command === "\\LeftLabel") {
      left = html;
    } else if (command === "\\RightLabel") {
      right = html;
    } else if (count === 0) {
      stack.push(html);
    } else {
      if (count === undefined || stack.length < count) throw invalid();
      const premises = stack.splice(-count);
      stack.push(
        '<span class="prooftree-inference">' +
          '<span class="prooftree-premises">' + premises.join("") + "</span>" +
          (left ? '<span class="prooftree-label-left">' + left + "</span>" : "") +
          '<span class="prooftree-rule" aria-hidden="true"></span>' +
          (right ? '<span class="prooftree-label-right">' + right + "</span>" : "") +
          '<span class="prooftree-conclusion">' + html + "</span>" +
        "</span>",
      );
      left = right = "";
    }
  }

  const [root] = stack;
  if (stack.length !== 1 || !root || left || right) throw invalid();
  return '<span class="prooftree">' + root + "</span>";
}

export function renderProofExpression(
  source: string,
  renderMath: (tex: string) => string,
  groupScripts: (tex: string) => string,
): string {
  // Consume control sequences and comments so \\begin and commented commands
  // cannot be mistaken for proof delimiters.
  const tokens = source.matchAll(/\\(?:begin|end)\s*\{prooftree\}|\\(?:[a-zA-Z]+|[\s\S])|%[^\r\n]*/g);
  const parts: string[] = [];
  let nextMath = 0;
  let proofStart: number | undefined;

  for (const { 0: token, index } of tokens) {
    if (!token.endsWith("{prooftree}")) continue;
    if (token.startsWith("\\begin")) {
      if (proofStart !== undefined) throw new katex.ParseError("Nested prooftree environments");
      const math = source.slice(nextMath, index);
      if (math.trim()) parts.push(renderMath(math));
      proofStart = index + token.length;
    } else {
      if (proofStart === undefined) throw new katex.ParseError("Unexpected end of prooftree");
      parts.push(renderTree(source.slice(proofStart, index), groupScripts));
      proofStart = undefined;
      nextMath = index + token.length;
    }
  }

  if (proofStart !== undefined || !nextMath) throw new katex.ParseError("Missing prooftree delimiter");
  const math = source.slice(nextMath);
  if (math.trim()) parts.push(renderMath(math));
  return parts.join("");
}
