import { describe, it, expect } from "vitest";
import { parseJavaFiles, buildClassTrees, collectToolReachableFiles } from "./classTree.js";
import { lintToolClasses } from "./lint.js";

/**
 * #140/#141 — the reachability closure of a `@Confiqure` endpoint must be the transitive
 * closure of its FIELD types AND its ancestor chain (`extends`/`implements`), and NOTHING
 * else (no controllers, no unrelated domains, no tests). These fixtures model the EaseList
 * discovery hierarchy in miniature: a base class carrying the core fields, a subclass
 * annotated as the endpoint, the DTOs both reference, plus decoy files (a tool controller
 * and a test) that must never enter the closure.
 */

// The annotated endpoint — its own fields are thin; the CORE lives on the base (#140).
const ASIN_DISCOVERY = `
package dtos.confiqure.restocker;
import ai.confiqure.Confiqure;
@Confiqure.List(end = "/asin-discovery")
public class AsinDiscovery extends Discovery {
    private OfferSpecifics offerSpecifics;
}`;

// The base class: the config core is declared here and inherited by every discovery endpoint.
const DISCOVERY_BASE = `
package dtos.confiqure.restocker;
public class Discovery {
    private String discoveryName;
    private Integer minSalesRank;
    private Integer maxSalesRank;
    private AmazonItemSpecifics itemSpecifics;
    private ItemCategorySpecifics categorySpecifics;
}`;

const AMAZON_ITEM_SPECIFICS = `
package dtos.confiqure.restocker;
public class AmazonItemSpecifics {
    private String asin;
    private Condition condition;
}`;

const ITEM_CATEGORY_SPECIFICS = `
package dtos.confiqure.restocker;
public class ItemCategorySpecifics {
    private String categoryId;
}`;

const OFFER_SPECIFICS = `
package dtos.confiqure.restocker;
public class OfferSpecifics {
    private Integer quantity;
}`;

const CONDITION_ENUM = `
package dtos.confiqure.restocker;
public enum Condition { NEW, USED, REFURBISHED }`;

// A decoy: a tool controller that references AsinDiscovery. Reachability is DIRECTIONAL
// (a DTO never references a controller), so this must NOT land in the endpoint's closure.
const CONTROLLER = `
package controllers;
import dtos.confiqure.restocker.AsinDiscovery;
public class ConfiqureController {
    private AsinDiscovery config;
}`;

const FIXTURE: Record<string, string> = {
  "src/main/java/dtos/confiqure/restocker/AsinDiscovery.java": ASIN_DISCOVERY,
  "src/main/java/dtos/confiqure/restocker/Discovery.java": DISCOVERY_BASE,
  "src/main/java/dtos/confiqure/restocker/AmazonItemSpecifics.java": AMAZON_ITEM_SPECIFICS,
  "src/main/java/dtos/confiqure/restocker/ItemCategorySpecifics.java": ITEM_CATEGORY_SPECIFICS,
  "src/main/java/dtos/confiqure/restocker/OfferSpecifics.java": OFFER_SPECIFICS,
  "src/main/java/dtos/confiqure/restocker/Condition.java": CONDITION_ENUM,
  "src/main/java/controllers/ConfiqureController.java": CONTROLLER,
};

async function reachOf(rootClass: string, files: Record<string, string>): Promise<Set<string>> {
  const parsed = await parseJavaFiles(new Map(Object.entries(files)));
  const { trees } = buildClassTrees(parsed);
  const tree = trees.find((t) => t.rootClass === rootClass);
  if (!tree) throw new Error(`no tree for ${rootClass}`);
  return tree.reachableFiles;
}

describe("buildClassTrees — #140 follow `extends`", () => {
  it("pulls the superclass source into the endpoint closure", async () => {
    const reach = await reachOf("AsinDiscovery", FIXTURE);
    expect(reach).toContain("src/main/java/dtos/confiqure/restocker/Discovery.java");
  });

  it("pulls the superclass's referenced types (transitively) into the closure", async () => {
    const reach = await reachOf("AsinDiscovery", FIXTURE);
    // itemSpecifics / categorySpecifics are declared on the BASE — invisible before the fix.
    expect(reach).toContain("src/main/java/dtos/confiqure/restocker/AmazonItemSpecifics.java");
    expect(reach).toContain("src/main/java/dtos/confiqure/restocker/ItemCategorySpecifics.java");
    // and an enum referenced two hops deep (base field → DTO field → enum).
    expect(reach).toContain("src/main/java/dtos/confiqure/restocker/Condition.java");
  });

  it("still includes the endpoint's own root + own field types", async () => {
    const reach = await reachOf("AsinDiscovery", FIXTURE);
    expect(reach).toContain("src/main/java/dtos/confiqure/restocker/AsinDiscovery.java");
    expect(reach).toContain("src/main/java/dtos/confiqure/restocker/OfferSpecifics.java");
  });
});

describe("buildClassTrees — #141 no kitchen-sink", () => {
  it("excludes a controller that references the endpoint (reachability is directional)", async () => {
    const reach = await reachOf("AsinDiscovery", FIXTURE);
    expect(reach).not.toContain("src/main/java/controllers/ConfiqureController.java");
  });

  it("closure is EXACTLY the field+ancestor transitive set, nothing more", async () => {
    const reach = await reachOf("AsinDiscovery", FIXTURE);
    expect([...reach].sort()).toEqual([
      "src/main/java/dtos/confiqure/restocker/AmazonItemSpecifics.java",
      "src/main/java/dtos/confiqure/restocker/AsinDiscovery.java",
      "src/main/java/dtos/confiqure/restocker/Condition.java",
      "src/main/java/dtos/confiqure/restocker/Discovery.java",
      "src/main/java/dtos/confiqure/restocker/ItemCategorySpecifics.java",
      "src/main/java/dtos/confiqure/restocker/OfferSpecifics.java",
    ]);
  });
});

describe("buildClassTrees — #140 interface `extends`/`implements`", () => {
  it("includes an implemented interface's source and follows the interface `extends` chain", async () => {
    const files = {
      "Root.java": `@ai.confiqure.Confiqure.Setting
        public class Root implements Auditable {
          private String name;
        }`,
      "Auditable.java": `public interface Auditable extends Timestamped { void audit(); }`,
      "Timestamped.java": `public interface Timestamped { long ts(); }`,
    };
    const reach = await reachOf("Root", files);
    // The contract sources ship so the model sees what the endpoint promises to implement...
    expect(reach).toContain("Auditable.java");
    expect(reach).toContain("Timestamped.java");
  });

  it("does NOT pull in a type referenced only by an interface METHOD signature (avoids #141 bloat)", async () => {
    const files = {
      "Root.java": `@ai.confiqure.Confiqure.Setting
        public class Root implements HasAudit { private String name; }`,
      "HasAudit.java": `public interface HasAudit { AuditReport getReport(Controller c); }`,
      "AuditReport.java": `public class AuditReport { private String s; }`,
      "Controller.java": `public class Controller { private String s; }`,
    };
    const reach = await reachOf("Root", files);
    expect(reach).toContain("HasAudit.java"); // the ancestor source itself ships
    // ...but method params/returns are NOT config state — walking them would drag controllers back in.
    expect(reach).not.toContain("AuditReport.java");
    expect(reach).not.toContain("Controller.java");
  });
});

describe("collectToolReachableFiles — tool-class DTOs ship with their ancestors and generics", () => {
  it("walks an operation's input DTO ancestor chain and unwraps a generic return type", async () => {
    const files = {
      "ToolCtl.java": `@ai.confiqure.Confiqure.Tool(name = "ToolCtl")
        @RequestMapping("/api")
        public class ToolCtl {
          @PostMapping("/run")
          public List<Result> run(@org.springframework.web.bind.annotation.RequestBody CreateReq req) { return null; }
        }`,
      "CreateReq.java": `public class CreateReq extends BaseReq { private String extra; }`,
      "BaseReq.java": `public class BaseReq { private Payload payload; }`,
      "Payload.java": `public class Payload { private String data; }`,
      "Result.java": `public class Result { private String r; }`,
      "Unrelated.java": `public class Unrelated { private String u; }`,
    };
    const parsed = await parseJavaFiles(new Map(Object.entries(files)));
    const toolClasses = parsed.flatMap((p) => p.toolClasses);
    const reach = collectToolReachableFiles(parsed, toolClasses);
    expect([...reach].sort()).toEqual(["BaseReq.java", "CreateReq.java", "Payload.java", "Result.java"]);
  });

  it("follows an external enum referenced only by a named nested result row", async () => {
    const files = {
      "Tool.java": `@ai.confiqure.Confiqure.Tool public class Tool {
        @PostMapping("/read") public ResponseEntity<Result> read() { return null; }
      }`,
      "Result.java": `import java.util.List;
        public class Result {
          private List<Row> rows;
          public static class Row { private Status status; }
        }`,
      "Status.java": `public enum Status { OPEN, CLOSED }`,
      "Unused.java": `public enum Unused { NO }`,
    };
    const parsed = await parseJavaFiles(new Map(Object.entries(files)));
    const reach = collectToolReachableFiles(parsed, parsed.flatMap((p) => p.toolClasses));
    expect([...reach].sort()).toEqual(["Result.java", "Status.java"]);
  });

  it("follows a field declared after a named nested enum's constants", async () => {
    const files = {
      "Tool.java": `@ai.confiqure.Confiqure.Tool public class Tool {
        @PostMapping("/read") public Result read() { return null; }
      }`,
      "Result.java": `public class Result {
        private State state;
        public enum State {
          OPEN;
          /** The detail carried by this state. @confiqure */
          private Detail detail;
          void helper() { class Local { private Excluded value; } }
          private Object ignored = new Object() { class AnonymousMember { private Excluded value; } };
        }
      }`,
      "Detail.java": `public class Detail { private String value; }`,
      "Excluded.java": `public class Excluded { private String value; }`,
    };
    const parsed = await parseJavaFiles(new Map(Object.entries(files)));
    const reach = collectToolReachableFiles(parsed, parsed.flatMap((p) => p.toolClasses));
    expect([...reach].sort()).toEqual(["Detail.java", "Result.java"]);
    const state = parsed.find((file) => file.filePath === "Result.java")!
      .declarations[0].nestedDeclarations.find((declaration) => declaration.name === "State")!;
    expect(state.fields.find((field) => field.name === "detail")).toMatchObject({
      typeNames: ["Detail"],
      doc: "/** The detail carried by this state. @confiqure */",
      hasConfiqureTag: true,
    });
  });

  it("resolves a qualified Outer.Inner signature and walks the nested declaration's ancestor and generic fields", async () => {
    const files = {
      "tools/Tool.java": `package tools;
        import dto.Envelope;
        @ai.confiqure.Confiqure.Tool public class Tool {
          @PostMapping("/read") public Envelope.Row read() { return null; }
        }`,
      "dto/Envelope.java": `package dto;
        import java.util.List;
        public class Envelope {
          public static class Row extends BaseRow { private List<State> states; }
        }`,
      "dto/BaseRow.java": `package dto; public class BaseRow { private Detail detail; }`,
      "dto/Detail.java": `package dto; public class Detail { private String value; }`,
      "dto/State.java": `package dto; public enum State { READY }`,
    };
    const parsed = await parseJavaFiles(new Map(Object.entries(files)));
    const reach = collectToolReachableFiles(parsed, parsed.flatMap((p) => p.toolClasses));
    expect([...reach].sort()).toEqual([
      "dto/BaseRow.java",
      "dto/Detail.java",
      "dto/Envelope.java",
      "dto/State.java",
    ]);
  });

  it("follows a field typed Outer.Inner in another file to the outer class and what the outer class reaches (row 39701)", async () => {
    const files = {
      "tools/Tool.java": `package tools;
        import dto.Settings;
        @ai.confiqure.Confiqure.Tool public class Tool {
          @PostMapping("/read") public Settings read() { return null; }
        }`,
      "dto/Settings.java": `package dto;
        public class Settings {
          private Config.Method method = Config.Method.MARGIN;
        }`,
      "dto/Config.java": `package dto;
        public class Config {
          private Advanced advanced;
          public enum Method { MARGIN, ROI }
        }`,
      "dto/Advanced.java": `package dto; public class Advanced { private Hours hours; }`,
      "dto/Hours.java": `package dto; public class Hours { private String from; }`,
      "dto/Unused.java": `package dto; public enum Unused { NO }`,
    };
    const parsed = await parseJavaFiles(new Map(Object.entries(files)));
    const reach = collectToolReachableFiles(parsed, parsed.flatMap((p) => p.toolClasses));
    expect([...reach].sort()).toEqual([
      "dto/Advanced.java",
      "dto/Config.java",
      "dto/Hours.java",
      "dto/Settings.java",
    ]);
  });

  it("keeps the nested-type and enum-field repairs together with the outer-class walk in one file (row 39701)", async () => {
    const files = {
      "Tool.java": `@ai.confiqure.Confiqure.Tool public class Tool {
        @PostMapping("/read") public Result.Row read() { return null; }
      }`,
      "Result.java": `public class Result {
        private Owner owner;
        public static class Row { private Code code; private Kind kind; }
        public static class Sibling { private Excluded value; }
        public enum Kind {
          BOOK;
          private Role role;
        }
      }`,
      "Owner.java": `public class Owner { private String name; }`,
      "Code.java": `public class Code { private String value; }`,
      "Role.java": `public enum Role { MAIN }`,
      "Excluded.java": `public class Excluded { private String value; }`,
    };
    const parsed = await parseJavaFiles(new Map(Object.entries(files)));
    const reach = collectToolReachableFiles(parsed, parsed.flatMap((p) => p.toolClasses));
    expect([...reach].sort()).toEqual(["Code.java", "Owner.java", "Result.java", "Role.java"]);
  });

  it("keeps same-named nested types scoped to their enclosing declaration", async () => {
    const files = {
      "Tool.java": `@ai.confiqure.Confiqure.Tool public class Tool {
        @PostMapping("/read") public Result read() { return null; }
      }`,
      "Result.java": `public class Result {
        private First.Row selected;
        public static class First {
          public static class Row { private Included status; }
        }
        public static class Second {
          public static class Row { private Excluded status; }
        }
      }`,
      "Included.java": `public enum Included { YES }`,
      "Excluded.java": `public enum Excluded { NO }`,
    };
    const parsed = await parseJavaFiles(new Map(Object.entries(files)));
    const reach = collectToolReachableFiles(parsed, parsed.flatMap((p) => p.toolClasses));
    expect([...reach].sort()).toEqual(["Included.java", "Result.java"]);
  });
});

describe("buildClassTrees — 3.0 object roots", () => {
  it("roots only 3.0 object annotations and carries kind + identity field", async () => {
    const files = {
      "L.java": `@Confiqure.List(end = "/l")\npublic class L { @Confiqure.Identity private String sku; private Part p; }`,
      "S.java": `@ai.confiqure.Confiqure.User.Setting\npublic class S { private String a; }`,
      "F.java": `@Confiqure.Facts(callback = "/f")\npublic class F { private String a; }`,
      "Part.java": `public class Part { private String x; }`,
      "Old.java": `@Confiqure(end = "/old")\npublic class Old { private String a; }`,
      "T.java": `@Confiqure.Tool(name = "T")\npublic class T { }`,
    };
    const parsed = await parseJavaFiles(new Map(Object.entries(files)));
    const { trees } = buildClassTrees(parsed);
    expect(trees.map((t) => t.rootClass).sort()).toEqual(["F", "L", "S"]);
    const decls = new Map(parsed.flatMap((p) => p.declarations).map((d) => [d.name, d]));
    expect(decls.get("L")!.objectKind).toBe("LIST");
    expect(decls.get("L")!.identityField).toBe("sku");
    expect(decls.get("S")!.objectKind).toBe("USER_SETTING");
    expect(decls.get("F")!.objectKind).toBe("FACTS");
    expect(decls.get("Part")!.objectKind).toBeNull();
    expect(decls.get("Old")!.objectKind).toBeNull();
  });
});

async function parseOne(filePath: string, src: string) {
  const [pf] = await parseJavaFiles(new Map([[filePath, src]]));
  return pf;
}

describe("tool classes (3.0)", () => {
  it("parses a tool class with Spring mappings, @Browser and @Async", async () => {
    const src = `
    /** FLOW: find, then change. */
    @Confiqure.Tool(name = "ListingsTool")
    @RestController
    @RequestMapping("/api/confiqure/listings")
    public class ListingsTool {
      @PostMapping("/by-title") public List<Listing> byTitle(@RequestBody TitleQuery q) { return null; }
      @Confiqure.Browser public Ack openProduct360(@RequestBody SkuRef ref) { return null; }
      @Confiqure.Async @PostMapping("/analyze") public ResponseEntity<Void> analyze(@RequestBody SkuRef ref) { return null; }
      private String helper() { return ""; }
    }`;
    const pf = await parseOne("a/ListingsTool.java", src);
    expect(pf.toolClasses).toHaveLength(1);
    const tc = pf.toolClasses[0];
    expect(tc.name).toBe("ListingsTool");
    expect(tc.className).toBe("ListingsTool");
    expect(tc.classUniqueId).toBe("a/ListingsTool.java");
    expect(tc.doc).toContain("FLOW: find, then change.");
    expect(tc.operations.map((o) => o.name)).toEqual(["byTitle", "openProduct360", "analyze"]);
    expect(tc.operations[0]).toMatchObject({ httpMethod: "POST", path: "/api/confiqure/listings/by-title", inputType: "TitleQuery", returnType: "List<Listing>", browser: false, async: false });
    expect(tc.operations[1]).toMatchObject({ browser: true, httpMethod: null, path: null, inputType: "SkuRef", returnType: "Ack" });
    expect(tc.operations[2]).toMatchObject({ async: true, httpMethod: "POST", path: "/api/confiqure/listings/analyze" });
  });

  it("reads every Spring mapping form: Get/Put/Delete, value=/path=, RequestMapping(method), no class base", async () => {
    const src = `
    @Confiqure.Tool
    public class Misc {
      /** Reads one. */
      @GetMapping(value = "/one") public Item one(@RequestParam String id) { return null; }
      @PutMapping(path = "items/") public Ack put(@RequestBody Item i) { return null; }
      @DeleteMapping({"/items/del"}) public Ack del(@RequestBody Ref r) { return null; }
      @RequestMapping(value = "/rm", method = RequestMethod.GET) public Ack rm() { return null; }
      @RequestMapping("/rm-default") public Ack rmDefault(@RequestBody Ref r) { return null; }
    }`;
    const tc = (await parseOne("b/Misc.java", src)).toolClasses[0];
    expect(tc.name).toBe("Misc");
    expect(tc.doc).toBeNull();
    const byName = new Map(tc.operations.map((o) => [o.name, o]));
    expect(byName.get("one")).toMatchObject({ httpMethod: "GET", path: "/one", inputType: "String", doc: "/** Reads one. */" });
    expect(byName.get("put")).toMatchObject({ httpMethod: "PUT", path: "/items" });
    expect(byName.get("del")).toMatchObject({ httpMethod: "DELETE", path: "/items/del" });
    expect(byName.get("rm")).toMatchObject({ httpMethod: "GET", path: "/rm", inputType: null });
    expect(byName.get("rmDefault")).toMatchObject({ httpMethod: "POST", path: "/rm-default" });
  });

  it("a bare @Async is Spring's unless the file imports Confiqure's", async () => {
    const spring = await parseOne("c/S.java", `@Confiqure.Tool public class S { @Async @PostMapping("/x") public Ack x(@RequestBody Q q) { return null; } }`);
    expect(spring.toolClasses[0].operations[0].async).toBe(false);
    const ours = await parseOne("c/O.java", `import ai.confiqure.Confiqure.Async;\n@Confiqure.Tool public class O { @Async @PostMapping("/x") public Ack x(@RequestBody Q q) { return null; } }`);
    expect(ours.toolClasses[0].operations[0].async).toBe(true);
  });

  it("reads @Confiqure.WhatsappSignIn on an operation and @Confiqure.TemporaryUserChatTool on a tool class; absent is false", async () => {
    const marked = await parseOne("w/WhatsappTool.java", `package demo;
    import ai.confiqure.Confiqure;
    @Confiqure.Tool @Confiqure.TemporaryUserChatTool @RestController @RequestMapping("/w")
    public class WhatsappTool {
      @Confiqure.WhatsappSignIn @PostMapping("/sign-in") public Confiqure.WhatsappSignInResult signIn(@RequestBody Confiqure.WhatsappSignInRequest who) { return null; }
      @PostMapping("/other") public Ack other(@RequestBody Q q) { return null; }
    }`);
    const tc = marked.toolClasses[0];
    expect(tc.temporaryUserChatTool).toBe(true);
    expect(tc.operations.map((o) => [o.name, o.whatsappSignIn])).toEqual([["signIn", true], ["other", false]]);
    expect(tc.operations[0]).toMatchObject({ httpMethod: "POST", path: "/w/sign-in", inputType: "Confiqure.WhatsappSignInRequest", returnType: "Confiqure.WhatsappSignInResult", browser: false, async: false });

    const plain = await parseOne("w/Plain.java", `package demo;
    import ai.confiqure.Confiqure;
    @Confiqure.Tool @RestController public class Plain { @PostMapping("/x") public Ack x(@RequestBody Q q) { return null; } }`);
    expect(plain.toolClasses[0].temporaryUserChatTool).toBe(false);
    expect(plain.toolClasses[0].operations[0].whatsappSignIn).toBe(false);
  });

  it("a class without @Confiqure.Tool is not a tool class", async () => {
    const pf = await parseOne("d/C.java", `@RestController public class C { @PostMapping("/x") public Ack x() { return null; } }`);
    expect(pf.toolClasses).toEqual([]);
  });

  it("lint: a public operation with neither a mapping nor @Browser is an error", () => {
    const errors = lintToolClasses([{ name: "T", className: "T", classUniqueId: "a/T.java", doc: "x", temporaryUserChatTool: false, sourceFile: "a/T.java",
      operations: [{ name: "orphan", httpMethod: null, mapping: null, path: null, browser: false, async: false, whatsappSignIn: false, inputType: "Q", returnType: "R", doc: null }] }]);
    expect(errors).toEqual(["a/T.java: operation `orphan` has no @PostMapping and is not @Confiqure.Browser — confiqure cannot call it."]);
  });
});

describe("3.0 review fixes", () => {
  it("POST-only: a tool-class operation with Get/Put/Delete/Patch mapping is an error", async () => {
    const src = `@Confiqure.Tool(name = "Shop")
    @RequestMapping("/api")
    public class ShopTool {
      @PostMapping("/ok") public Ack ok(@RequestBody Q q) { return null; }
      @GetMapping("/g") public Ack g() { return null; }
      @PutMapping("/p") public Ack p(@RequestBody Q q) { return null; }
      @DeleteMapping("/d") public Ack d(@RequestBody Q q) { return null; }
      @PatchMapping("/pa") public Ack pa(@RequestBody Q q) { return null; }
      @RequestMapping(value = "/rm", method = RequestMethod.GET) public Ack rm() { return null; }
      @RequestMapping("/rm-plain") public Ack rmPlain(@RequestBody Q q) { return null; }
    }`;
    const tc = (await parseOne("s/ShopTool.java", src)).toolClasses[0];
    expect(lintToolClasses([tc])).toEqual([
      "s/ShopTool.java: 3.0 operations use @PostMapping; Shop.g declares @GetMapping.",
      "s/ShopTool.java: 3.0 operations use @PostMapping; Shop.p declares @PutMapping.",
      "s/ShopTool.java: 3.0 operations use @PostMapping; Shop.d declares @DeleteMapping.",
      "s/ShopTool.java: 3.0 operations use @PostMapping; Shop.pa declares @PatchMapping.",
      "s/ShopTool.java: 3.0 operations use @PostMapping; Shop.rm declares @RequestMapping(method = GET).",
      "s/ShopTool.java: 3.0 operations use @PostMapping; Shop.rmPlain declares @RequestMapping.",
    ]);
  });

  it("bare @Setting/@List/@User.Setting/@Identity count when imported from ai.confiqure.Confiqure", async () => {
    const files = {
      "A.java": `import ai.confiqure.Confiqure.List;\nimport ai.confiqure.Confiqure.Identity;\n@List(end = "/a")\npublic class A { @Identity private String sku; }`,
      "B.java": `import ai.confiqure.Confiqure.*;\n@Setting\npublic class B { private String x; }`,
      "C.java": `import ai.confiqure.Confiqure.User;\n@User.Setting(end = "/c")\npublic class C { private String x; }`,
      "D.java": `import java.util.List;\n@List\npublic class D { private String x; }`,
      "E.java": `import ai.confiqure.Confiqure.Facts;\n@Facts(callback = "/f")\npublic class E { private String x; }`,
    };
    const parsed = await parseJavaFiles(new Map(Object.entries(files)));
    const decls = new Map(parsed.flatMap((p) => p.declarations).map((d) => [d.name, d]));
    expect(decls.get("A")).toMatchObject({ objectKind: "LIST", identityField: "sku", objectEnd: "/a" });
    expect(decls.get("B")).toMatchObject({ objectKind: "SETTING", objectEnd: null });
    expect(decls.get("C")).toMatchObject({ objectKind: "USER_SETTING", objectEnd: "/c" });
    expect(decls.get("D")!.objectKind).toBeNull();
    expect(decls.get("E")).toMatchObject({ objectKind: "FACTS", objectCallback: "/f" });
  });
});

describe("1.0.1 — signature DTOs resolve by path, through wrappers and records (row 4747)", () => {
  // The inventory SalesSummary comes FIRST so a simple-name, first-wins map would bind to it.
  const FILES: Record<string, string> = {
    "dtos/inventory/SalesSummary.java": `package dtos.inventory;
      public class SalesSummary { private Integer units; }`,
    "dtos/inventory/InventoryReport.java": `package dtos.inventory;
      import ai.confiqure.Confiqure;
      @Confiqure.Setting(end = "/inventory")
      public class InventoryReport { private SalesSummary summary; }`,
    "tools/salesinfo/SalesInfoTool.java": `package tools.salesinfo;
      import ai.confiqure.Confiqure;
      import tools.salesinfo.dto.SalesSummary;
      import tools.salesinfo.dto.*;
      @Confiqure.Tool(name = "SalesInfoTool")
      @RequestMapping("/api/sales")
      public class SalesInfoTool {
        @PostMapping("/summary") public ResponseEntity<SalesSummary> summary(@RequestBody Optional<PeriodQuery> q) { return null; }
        @PostMapping("/a") public CompletableFuture<List<Alpha>> a(@RequestBody Beta[] b) { return null; }
        @PostMapping("/m") public Mono<Set<Gamma>> m(@RequestBody tools.salesinfo.dto.Delta d) { return null; }
      }`,
    "tools/salesinfo/dto/SalesSummary.java": `package tools.salesinfo.dto;
      public record SalesSummary(boolean ok, String message, Period period, List<Figure> figures) {}`,
    "tools/salesinfo/dto/Period.java": `package tools.salesinfo.dto;
      public record Period(String from, String to) {}`,
    "tools/salesinfo/dto/Figure.java": `package tools.salesinfo.dto;
      public class Figure { private Money amount; }`,
    "tools/salesinfo/dto/Money.java": `package tools.salesinfo.dto;
      public record Money(String amount, String currency) {}`,
    "tools/salesinfo/dto/PeriodQuery.java": `package tools.salesinfo.dto;
      public record PeriodQuery(String period) {}`,
    "tools/salesinfo/dto/Alpha.java": `package tools.salesinfo.dto; public class Alpha {}`,
    "tools/salesinfo/dto/Beta.java": `package tools.salesinfo.dto; public class Beta {}`,
    "tools/salesinfo/dto/Gamma.java": `package tools.salesinfo.dto; public class Gamma {}`,
    "tools/salesinfo/dto/Delta.java": `package tools.salesinfo.dto; public class Delta {}`,
  };

  it("the tool class reaches its own SalesSummary record and everything the record names — not the inventory one", async () => {
    const parsed = await parseJavaFiles(new Map(Object.entries(FILES)));
    const reach = collectToolReachableFiles(parsed, parsed.flatMap((p) => p.toolClasses));
    expect([...reach].sort()).toEqual([
      "tools/salesinfo/dto/Alpha.java",
      "tools/salesinfo/dto/Beta.java",
      "tools/salesinfo/dto/Delta.java",
      "tools/salesinfo/dto/Figure.java",
      "tools/salesinfo/dto/Gamma.java",
      "tools/salesinfo/dto/Money.java",
      "tools/salesinfo/dto/Period.java",
      "tools/salesinfo/dto/PeriodQuery.java",
      "tools/salesinfo/dto/SalesSummary.java",
    ]);
  });

  it("the object reaches the inventory SalesSummary (same package), not the tool's", async () => {
    const parsed = await parseJavaFiles(new Map(Object.entries(FILES)));
    const tree = buildClassTrees(parsed).trees.find((t) => t.rootClass === "InventoryReport")!;
    expect([...tree.reachableFiles].sort()).toEqual(["dtos/inventory/InventoryReport.java", "dtos/inventory/SalesSummary.java"]);
  });

  it("a same-named type that no import or package decides ships every candidate", async () => {
    const parsed = await parseJavaFiles(new Map(Object.entries({
      "x/Thing.java": `public class Thing { private String a; }`,
      "y/Thing.java": `public class Thing { private String b; }`,
      "Root.java": `@Confiqure.Setting(end = "/r") public class Root { private Thing thing; }`,
    })));
    const tree = buildClassTrees(parsed).trees.find((t) => t.rootClass === "Root")!;
    expect([...tree.reachableFiles].sort()).toEqual(["Root.java", "x/Thing.java", "y/Thing.java"]);
  });
});
