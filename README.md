# pi-grafana-extension

A [pi coding agent](https://github.com/mariozechner/pi-coding-agent) extension that adds Grafana/Prometheus tools — letting the AI query metrics directly during a session.

## Tools

| Tool | Description |
|------|-------------|
| `grafana_datasources` | List all Grafana datasources (discover datasource IDs) |
| `grafana_query` | Execute an instant PromQL query (current values) |
| `grafana_query_range` | Execute a range PromQL query (time series) |

## Setup

### 1. Install

Copy `index.ts` into your pi extensions directory:

```bash
cp index.ts ~/.pi/agent/extensions/grafana/index.ts
```

Pi auto-discovers extensions in `~/.pi/agent/extensions/`.

### 2. Configure credentials

Set two environment variables (add to your `~/.zshrc` or `~/.bashrc`):

```bash
export GRAFANA_URL="https://grafana.example.com"
export GRAFANA_SERVICE_ACCOUNT_TOKEN="glsa_..."
```

To create a service account token in Grafana:
1. Go to **Administration → Service Accounts**
2. Create a new service account with the **Viewer** role
3. Add a token and copy it

### 3. Start pi

```bash
pi
```

The extension loads automatically. You can verify it's working by asking:

> "List my Grafana datasources"

## Example prompts

```
List my Grafana datasources
```

```
What's the current CPU usage across all nodes?
  PromQL: 100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)
```

```
Show me the request rate for the frontend service over the last hour
```

```
Query Grafana: sum(rate(http_requests_total[5m])) by (job) — datasource id 4
```

## Output truncation

Large result sets are automatically truncated (head-first) to keep context manageable. For range queries, use a larger `step` or narrower time window to reduce output size.

## Dependencies

This extension uses packages already bundled with pi — no `npm install` needed:

- `@mariozechner/pi-coding-agent` — ExtensionAPI, truncation utilities
- `@mariozechner/pi-ai` — StringEnum type helper  
- `@mariozechner/pi-tui` — Text rendering for tool call/result display
- `@sinclair/typebox` — Parameter schema definitions

## Credential troubleshooting

If the tools register as disabled, check that both env vars are set in the shell that launches pi:

```bash
echo $GRAFANA_URL
echo $GRAFANA_SERVICE_ACCOUNT_TOKEN
```

If they're empty, make sure you've sourced your shell config (`source ~/.zshrc`) or opened a new terminal after adding the exports.

## License

MIT
