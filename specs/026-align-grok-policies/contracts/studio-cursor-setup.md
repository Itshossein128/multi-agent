# Contract: Studio Cursor Agent Setup

Operator configuration remains compatible with saved Studio agents. Documentation uses Grok Build names and calls out retained identifiers.

## Retained identifiers

| Concern | Value |
| --- | --- |
| Studio provider | `cursor` |
| Default executable | `agent` |
| Credential variable | `CURSOR_API_KEY` |
| Credential mapping | `CLI_CURSOR_CREDENTIAL_ENV_VAR` defaults to `CURSOR_API_KEY` |
| Worker install path | `/opt/cursor-agent`, launched as `agent` |
| Compatibility installer | `https://cursor.com/install` |
| Current worker pin | `2026.09.18-9a7762b` unless a later digest review changes it |

## Operator documentation requirements

Updated English and Persian docs MUST state:

- The desktop product is Grok Build.
- Studio still uses the compatibility CLI identifiers above.
- Authentication is the server-side `CURSOR_API_KEY`; browser login is unused.
- Local runs keep the existing approval flags `-p`, `--output-format text`, and `--trust`.
- Container runs add `--force`.
- The worker image pin and digest live in `infrastructure/docker/worker.Dockerfile`.
- Official installer checksums may now be published; this repository still records the digest used by the pin.

## Non-goals

- Renaming the Studio provider.
- Switching workers to the `grok` Terminal UI binary.
- Committing live API keys.
