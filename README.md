# Number Trace for Codex Desktop

Number Trace checks a chat on tool calls **16, 32, 48, …** by default. At each checkpoint it forks the current conversation, asks for **one** list of integers, and scores that reply locally with the ModelTrace-NG website’s WebAssembly scorer and fingerprint bank. The default downgrade rule fires when the combined probability of GPT-5.6 Luna and GPT-6 Luna is **strictly greater than 25%**. A score of exactly 25% passes.

## Install

Use Node.js 22.13 or later on Desktop’s hook PATH and a Codex Desktop runtime with plugin hooks and ephemeral `thread/fork` support. From the directory containing this README, run these commands in a terminal using the Codex home associated with Desktop.

```sh
codex plugin marketplace add ./marketplace
codex plugin add number-trace@number-trace-local
```

Open the hook review in Codex (`/hooks` in the interactive Codex CLI), review and trust Number Trace’s `PreToolUse` hook, then open a fresh Desktop chat. The first 15 tool calls only advance the counter. Installation and opening a chat cost no model turns. Each checkpoint uses one inference turn with the configured Codex provider.

## Configure

Run `node --no-warnings manage.mjs config` from this checkout to create the default configuration, display its location, or validate your existing settings. Edit that JSON file in your Codex home (`~/.codex/number-trace/config.json` by default, or `%USERPROFILE%\.codex\number-trace\config.json` on Windows). A custom `CODEX_HOME` takes precedence. Settings are read on every counted call.

```json
{
  "interval": 16,
  "language": "en",
  "rules": [
    { "type": "probabilityAbove", "models": ["luna"], "percent": 25 }
  ]
}
```

| Setting | Behavior |
| --- | --- |
| `interval` | Positive integer. Check on multiples of this number in each chat’s saved counter. With `1`, checks start on call 2. |
| `language` | Use `en` or `zh` for the website’s number prompt. Both request 292–332 integers from 1 through 355. |
| `rules` | Any matching rule flags a downgrade. Each rule takes one or more model selectors. Overlapping selectors count once. |
| `codexPath` | Optional absolute path to Desktop’s native `codex` or `codex.exe`. Useful for custom installations and machines with multiple Codex versions. |

| Rule | Example | Condition |
| --- | --- | --- |
| `probabilityAbove` | `{"type":"probabilityAbove","models":["gpt-6-luna"],"percent":25}` | Selected model probabilities sum to more than 25%. |
| `probabilityBelow` | `{"type":"probabilityBelow","models":["gpt-6.2-sol","gpt-6.2-astra"],"percent":30}` | Combined probability for those two entries is below 30%. |
| `topModel` | `{"type":"topModel","models":["gpt-5.4","gpt-5.5"]}` | Either entry ranks first in the full bank. |

Use a bank entry’s exact ID, or `luna` for all entries ending in `-luna`. Rules use full-precision scores before display rounding. The bundled bank has 72 model entries. [Model IDs](marketplace/plugins/number-trace/vendor/models.json)

## Results and diagnostics

The synchronous hook counts tool invocations immediately before dispatch, including a call that subsequently fails. On checkpoint calls the chat waits for the result. A SQLite transaction isolates chat counters and deduplicates repeated hook IDs across restarts and overlapping calls. Subagent events carrying an agent ID are excluded.

A check reports `normal`, `downgrade`, or `failed` in the hook output and supplies the result to the parent conversation. Successful checks include the top model, Luna probability and the website’s confidence tier. A downgrade reports the matching rule. An unusable reply, a timeout or an app-server error records a failed check. The next scheduled checkpoint gets its own single sample.

Run `node --no-warnings manage.mjs status` to inspect counters and recent results. If a counter stays at zero, check hook trust, the Node version on Desktop’s PATH, and the Codex home used during installation. For a fork error, check the recorded stage or RPC error and the selected binary. Lookup prefers `codexPath`, then `CODEX_APP_RUNTIME_CLI_PATH`, then known Desktop installation paths on the current OS (including the Windows Store package), then the native executable on PATH.

The hook reads the source thread’s metadata, requests an ephemeral fork by thread ID, and checks its parent, model and provider before sending the prompt. It preserves the reported reasoning effort when available. The private app-server exits after the check and releases the fork. The local database stores counts, tool call IDs, scores and errors. The classifier runs offline. The configured Codex provider handles the fork’s inference. A single-sample fingerprint estimates the responding model in that fork. [ModelTrace-NG methodology and limitations](https://github.com/by-justin/ModelTrace-NG)

## Verify

```sh
npm test
npm run test:desktop
```

The first suite covers call boundaries, concurrency, replay handling, rule thresholds, the published single-reply score vector, error paths and platform-specific binary discovery. The native integration test uses a temporary Codex home and a loopback fixture provider. It installs the marketplace plugin, trusts its hook in the temporary home, creates a paginated parent chat, issues 16 tool calls using the default configuration and verifies that exactly one fork reply is scored. It also checks that the parent sees the result. The test can run on Linux, macOS and Windows with a compatible Desktop binary available. Dependency installation is unnecessary.

## CI and releases

GitHub Actions runs the unit suite on Linux, macOS and Windows for pushes and pull requests. A Linux job builds `number-trace.zip`, extracts it, and runs both the unit suite and the native integration test against that copy.

To publish a release, set the same version in `package.json` and `marketplace/plugins/number-trace/.codex-plugin/plugin.json`, commit the change, and push a matching tag such as `v1.0.0`. After all tests pass, GitHub Actions attaches the tested ZIP and its SHA-256 checksum to the release. To install that version, extract the ZIP and run the install commands above from its `number-trace` directory.

## Upstream assets

The prompts, golden sample and model IDs come from upstream commit `a7c3e21bf713df8157127fed2d4ce50e9480159c`. The bundled WASM and FlatBuffer are the published site assets. The downloaded bank matches the bank at that commit byte for byte. [Pinned source](https://github.com/by-justin/ModelTrace-NG/tree/a7c3e21bf713df8157127fed2d4ce50e9480159c) · [Upstream license](marketplace/plugins/number-trace/vendor/LICENSE.ModelTrace)

| File | SHA-256 |
| --- | --- |
| `trace.wasm` | `5c254e3e5078c63db802d191d28996d22f22c09715e811434805763fa135ed81` |
| `bank.fb` | `59201b8e10f1d454bc54f50cfc4eed3b08cff357ef47c888fb3b9c95f492099b` |
