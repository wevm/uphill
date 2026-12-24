# Swift

The pack measures Git-tracked Swift source, `Package.swift` manifests, and Xcode settings. Its rules come from Apple's Swift 6 migration guide, the standard library, swift-format, and the projects that Apple, Vapor, NetNewsWire, CotEditor, and Ghostty maintain. The comment above each metric in `uphill.yaml` names its source.

swift-format reports formatting and lint findings with the project's `.swift-format` file. The project turns on the rules it follows there, such as NeverForceUnwrap, and the pack checks nothing that swift-format has a rule for. `safety-rules` counts the force unwrap and force try rules, `doc-rules` the documentation rules, and `formatted` the rest.

A lexer reads the rest after it blanks comments and strings, so a pattern in a comment never counts. It keeps the code inside string interpolations. The pack does not use a Swift grammar, so new syntax never stops a check.

## Items

Each source file is an item. Test files, under a `Tests` directory or named `*Tests.swift`, count only for `swift-testing`, `test-sleeps`, and the three swift-format metrics. `isolation-escapes` is one count for the project, which the baseline records without a target.

Each `Package.swift` and each tracked `.pbxproj` is a configuration item, as is an XcodeGen `project.yml` that sets `SWIFT_VERSION`. An Xcode project reads its settings from the project file and every tracked `.xcconfig`. `SWIFT_APPROACHABLE_CONCURRENCY` turns on `NonisolatedNonsendingByDefault` and `InferIsolatedConformances`.

## Exemptions

`print-calls` skips `main.swift`, `Package.swift`, files with `@main`, and files under `Examples`, `Snippets`, `Scripts`, `Benchmarks`, and `Plugins`. `final-classes` skips a class that another class in the project inherits from. `swift-testing` skips files that use `XCUIApplication` or `measure`.

A comment on the same line or within the two lines above excuses `@unchecked Sendable`, `nonisolated(unsafe)`, `Task.detached`, and an unbounded stream. Some code needs them, such as a task that must leave a caller's actor that waits for it, or a stream whose consumer must receive every element.

## Requirements

- **Bun and Git:** Bun runs the script, and Git lists the files. The pack has no dependencies to install.
- **swift-format:** Optional. The pack runs `swift format`, `swift-format`, or `xcrun swift-format`, whichever runs first. Without one, `formatted` skips.

## Add

The pack contributes to `correctness`, `style`, `documentation`, `testing`, and `configuration`.

```sh
# Pin the pack to the newest commit of main.
uphill add wevm/uphill/packs/swift@main
```
