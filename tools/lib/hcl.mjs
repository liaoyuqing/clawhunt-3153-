// Minimal HCL2 reader used by the offline checks.
//
// It does not try to be a full Terraform parser: it recognises comments, quoted
// strings with interpolations, heredocs and nested blocks, and returns a tree of
// blocks and attributes with the raw expression text of every attribute. That is
// everything the structural assertions need, and it keeps the checks runnable with
// no third party dependency.

const PUNCT = new Set([
  "{", "}", "[", "]", "(", ")", "=", ",", ".", ":", "?", "*", "+", "-", "/", "%",
  "!", "<", ">", "&", "|", "~",
]);

function isIdentStart(ch) {
  return /[A-Za-z_]/.test(ch);
}

function isIdentChar(ch) {
  return /[A-Za-z0-9_-]/.test(ch);
}

export function tokenize(source) {
  const tokens = [];
  let index = 0;
  let line = 1;

  const push = (type, value, startLine) => tokens.push({ type, value, line: startLine });

  // Scans a quoted string, consuming interpolation blocks so that quotes inside
  // ${...} do not terminate the string.
  function scanString() {
    const startLine = line;
    let text = "";
    index += 1;
    while (index < source.length) {
      const ch = source[index];
      if (ch === "\\") {
        text += ch + (source[index + 1] || "");
        index += 2;
        continue;
      }
      if (ch === "\"") {
        index += 1;
        break;
      }
      if ((ch === "$" || ch === "%") && source[index + 1] === "{") {
        let depth = 0;
        text += ch + "{";
        index += 2;
        depth = 1;
        while (index < source.length && depth > 0) {
          const inner = source[index];
          if (inner === "\"") {
            const before = index;
            scanString();
            text += source.slice(before, index);
            continue;
          }
          if (inner === "{") depth += 1;
          if (inner === "}") depth -= 1;
          if (inner === "\n") line += 1;
          text += inner;
          index += 1;
        }
        continue;
      }
      if (ch === "\n") line += 1;
      text += ch;
      index += 1;
    }
    push("string", text, startLine);
  }

  function scanHeredoc() {
    const startLine = line;
    index += 2;
    if (source[index] === "-") index += 1;
    let marker = "";
    if (source[index] === "\"") {
      index += 1;
      while (index < source.length && source[index] !== "\"") {
        marker += source[index];
        index += 1;
      }
      index += 1;
    } else {
      while (index < source.length && isIdentChar(source[index])) {
        marker += source[index];
        index += 1;
      }
    }
    while (index < source.length && source[index] !== "\n") index += 1;
    index += 1;
    line += 1;
    let body = "";
    while (index < source.length) {
      let end = source.indexOf("\n", index);
      if (end === -1) end = source.length;
      const rawLine = source.slice(index, end);
      if (rawLine.trim() === marker) {
        index = end + 1;
        line += 1;
        break;
      }
      body += rawLine + "\n";
      index = end + 1;
      line += 1;
    }
    push("heredoc", body, startLine);
  }

  while (index < source.length) {
    const ch = source[index];

    if (ch === "\n") {
      push("nl", "\n", line);
      line += 1;
      index += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      index += 1;
      continue;
    }
    if (ch === "#" || (ch === "/" && source[index + 1] === "/")) {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (ch === "/" && source[index + 1] === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        if (source[index] === "\n") line += 1;
        index += 1;
      }
      index += 2;
      continue;
    }
    if (ch === "\"") {
      scanString();
      continue;
    }
    if (ch === "<" && source[index + 1] === "<") {
      scanHeredoc();
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let text = "";
      while (index < source.length && /[0-9.eE+-]/.test(source[index])) {
        if ((source[index] === "+" || source[index] === "-") && !/[eE]/.test(text.slice(-1))) break;
        text += source[index];
        index += 1;
      }
      push("number", text, line);
      continue;
    }
    if (isIdentStart(ch)) {
      let text = "";
      while (index < source.length && isIdentChar(source[index])) {
        text += source[index];
        index += 1;
      }
      push("ident", text, line);
      continue;
    }
    if (PUNCT.has(ch)) {
      push("punct", ch, line);
      index += 1;
      continue;
    }
    // Unknown character: keep it as a punctuation token so parsing can continue.
    push("punct", ch, line);
    index += 1;
  }

  return tokens;
}

function expressionText(tokens) {
  return tokens.map((token) => token.value).join(" ").replace(/\s+/g, " ").trim();
}

function parseBody(tokens, start, file) {
  const items = [];
  let index = start;

  while (index < tokens.length) {
    const token = tokens[index];
    if (token.type === "nl") {
      index += 1;
      continue;
    }
    if (token.type === "punct" && token.value === "}") {
      return { items, index };
    }
    if (token.type !== "ident" && token.type !== "string") {
      index += 1;
      continue;
    }

    const type = token.value;
    const line = token.line;
    const labels = [];
    let cursor = index + 1;
    while (cursor < tokens.length && (tokens[cursor].type === "string" || tokens[cursor].type === "ident")) {
      labels.push(tokens[cursor].value);
      cursor += 1;
    }

    if (cursor < tokens.length && tokens[cursor].type === "punct" && tokens[cursor].value === "{") {
      const body = parseBody(tokens, cursor + 1, file);
      items.push({ kind: "block", type, labels, body: body.items, line, file });
      index = body.index + 1;
      continue;
    }

    if (tokens[cursor] && tokens[cursor].type === "punct" && tokens[cursor].value === "=") {
      const expressionStart = cursor + 1;
      let scan = expressionStart;
      let depth = 0;
      while (scan < tokens.length) {
        const current = tokens[scan];
        if (current.type === "punct") {
          if (current.value === "{" || current.value === "[" || current.value === "(") {
            depth += 1;
          } else if (current.value === "}" || current.value === "]" || current.value === ")") {
            if (depth === 0) break;
            depth -= 1;
          }
        }
        if (current.type === "nl" && depth === 0) break;
        scan += 1;
      }
      const expressionTokens = tokens.slice(expressionStart, scan);
      items.push({
        kind: "attribute",
        name: type,
        expr: expressionText(expressionTokens),
        tokens: expressionTokens,
        line,
        file,
      });
      index = scan;
      continue;
    }

    index += 1;
  }

  return { items, index };
}

export function parseHcl(source, file) {
  const tokens = tokenize(source);
  const body = parseBody(tokens, 0, file);
  return body.items;
}

export function walk(items, visit, path = []) {
  for (const item of items) {
    if (item.kind !== "block") continue;
    const here = path.concat(item.type);
    visit(item, here);
    walk(item.body, visit, here);
  }
}

export function blocksOfType(items, type) {
  const found = [];
  walk(items, (block) => {
    if (block.type === type) found.push(block);
  });
  return found;
}

export function resources(items, resourceType) {
  return blocksOfType(items, "resource").filter((block) => block.labels[0] === resourceType);
}

export function resourceAddresses(items, resourceType, name) {
  return resources(items, resourceType).filter((block) => block.labels[1] === name);
}

export function attribute(block, name) {
  return block.body.find((item) => item.kind === "attribute" && item.name === name);
}

export function nestedBlocks(block, type) {
  return block.body.filter((item) => item.kind === "block" && item.type === type);
}

export function literal(block, name) {
  const found = attribute(block, name);
  if (!found) return undefined;
  const text = found.expr.trim();
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?[0-9]+(\.[0-9]+)?$/.test(text)) return Number(text);
  if (text.startsWith("\"") && text.endsWith("\"")) return text.slice(1, -1);
  return text;
}