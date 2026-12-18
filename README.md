# @confiqure/cli

The official CLI for [confiqure.ai](https://confiqure.ai) — push `@Confiqure`-annotated classes to your workspace.

## Install

```bash
npm install -g @confiqure/cli
# or run without installing:
npx @confiqure/cli <command>
```

## Quick start

```bash
confiqure login       # paste an API key from https://confiqure.ai/dashboard
confiqure init        # scaffold confiqure.config.json in the project root
confiqure diff        # preview which classes will be added / changed / deleted
confiqure push        # upload the changeset (as stubs; --enhance adds the Composer's pass)
confiqure status      # check the most recent push result
```

## How the scan works

Since CLI 1.0 the scan reads the **annotation 3.0** vocabulary (`ai.confiqure:confiqure-annotation-java` 3.0.0):

| annotation | on | pushed as |
|---|---|---|
| `@Confiqure.Setting(end)` / `@Confiqure.List(end)` | class | an object (one record / many records per organization) |
| `@Confiqure.User.Setting(end)` / `@Confiqure.User.List(end)` | class | the per-user pair |
| `@Confiqure.Identity` | a field of a List object | the field that identifies a record |
| `@Confiqure.Facts(callback)` | class | the user-facts contract |
| `@Confiqure.Tool(name)` | class | a tool class: its Javadoc is the flow, every public method one operation |
| `@Confiqure.Browser` / `@Confiqure.Async` | a tool-class method | runs in the page / result delivered later |
| `@Confiqure.WhatsappSignIn` (annotation 3.5) | a tool-class method | the method that tells Confiqure who a WhatsApp user is |
| `@Confiqure.TemporaryUserChatTool` (annotation 3.5) | a tool class | the tool class for a temporary WhatsApp user |
| `@Confiqure.ValidatedBy(X.class)` / `@Confiqure.VerifiedBy(Y.class)` (annotation 3.1) | a field; `VerifiedBy` also a request class | carried in the class source; the engine calls `X.validate` / `Y.verify` |

Operations are POST only. An operation's URL comes from Spring: the class `@RequestMapping` joined with the method's `@PostMapping`. A public method mapped any other way (`@GetMapping`, `@PutMapping`, `@DeleteMapping`, `@PatchMapping`, a method-level `@RequestMapping`), or with neither `@PostMapping` nor `@Confiqure.Browser`, stops the push. The annotations may be written bare (`@List`, `@Identity`, `@User.Setting`) when imported from `ai.confiqure.Confiqure`. So do the pre-3.0 forms — `@Confiqure(end = …)` on a class and `@Confiqure.Tool` on a method — each with a message naming the file and the replacement. An object without `end` gets `/<snake_case class name>`; two objects on one address get a warning.

`confiqure push` parses each class with tree-sitter, walks the field-type graph, and ships every file transitively reachable from it — for an object its field types, for a tool class the input and return DTOs of its operations. Nested classes (e.g. `EmailPreferences` referenced from `NotificationPreferences`) come along automatically without an annotation of their own. The closure also follows fields, record components, and supertypes declared on reachable named nested types. Objects and tool classes are both diffed by path and content, so only what changed is uploaded.

**Pushed classes are stubs.** Java files are uploaded with every comment kept and the code inside method, constructor and initializer bodies replaced by one `//{code..}` line per run of code between comments. Declarations, signatures, annotations, Javadoc, fields and their initialisers are uploaded as written. The scan, the lint and each file's git sha in the manifest are still computed from the full source on disk. Other languages are uploaded as written for now. By default confiqure serves these stubs as they are and skips the Composer; `confiqure push --enhance` asks the Composer to enhance the comments.

Since CLI 1.1 (annotation 3.1.0), `@Confiqure.ValidatedBy` / `@Confiqure.VerifiedBy` name a host check: a `@Confiqure.Tool` class implementing `ConfiqureValidator` / `ConfiqureVerifier`, whose `validate` / `verify` the engine calls before a value is set. The push stops, naming the file and line, when that call could not be made: the value is not a class literal, the class is not a tool class in the push, two tool classes share its name, its `@Confiqure.Tool(name)` differs from its class name, or the method is missing, `@Confiqure.Browser` or `@Confiqure.Async`. The checks themselves take effect with the next engine deploy; until then the engine skips them.

Since CLI 1.3 (annotation 3.5.0), a push carries `@Confiqure.WhatsappSignIn` on an operation and `@Confiqure.TemporaryUserChatTool` on a tool class: one member each, `whatsappSignIn` and `temporaryUserChatTool`, sent only when the annotation is there. A class or operation without them is pushed exactly as before. The CLI does not check where they stand or how many carry them. Push a class that carries one only once the engine that reads it is live on your workspace: an older engine refuses a push that holds a member it does not know.

Upgrading from CLI 0.5: move the classes to the 3.0 vocabulary first (`Setting` / `List` / `User.*` on classes, `@Confiqure.Tool` on classes, not methods); tool classes then ship with every push.

Tools are registered by `confiqure push`; `confiqure tools set` is retired (`tools list` / `tools delete` remain).

Sample push output:

```
Scanned 12 files; 1 object, 1 tool class.

⏵ Tool class: ListingsTool — 3 reachable files
    ├─ src/main/java/com/example/Listing.java              referenced
    ├─ src/main/java/com/example/ListingsTool.java         root
    └─ src/main/java/com/example/TitleQuery.java           referenced
⏵ Root: NotificationPreferences — 10 reachable files
    ├─ src/main/java/com/example/notifications/NotificationPreferences.java  root
    ├─ src/main/java/com/example/notifications/EmailPreferences.java         referenced
    └─ … (8 more)
```

## Supported languages

V1 ships tree-sitter parsing for **Java**. The other 8 languages (Kotlin, Scala, Python, TypeScript, C#, Rust, PHP, Swift) use a keyword-scan fallback until their grammars are wired in. Track progress at [github.com/Omer-Ozturk-SJSU/confiqure-cli/issues](https://github.com/Omer-Ozturk-SJSU/confiqure-cli/issues).

## Configuration

`confiqure init` writes `confiqure.config.json`:

```json
{
  "scanPaths": ["src/main/java"],
  "guides": ["docs/user-guides"],
  "ignore": ["target", ".git", ".idea"],
  "languages": {
    "java": { "extensions": [".java"], "tokenPattern": "@Confiqure" }
  }
}
```

## User guides

`guides` marks the folders holding your product's own documentation. On every
full `confiqure push` the CLI hashes each guide file, uploads only what changed,
and tells the backend the full local list so a page you deleted in git is retired
server-side. **Git stays the version control — the CLI mirrors it.** There is no
guide-authoring screen and no separate versioning: a guide's identity is its
repo-relative path, and its version is its content.

The chat searches these guides and answers "how do I…" questions from them,
citing the page — instead of improvising an answer or asking the user something
your documentation already explains.

- **Synced types:** `.md` `.markdown` `.txt` `.html` `.htm` `.pdf`, plus
  `.png` `.jpg` `.jpeg` `.gif` `.webp` `.svg` screenshots. Anything else in the
  folder is ignored. Per-file limit: 10 MB.
- **Where they land:** the sandbox, like every `confiqure push`.
  `confiqure push --production` (or `--live`) mirrors the guides corpus to
  production along with your endpoints.
- **`--file` pushes skip guides.** A selective push is update-only and must
  never compute deletions; guides sync is a full sync by definition. Run a plain
  `confiqure push` to sync them.
- Set `"guides": []` to turn the sync off.

## Environment variables

Override the file-based credentials for CI:

- `CONFIQURE_API_KEY` — workspace API key (`cqai_…`)
- `CONFIQURE_WORKSPACE_KEY` — workspace URL key
- `CONFIQURE_API_BASE` — backend URL (defaults to `https://api.confiqure.ai`)

## License

MIT — see [LICENSE](./LICENSE).
