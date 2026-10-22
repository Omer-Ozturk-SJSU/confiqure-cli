import { describe, it, expect } from "vitest";
import { stubJavaSources, CODE_LINE } from "./stub.js";

// Row 14954 (the Founder, 21 Oct): pushed classes carry stubs, not full class code — every comment
// kept, each run of code between comments replaced by one //{code..} line. Scope (CPMA 133901): the
// bodies of methods, constructors, compact constructors and initializer blocks; declarations, fields and
// their initialisers stay as written.
async function stub(src: string): Promise<string> {
  const out = await stubJavaSources(new Map([["A.java", src]]));
  return out.get("A.java")!;
}

describe("stubJavaSources", () => {
  it("keeps every comment in a method body and turns each code run between them into one //{code..} line", async () => {
    const src = `package a;

/** FLOW: find, then open. */
public class ListingsTool {
    /** Finds listings by title. */
    @PostMapping("/by-title")
    public List<Listing> byTitle(@RequestBody TitleQuery q) {
        // look the words up
        var hits = repo.find(q.words());
        int n = hits.size(); /* keep order */ log.info("n={}", n);
        return hits; // the caller sorts
    }
}
`;
    expect(await stub(src)).toBe(`package a;

/** FLOW: find, then open. */
public class ListingsTool {
    /** Finds listings by title. */
    @PostMapping("/by-title")
    public List<Listing> byTitle(@RequestBody TitleQuery q) {
        // look the words up
        ${CODE_LINE}
        /* keep order */
        ${CODE_LINE}
        // the caller sorts
    }
}
`);
  });

  it("a body with code and no comments becomes one //{code..} line; an empty body and an abstract method stay", async () => {
    const src = `public abstract class A {
  public int a() { return 1; }
  public void b() {}
  public abstract void c();
}`;
    expect(await stub(src)).toBe(`public abstract class A {
  public int a() {
    ${CODE_LINE}
  }
  public void b() {}
  public abstract void c();
}`);
  });

  it("clips constructors, compact constructors and initializer blocks too, keeping their comments (CPMA 133901)", async () => {
    const src = `public class A {
    static {
        // load once
        init();
    }
    {
        setUp();
    }
    /** Builds it. */
    public A(int x) {
        super();
        /* remember x */
        this.x = x;
    }
    record R(int x) {
        R {
            // must be positive
            if (x < 0) throw new IllegalArgumentException();
        }
    }
}`;
    expect(await stub(src)).toBe(`public class A {
    static {
        // load once
        ${CODE_LINE}
    }
    {
        ${CODE_LINE}
    }
    /** Builds it. */
    public A(int x) {
        ${CODE_LINE}
        /* remember x */
        ${CODE_LINE}
    }
    record R(int x) {
        R {
            // must be positive
            ${CODE_LINE}
        }
    }
}`);
  });

  it("clips methods inside anonymous classes and enum constant bodies, keeping the field, the constant and lambdas (CPMA 133939)", async () => {
    const src = `public abstract class A {
    private final Comparator<String> byLen = new Comparator<>() {
        /** Shorter first. */
        public int compare(String x, String y) {
            // by length only
            return x.length() - y.length();
        }
    };
    private final Runnable r = () -> { doIt(); };
    enum Kind {
        ONE {
            int v() { return 1; }
        },
        TWO
    }
}`;
    expect(await stub(src)).toBe(`public abstract class A {
    private final Comparator<String> byLen = new Comparator<>() {
        /** Shorter first. */
        public int compare(String x, String y) {
            // by length only
            ${CODE_LINE}
        }
    };
    private final Runnable r = () -> { doIt(); };
    enum Kind {
        ONE {
            int v() {
                ${CODE_LINE}
            }
        },
        TWO
    }
}`);
  });

  it("leaves bodyless members as written", async () => {
    const src = `public abstract class A {
    public abstract int size();
    interface Port { String name(); }
    @interface Marker { String value() default ""; }
}`;
    expect(await stub(src)).toBe(src);
  });

  it("clips methods of nested types, enums, records and interface default methods (roots and nested files alike); a local class's comments survive", async () => {
    const src = `public class Outer {
  static class Inner {
    int f() { return 2; }
  }
  enum E { A; int g() { return 3; } }
  record R(int x) { int h() { return x; } }
  interface I { default int k() { return 4; } }
  void m() {
    class Local {
      /** local doc */
      int z() { return 5; }
    }
  }
}`;
    const out = await stub(src);
    expect(out).not.toMatch(/return \d|return x/);
    expect(out.match(new RegExp(CODE_LINE.replace(/[.{}]/g, "\\$&"), "g"))!.length).toBe(6);
    expect(out).toContain("/** local doc */");
    expect(out).toContain("static class Inner {");
    expect(out).toContain("record R(int x) {");
  });

  it("keeps CRLF line endings and tab indentation", async () => {
    const src = "class A {\r\n\tint a() {\r\n\t\t// why\r\n\t\treturn 1;\r\n\t}\r\n}\r\n";
    expect(await stub(src)).toBe(`class A {\r\n\tint a() {\r\n\t\t// why\r\n\t\t${CODE_LINE}\r\n\t}\r\n}\r\n`);
  });

  it("a body with a syntax error is uploaded as written; the other bodies of that file are still clipped", async () => {
    const src = `class B {
    int ok() {
        return 1;
    }
    int broken() {
        return 1 +;
    }
}`;
    const out = await stub(src);
    expect(out).toContain(`int ok() {\n        ${CODE_LINE}\n    }`);
    expect(out).toContain("return 1 +;");
  });

  it("follows the body's own indentation, not a Javadoc continuation line", async () => {
    const src = `class A {
  /**
   * Doc.
   */
  int a() {
    return 1;
  }
}`;
    expect(await stub(src)).toContain(`  int a() {\n    ${CODE_LINE}\n  }`);
  });

  it("leaves non-Java files unchanged and is deterministic", async () => {
    const files = new Map([
      ["x.kt", "fun a() { return 1 }"],
      ["Ok.java", "class C { int a() { return 1; } }"],
    ]);
    const once = await stubJavaSources(files);
    const twice = await stubJavaSources(files);
    expect(once.get("x.kt")).toBe("fun a() { return 1 }");
    expect(once.get("Ok.java")).toContain(CODE_LINE);
    expect([...twice]).toEqual([...once]);
  });
});
