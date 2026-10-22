import { ensureJavaParser, SyntaxNode } from "./classTree.js";

/**
 * Upload stubs (row 14954, the Founder, 21 Oct): "the pushed classes do not carry full class codes but
 * stubs". Every pushed Java file keeps all of its comments; inside each clipped body, each run of code
 * between comments becomes one {@link CODE_LINE}. Clipped bodies (CPMA 133901, 133939): every method
 * body, wherever the method is declared (the class and its nested types, enums, records, interface
 * default methods, anonymous classes, enum constant bodies); the constructors and compact record
 * constructors of the class and its named nested types; and their static and instance initializer
 * blocks. Everything else is byte-identical: package, imports, annotations, Javadoc, signatures,
 * fields and their initialisers (apart from the method bodies of an anonymous class there), lambdas,
 * enum constants, nested types and their order.
 *
 * A body the parser marks as broken (a syntax error inside it) is uploaded as written; every other
 * body of the same file is still clipped. The same input always gives the same text.
 *
 * The scan, the tool-class parse, the lint and each file's manifest sha all read the FULL source first;
 * only the bytes uploaded are stubbed.
 */
export const CODE_LINE = "//{code..}";

const BODY_TYPES = new Set(["class_body", "interface_body", "enum_body_declarations"]);
const TYPE_DECLS = new Set(["class_declaration", "interface_declaration", "record_declaration", "enum_declaration"]);
const TYPE_CONTAINERS = new Set(["program", "class_body", "interface_body", "enum_body", "enum_body_declarations", ...TYPE_DECLS]);
const COMMENTS = ["line_comment", "block_comment"];

/** Stub every `.java` file of `files`; every other file is returned unchanged. */
export async function stubJavaSources(files: Map<string, string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const javaPaths = [...files.keys()].filter((p) => p.endsWith(".java"));
  if (javaPaths.length === 0) return new Map(files);
  const parser = await ensureJavaParser();
  try {
    for (const [path, source] of files) {
      if (!path.endsWith(".java")) {
        out.set(path, source);
        continue;
      }
      const tree = parser.parse(source);
      out.set(path, tree ? stubSource(tree.rootNode, source) : source);
    }
  } finally {
    parser.delete();
  }
  return out;
}

function stubSource(root: SyntaxNode, source: string): string {
  const nl = source.includes("\r\n") ? "\r\n" : "\n";
  const unit = indentUnit(source);
  // Outermost clipped bodies only, in source order; edits are applied from the end.
  const bodies: SyntaxNode[] = [];
  for (const n of root.descendantsOfType(CLIPPED)) {
    if (!n) continue;
    const body = clippedBody(n);
    if (body && !body.hasError && (n.type === "method_declaration" ? isAnyTypeMethod(n) : isMember(n))) bodies.push(body);
  }
  bodies.sort((a, b) => a.startIndex - b.startIndex);
  const outer = bodies.filter((b, i) => !bodies.slice(0, i).some((o) => b.startIndex >= o.startIndex && b.endIndex <= o.endIndex));

  let text = source;
  for (const body of outer.reverse()) {
    const rebuilt = stubBody(body, source, nl, unit);
    if (rebuilt !== null) text = text.slice(0, body.startIndex) + rebuilt + text.slice(body.endIndex);
  }
  return text;
}

const CLIPPED = ["method_declaration", "constructor_declaration", "compact_constructor_declaration", "static_initializer", "block"];

/** The body a clipped declaration owns, or null (an abstract method, or a block that is not an instance initializer). */
function clippedBody(n: SyntaxNode): SyntaxNode | null {
  if (n.type === "block") return n.parent?.type === "class_body" ? n : null; // instance initializer
  if (n.type === "static_initializer") return n.namedChildren.find((c) => c?.type === "block") ?? null;
  return n.childForFieldName("body");
}

/**
 * A method declared in any type body: a named type, an anonymous class (wherever it sits, a field
 * initialiser included) or an enum constant's body (CPMA 133939). Only the method's own body is clipped;
 * the field or constant that holds the anonymous class, and any lambda, stay as written.
 */
function isAnyTypeMethod(m: SyntaxNode): boolean {
  return !!m.parent && BODY_TYPES.has(m.parent.type);
}

/** A member declared directly in a named type that is itself only nested in types (not in a block or an expression). */
function isMember(m: SyntaxNode): boolean {
  const container = m.parent;
  if (!container || !BODY_TYPES.has(container.type)) return false;
  for (let p = container.parent; p; p = p.parent) {
    if (!TYPE_CONTAINERS.has(p.type)) return false;
  }
  return true;
}

/** The body rebuilt as comments + //{code..} lines, or null when it holds no code (nothing to clip). */
function stubBody(body: SyntaxNode, source: string, nl: string, unit: string): string | null {
  const comments = body
    .descendantsOfType(COMMENTS)
    .filter((c): c is SyntaxNode => !!c)
    .sort((a, b) => a.startIndex - b.startIndex)
    .filter((c, i, all) => !all.slice(0, i).some((o) => c.startIndex >= o.startIndex && c.endIndex <= o.endIndex));
  const items: string[] = [];
  let cursor = body.startIndex + 1; // after "{"
  let hasCode = false;
  const codeRun = (from: number, to: number) => {
    if (source.slice(from, to).trim().length > 0) {
      hasCode = true;
      if (items[items.length - 1] !== CODE_LINE) items.push(CODE_LINE);
    }
  };
  for (const c of comments) {
    codeRun(cursor, c.startIndex);
    // A line comment's node runs to the end of the line, so on CRLF files it carries the "\r".
    items.push(source.slice(c.startIndex, c.endIndex).replace(/\r$/, ""));
    cursor = c.endIndex;
  }
  codeRun(cursor, body.endIndex - 1); // before "}"
  if (!hasCode) return null;

  const owner = body.parent?.type === "class_body" ? body : body.parent ?? body; // an instance initializer is its own owner
  const base = lineIndent(source, owner.startIndex);
  const inner = firstInnerIndent(source, body, base) ?? base + unit;
  return "{" + nl + items.map((i) => inner + i).join(nl) + nl + base + "}";
}

/** The leading whitespace of the line holding `index`. */
function lineIndent(source: string, index: number): string {
  const start = source.lastIndexOf("\n", index - 1) + 1;
  return /^[ \t]*/.exec(source.slice(start))![0];
}

/** The indent the developer used inside this body (its first line that starts on a new line), when deeper than `base`. */
function firstInnerIndent(source: string, body: SyntaxNode, base: string): string | null {
  const inside = source.slice(body.startIndex + 1, body.endIndex - 1);
  const m = /\r?\n([ \t]*)\S/.exec(inside);
  return m && m[1].length > base.length && m[1].startsWith(base) ? m[1] : null;
}

/** One indentation step of the file: a tab when lines are tab-indented, else the smallest space indent (default 4). */
function indentUnit(source: string): string {
  let smallest = Infinity;
  for (const line of source.split(/\r?\n/)) {
    const m = /^([ \t]+)(\S)/.exec(line);
    if (!m || m[2] === "*") continue; // a Javadoc continuation line is not an indentation step
    if (m[1].startsWith("\t")) return "\t";
    smallest = Math.min(smallest, m[1].length);
  }
  return " ".repeat(Number.isFinite(smallest) ? smallest : 4);
}
