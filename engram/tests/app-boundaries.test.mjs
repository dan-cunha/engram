// The dashboard script is one IIFE built from lib/webapp/app/*.js. This test maps which fragment uses a top-level name another fragment owns, and freezes today's cross-fragment uses so the list can only shrink.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APP_FILES } from "../lib/webapp.mjs";

const CORE = "core";

const ALLOWLIST = [];

const REGEX_PRECEDERS = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "instanceof"]);
const EXPRESSION_PRECEDERS = new Set(["=", "(", ",", ":", "?", "!", "&", "|", "+", "-", "*", "/", "%", "<", ">", "[", "return", "typeof", "new", "void", "delete", "case", "in"]);
const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[\w$]/;
const CLOSERS = { "(": ")", "[": "]", "{": "}" };

function blank(text) { return text.replace(/[^\n]/g, " "); }

function skipQuoted(src, i, quote) {
  let j = i + 1;
  while (j < src.length && src[j] !== quote) j += src[j] === "\\" ? 2 : 1;
  return j + 1;
}

function skipRegex(src, i) {
  let j = i + 1, inClass = false;
  while (j < src.length && (inClass || src[j] !== "/")) {
    if (src[j] === "\\") j++;
    else if (src[j] === "[") inClass = true;
    else if (src[j] === "]") inClass = false;
    j++;
  }
  j++;
  while (j < src.length && IDENT_PART.test(src[j])) j++;
  return j;
}

const HEADER_KEYWORDS = new Set(["if", "while", "for", "with"]);
const HEADER_CLOSE = ")H";

function regexAllowed(prev) {
  if (prev === "" || prev === HEADER_CLOSE || REGEX_PRECEDERS.has(prev)) return true;
  return !/[\w$)\]}]$/.test(prev);
}

function stripLiterals(src) {
  let i = 0;
  const parens = [];
  const blankTo = (end) => { const out = blank(src.slice(i, end)); i = end; return out; };

  function template() {
    let out = blankTo(i + 1);
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") out += blankTo(i + 2);
      else if (src[i] === "$" && src[i + 1] === "{") { out += blankTo(i + 2) + scan(true) + blankTo(i + 1); }
      else out += blankTo(i + 1);
    }
    return out + blankTo(i + 1);
  }

  function scan(inInterpolation) {
    let out = "", prev = "", braces = 0;
    while (i < src.length) {
      const c = src[i], two = src.slice(i, i + 2);
      if (inInterpolation && c === "}" && braces === 0) return out;
      if (two === "//") out += blankTo(src.indexOf("\n", i) < 0 ? src.length : src.indexOf("\n", i));
      else if (two === "/*") out += blankTo(src.indexOf("*/", i) < 0 ? src.length : src.indexOf("*/", i) + 2);
      else if (c === '"' || c === "'") { out += blankTo(skipQuoted(src, i, c)); prev = "0"; }
      else if (c === "`") { out += template(); prev = "0"; }
      else if (c === "/" && regexAllowed(prev)) { out += blankTo(skipRegex(src, i)); prev = "0"; }
      else if (/\s/.test(c)) { out += c; i++; }
      else if (IDENT_START.test(c)) {
        let j = i + 1;
        while (j < src.length && IDENT_PART.test(src[j])) j++;
        prev = src.slice(i, j);
        out += prev; i = j;
      } else {
        if (c === "(") parens.push(HEADER_KEYWORDS.has(prev));
        if (c === "{") braces++;
        if (c === "}") braces--;
        prev = c === ")" && parens.pop() ? HEADER_CLOSE : c;
        out += c; i++;
      }
    }
    return out;
  }

  return scan(false);
}

function tokenize(code) {
  return [...code.matchAll(/[A-Za-z_$][\w$]*|\d[\w.]*|\S/g)].map((m) => m[0]);
}

function matching(tokens, open) {
  const close = CLOSERS[tokens[open]];
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i] === tokens[open]) depth++;
    else if (tokens[i] === close && --depth === 0) return i;
  }
  throw new Error(`unbalanced ${tokens[open]} at token ${open}`);
}

function declarators(tokens, varIndex) {
  const found = [];
  let depth = 0, expectName = true;
  for (let i = varIndex + 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (expectName && depth === 0) { found.push(i); expectName = false; continue; }
    if (t in CLOSERS) depth++;
    else if (Object.values(CLOSERS).includes(t)) { if (--depth < 0) break; }
    else if (depth === 0 && t === ";") break;
    else if (depth === 0 && t === ",") expectName = true;
  }
  return found;
}

function findFunctions(tokens) {
  const functions = [];
  tokens.forEach((t, i) => {
    if (t !== "function") return;
    const named = IDENT_START.test(tokens[i + 1]);
    const paramOpen = i + (named ? 2 : 1);
    const paramClose = matching(tokens, paramOpen);
    const params = [];
    for (let k = paramOpen + 1; k < paramClose; k++) if (IDENT_START.test(tokens[k])) params.push(k);
    const prev = tokens[i - 1];
    functions.push({ nameIndex: named ? i + 1 : null, isDeclaration: named && !EXPRESSION_PRECEDERS.has(prev), paramOpen, params, bodyClose: matching(tokens, paramClose + 1) });
  });
  return functions;
}

const WRAPPER_OPEN = /^var (\w+) = \(function \(\) \{$/gm;
const WRAPPER_CLOSE = /^\}\)\(\);$/gm;

function nameList(text, pattern, what) {
  return text.split(", ").map((entry) => {
    const m = pattern.exec(entry);
    if (!m) throw new Error(`${what}: cannot read "${entry}"`);
    return m;
  });
}

function unwrap(source) {
  const opens = [...source.matchAll(WRAPPER_OPEN)], closes = [...source.matchAll(WRAPPER_CLOSE)];
  if (!opens.length && !closes.length) return { body: source, wrapper: null };
  if (opens.length !== 1 || closes.length !== 1 || closes[0].index < opens[0].index) {
    throw new Error("a wrapped fragment needs exactly one `var Name = (function () {` line followed by exactly one column-0 `})();`");
  }
  const [open] = opens, [close] = closes, wrapper = open[1];
  const inner = source.slice(open.index + open[0].length, close.index);
  const tail = source.slice(close.index + close[0].length);
  const returnLine = /\n  return \{ ([^\n]*) \};$/.exec(inner.trimEnd());
  const bindLine = /^\nvar ([^\n]*);/.exec(tail);
  if (!returnLine) throw new Error(`${wrapper}: the wrapper must end with a single-line \`  return { a: a, b: b };\``);
  if (!bindLine) throw new Error(`${wrapper}: the wrapper must be followed by a \`var a = ${wrapper}.a, b = ${wrapper}.b;\` line`);
  const returned = nameList(returnLine[1], /^(\w+): (\w+)$/, `${wrapper} return`).map(([, key, value]) => {
    if (key !== value) throw new Error(`${wrapper} return: ${key} maps to ${value}`);
    return key;
  });
  const bound = nameList(bindLine[1], /^(\w+) = (\w+)\.(\w+)$/, `${wrapper} rebinding`).map(([, name, owner, member]) => {
    if (owner !== wrapper || member !== name) throw new Error(`${wrapper} rebinding: ${name} = ${owner}.${member}`);
    return name;
  });
  return { body: source.slice(0, open.index) + blank(open[0]) + inner + blank(close[0]) + tail, wrapper, returned, bound };
}

function analyze(source) {
  const { body, wrapper, returned, bound } = unwrap(source);
  const tokens = tokenize(stripLiterals(body));
  const functions = findFunctions(tokens);
  const byParamOpen = new Map(functions.map((f) => [f.paramOpen, f]));
  const enclosing = new Array(tokens.length).fill(null);
  const stack = [];
  tokens.forEach((_, i) => {
    if (byParamOpen.has(i)) { const f = byParamOpen.get(i); f.parent = stack.length ? stack[stack.length - 1] : null; stack.push(f); }
    enclosing[i] = stack.length ? stack[stack.length - 1] : null;
    if (stack.length && stack[stack.length - 1].bodyClose === i) stack.pop();
  });
  for (const f of functions) f.locals = new Set(f.params.map((k) => tokens[k]));
  const topLevel = new Set(), declared = new Set(), catches = [];
  const declare = (index, scope) => { declared.add(index); (scope ? scope.locals : topLevel).add(tokens[index]); };
  tokens.forEach((t, i) => {
    if (t === "var") for (const k of declarators(tokens, i)) declare(k, enclosing[i]);
    if (t === "catch" && tokens[i - 1] === "}" && tokens[i + 1] === "(" && tokens[i + 3] === ")" && tokens[i + 4] === "{") {
      declared.add(i + 2);
      const body = i + 4;
      catches.push({ name: tokens[i + 2], from: body, to: matching(tokens, body) });
    }
  });
  for (const f of functions) {
    if (f.nameIndex === null) continue;
    declared.add(f.nameIndex);
    const scope = enclosing[f.nameIndex];
    if (f.isDeclaration) (scope ? scope.locals : topLevel).add(tokens[f.nameIndex]);
    else f.locals.add(tokens[f.nameIndex]);
  }
  const references = new Set();
  tokens.forEach((t, i) => {
    if (!IDENT_START.test(t) || declared.has(i) || tokens[i - 1] === "." || catches.some((c) => c.name === t && i > c.from && i < c.to)) return;
    if (tokens[i + 1] === ":" && (tokens[i - 1] === "{" || tokens[i - 1] === ",")) return;
    for (let f = enclosing[i]; f; f = f.parent) if (f.locals.has(t)) return;
    references.add(t);
  });
  if (wrapper) topLevel.add(wrapper);
  return { topLevel, references, tokens, wrapper, returned, bound };
}

function exportsOf(source) {
  const m = /^\/\/ exports:(.*)/.exec(source.split("\n", 1)[0]);
  return new Set(m ? m[1].split(",").map((s) => s.trim()).filter(Boolean) : []);
}

const fragmentName = (file) => file.replace(/^app\//, "").replace(/\.js$/, "");

function inspect(source) {
  const analysis = analyze(source), exports = exportsOf(source);
  return { ...analysis, exports, visible: analysis.wrapper ? new Set([...exports, analysis.wrapper]) : analysis.topLevel };
}

const readFragment = (file) => readFileSync(new URL(`../lib/webapp/${file}`, import.meta.url), "utf8");

function violations(files = APP_FILES, read = readFragment) {
  const fragments = files.map((file) => ({ name: fragmentName(file), ...inspect(read(file)) }));
  const found = new Set();
  for (const f of fragments) {
    for (const name of f.references) {
      const declaring = fragments.filter((o) => o.topLevel.has(name));
      if (!declaring.length || f.topLevel.has(name)) continue;
      const visible = declaring.filter((o) => o.visible.has(name));
      const owners = visible.length ? visible : declaring;
      if (owners.some((o) => o.name === CORE)) continue;
      for (const owner of owners) if (!owner.exports.has(name)) found.add(`${f.name} -> ${owner.name}.${name}`);
    }
  }
  return [...found].sort();
}

function wrapperMismatches(files = APP_FILES, read = readFragment) {
  const sorted = (names) => [...names].sort().join(", ");
  return files.flatMap((file) => {
    const source = read(file), { wrapper, returned, bound } = analyze(source), header = exportsOf(source);
    if (!wrapper) return [];
    const mismatches = [];
    if (sorted(header) !== sorted(returned)) mismatches.push(`${fragmentName(file)}: header [${sorted(header)}] != return [${sorted(returned)}]`);
    if (sorted(header) !== sorted(bound)) mismatches.push(`${fragmentName(file)}: header [${sorted(header)}] != rebinding [${sorted(bound)}]`);
    return mismatches;
  });
}

test("every top-level name is declared in exactly one fragment, not counting names private to a wrapper", () => {
  const seen = new Map();
  const doubled = [];
  for (const file of APP_FILES) {
    for (const name of inspect(readFragment(file)).visible) {
      if (seen.has(name)) doubled.push(`${name}: ${seen.get(name)} and ${fragmentName(file)}`);
      else seen.set(name, fragmentName(file));
    }
  }
  assert.deepEqual(doubled, []);
});

function flaggedUses(owner, user) {
  const sources = { "app/core.js": "", "app/owner.js": owner, "app/user.js": user };
  return violations(Object.keys(sources), (file) => sources[file]);
}

test("the analyzer reads strings, regexes, comments, shadowing and properties correctly", () => {
  const owner = "  var shared = 1, other = 2;\n  function helper() {}\n";
  const user = [
    "  // shared in a comment",
    '  var s = "shared helper", t = /shared\\/helper/g.test(x), u = `shared ${1 + 1}`;',
    "  var o = { shared: 1, k: a ? other : 2 };",
    "  function f(helper) { var other = 1; return helper + other + o.shared + o.helper; }",
    "  function g() { return shared + (1 / 2) / helper; }",
    "",
  ].join("\n");
  assert.deepEqual(flaggedUses(owner, user), ["user -> owner.helper", "user -> owner.other", "user -> owner.shared"]);
  assert.deepEqual(flaggedUses("// exports: shared, helper, other\n" + owner, user), []);
});

test("the analyzer sees names inside template interpolations, including nested templates", () => {
  const owner = "  var inTemplate = 1, inNested = 2, inText = 3;\n";
  const user = "  var t = `inText ${f({ k: 1 }) + inTemplate} and ${`deeper ${inNested}`}`;\n";
  assert.deepEqual(flaggedUses(owner, user), ["user -> owner.inNested", "user -> owner.inTemplate"]);
});

test("a function declaration after a statement with no semicolon still declares a top-level name", () => {
  const owner = "  var q = foo()\n  function afterParen() {}\n  var arr = [1]\n  function afterBracket() {}\n";
  assert.deepEqual(flaggedUses(owner, "  afterParen(); afterBracket();\n"), ["user -> owner.afterBracket", "user -> owner.afterParen"]);
});

test("a catch parameter shadows only inside its own catch block", () => {
  const owner = "  var caught = 1;\n";
  assert.deepEqual(flaggedUses(owner, "  try { run(); } catch (caught) { log(caught.message); }\n"), []);
  assert.deepEqual(flaggedUses(owner, "  try { run(); } catch (caught) { log(caught); }\n  function after() { return caught; }\n"), ["user -> owner.caught"]);
});

test("a slash after an if/while/for header starts a regex, and an unterminated block comment ends the file", () => {
  const owner = "  var inRegex = 1, inComment = 2;\n";
  assert.deepEqual(flaggedUses(owner, "  if (ok) /inRegex/.test(y);\n  while (ok) /inRegex/.test(y);\n"), []);
  assert.deepEqual(flaggedUses(owner, "  var z = 1; /* never closed inComment\n"), []);
});

const wrapped = (header, returned, bound) => [
  `// exports: ${header}`,
  "var Mod = (function () {",
  "  var secret = 1;",
  "  function pub() { return secret; }",
  `  return { ${returned} };`,
  "})();",
  `var ${bound};`,
  "",
].join("\n");
const consistent = wrapped("pub", "pub: pub", "pub = Mod.pub");

test("a wrapped fragment keeps its names private and exports only its header names", () => {
  assert.deepEqual(flaggedUses(consistent, "  pub();\n"), []);
  assert.deepEqual(flaggedUses(consistent, "  secret();\n"), ["user -> owner.secret"]);
  assert.deepEqual(flaggedUses(consistent, "  Mod.pub();\n"), ["user -> owner.Mod"]);
  assert.deepEqual(flaggedUses(wrapped("", "pub: pub", "pub = Mod.pub"), "  pub();\n"), ["user -> owner.pub"]);
});

test("a name private to a wrapper does not collide with the same name in another fragment", () => {
  const sources = { "app/core.js": "", "app/a.js": consistent, "app/b.js": "  var secret = 2;\n  function use() { return secret; }\n", "app/c.js": "  function more() { return secret; }\n" };
  assert.deepEqual(violations(Object.keys(sources), (file) => sources[file]), ["c -> b.secret"]);
  const visible = Object.keys(sources).flatMap((file) => [...inspect(sources[file]).visible]);
  assert.deepEqual(visible.filter((name) => name === "secret"), ["secret"]);
});

test("every wrapped fragment's header, return object and rebinding line name the same set", () => {
  assert.deepEqual(wrapperMismatches(), []);
  assert.deepEqual(wrapperMismatches(["app/m.js"], () => consistent), []);
  assert.equal(wrapperMismatches(["app/m.js"], () => wrapped("pub", "pub: pub, secret: secret", "pub = Mod.pub")).length, 1);
  assert.equal(wrapperMismatches(["app/m.js"], () => wrapped("pub", "pub: pub", "pub = Mod.pub, secret = Mod.secret")).length, 1);
  assert.equal(wrapperMismatches(["app/m.js"], () => wrapped("pub, secret", "pub: pub", "pub = Mod.pub")).length, 2);
});

test("a malformed wrapper fails loudly", () => {
  assert.throws(() => analyze(consistent + consistent), /exactly one/);
  assert.throws(() => analyze(consistent.replace("})();", "  })();")), /exactly one/);
  assert.throws(() => analyze(consistent.replace("  return { pub: pub };\n", "")), /return/);
  assert.throws(() => analyze(consistent.replace("var pub = Mod.pub;", "")), /followed by/);
  assert.throws(() => analyze(consistent.replace("pub: pub", "pub: secret")), /maps to/);
});

test("cross-fragment uses of top-level names match the frozen allowlist", () => {
  const actual = violations();
  assert.deepEqual(actual.filter((v) => !ALLOWLIST.includes(v)), [], "new cross-fragment uses");
  assert.deepEqual(ALLOWLIST.filter((v) => !actual.includes(v)), [], "allowlist entries that no longer occur: remove them");
  assert.deepEqual([...ALLOWLIST], [...ALLOWLIST].sort(), "allowlist stays sorted");
});
