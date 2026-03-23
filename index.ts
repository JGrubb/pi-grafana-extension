/**
 * Grafana Extension for pi
 *
 * Provides tools for querying Prometheus metrics and listing datasources
 * via the Grafana HTTP API. Credentials are read from environment variables
 * or the ~/.gemini/settings.json MCP config (same token used by mcp-grafana).
 *
 * Tools:
 *   - grafana_query     Execute an instant PromQL query
 *   - grafana_query_range  Execute a range PromQL query (time series)
 *   - grafana_datasources  List available datasources
 *
 * Config (env vars):
 *   GRAFANA_URL                    e.g. https://grafana.example.com
 *   GRAFANA_SERVICE_ACCOUNT_TOKEN  glsa_...
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  truncateHead,
  formatSize,
} from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { StringEnum } from "@mariozechner/pi-ai";
import { Text } from "@mariozechner/pi-tui";

// ---------------------------------------------------------------------------
// Credential resolution
// ---------------------------------------------------------------------------

function loadCredentials(): { url: string; token: string } | null {
  const url = process.env.GRAFANA_URL;
  const token = process.env.GRAFANA_SERVICE_ACCOUNT_TOKEN;
  if (url && token) return { url, token };
  return null;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

async function grafanaFetch(
  url: string,
  token: string,
  path: string,
  params: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<unknown> {
  const searchParams = new URLSearchParams(params);
  const fullUrl = `${url.replace(/\/$/, "")}${path}${searchParams.size ? "?" + searchParams.toString() : ""}`;

  const res = await fetch(fullUrl, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
    signal,
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Grafana API error ${res.status}: ${body}`);
  }

  return res.json();
}

// ---------------------------------------------------------------------------
// Prometheus response → readable text
// ---------------------------------------------------------------------------

function formatPrometheusResult(data: any): string {
  const resultType: string = data?.resultType ?? "unknown";
  const results: any[] = data?.result ?? [];

  if (results.length === 0) return "(no data returned)";

  const lines: string[] = [];

  if (resultType === "vector") {
    // Instant query — one value per series
    for (const series of results) {
      const metricStr = JSON.stringify(series.metric ?? {});
      const [ts, val] = series.value ?? [];
      lines.push(`${metricStr}  @${ts}  = ${val}`);
    }
  } else if (resultType === "matrix") {
    // Range query — time series per series
    for (const series of results) {
      const metricStr = JSON.stringify(series.metric ?? {});
      const values: [number, string][] = series.values ?? [];
      lines.push(`--- ${metricStr} (${values.length} points) ---`);
      for (const [ts, val] of values) {
        lines.push(`  ${new Date(ts * 1000).toISOString()}  ${val}`);
      }
    }
  } else if (resultType === "scalar" || resultType === "string") {
    const [ts, val] = data?.result ?? [];
    lines.push(`${resultType}: ${val}  @${ts}`);
  } else {
    lines.push(JSON.stringify(data, null, 2));
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

export default function grafanaExtension(pi: ExtensionAPI) {
  const creds = loadCredentials();

  if (!creds) {
    // No credentials — register stub tools that explain the problem
    for (const name of ["grafana_query", "grafana_query_range", "grafana_datasources"] as const) {
      pi.registerTool({
        name,
        label: name,
        description: `Grafana tool (disabled — no credentials found). Set GRAFANA_URL and GRAFANA_SERVICE_ACCOUNT_TOKEN env vars, or add them to ~/.gemini/settings.json mcpServers.grafana.env`,
        parameters: Type.Object({}),
        async execute() {
          throw new Error(
            "Grafana credentials not configured. Set GRAFANA_URL and GRAFANA_SERVICE_ACCOUNT_TOKEN.",
          );
        },
      });
    }
    return;
  }

  const { url, token } = creds;

  // -------------------------------------------------------------------------
  // Tool: grafana_datasources
  // -------------------------------------------------------------------------

  pi.registerTool({
    name: "grafana_datasources",
    label: "Grafana Datasources",
    description:
      "List all Grafana datasources. Use this to discover datasource IDs (needed for grafana_query and grafana_query_range).",
    parameters: Type.Object({}),

    async execute(_id, _params, signal) {
      const data = (await grafanaFetch(url, token, "/api/datasources", {}, signal)) as any[];
      const lines = data.map(
        (ds: any) =>
          `id=${ds.id}  uid=${ds.uid}  name=${JSON.stringify(ds.name)}  type=${ds.type}  url=${ds.url ?? ""}`,
      );
      const text = lines.join("\n");
      return {
        content: [{ type: "text", text }],
        details: { datasources: data },
      };
    },

    renderCall(_args, theme) {
      return new Text(theme.fg("toolTitle", theme.bold("Grafana ")) + "list datasources", 0, 0);
    },

    renderResult(result, _opts, theme) {
      const ds = (result.details as any)?.datasources ?? [];
      return new Text(
        theme.fg("success", `${ds.length} datasource${ds.length !== 1 ? "s" : ""}`),
        0,
        0,
      );
    },
  });

  // -------------------------------------------------------------------------
  // Tool: grafana_query (instant)
  // -------------------------------------------------------------------------

  pi.registerTool({
    name: "grafana_query",
    label: "Grafana Query",
    description: `Execute an instant PromQL query against a Grafana Prometheus datasource. Returns the current value(s) for the expression. Output is truncated to ${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)} if large.`,
    promptSnippet: "Run an instant PromQL query against Grafana Prometheus",
    parameters: Type.Object({
      datasource_id: Type.Number({
        description:
          "Numeric Grafana datasource ID. Use grafana_datasources to list available IDs. The main Prometheus datasource is typically id=4.",
      }),
      query: Type.String({
        description: "PromQL expression, e.g. sum(rate(http_requests_total[5m])) by (job)",
      }),
      time: Type.Optional(
        Type.String({
          description:
            "Evaluation timestamp as Unix epoch seconds or RFC3339. Defaults to now.",
        }),
      ),
    }),

    async execute(_id, params, signal) {
      const queryParams: Record<string, string> = { query: params.query };
      if (params.time) queryParams.time = params.time;

      const data = (await grafanaFetch(
        url,
        token,
        `/api/datasources/proxy/${params.datasource_id}/api/v1/query`,
        queryParams,
        signal,
      )) as any;

      if (data?.status !== "success") {
        throw new Error(
          `Prometheus query failed: ${data?.error ?? data?.status ?? JSON.stringify(data)}`,
        );
      }

      const formatted = formatPrometheusResult(data.data);
      const truncation = truncateHead(formatted, {
        maxLines: DEFAULT_MAX_LINES,
        maxBytes: DEFAULT_MAX_BYTES,
      });

      let text = truncation.content;
      if (truncation.truncated) {
        text += `\n\n[Output truncated: ${truncation.outputLines}/${truncation.totalLines} lines shown]`;
      }

      return {
        content: [{ type: "text", text }],
        details: {
          query: params.query,
          datasource_id: params.datasource_id,
          resultType: data.data?.resultType,
          seriesCount: data.data?.result?.length ?? 0,
          truncated: truncation.truncated,
        },
      };
    },

    renderCall(args, theme) {
      return new Text(
        theme.fg("toolTitle", theme.bold("Grafana ")) +
          theme.fg("accent", "query ") +
          theme.fg("muted", `ds=${args.datasource_id} `) +
          args.query,
        0,
        0,
      );
    },

    renderResult(result, _opts, theme) {
      const d = result.details as any;
      if (result.isError) return new Text(theme.fg("error", "Query failed"), 0, 0);
      let text = theme.fg("success", `${d?.seriesCount ?? "?"} series`);
      if (d?.resultType) text += theme.fg("muted", ` (${d.resultType})`);
      if (d?.truncated) text += theme.fg("warning", " truncated");
      return new Text(text, 0, 0);
    },
  });

  // -------------------------------------------------------------------------
  // Tool: grafana_query_range
  // -------------------------------------------------------------------------

  pi.registerTool({
    name: "grafana_query_range",
    label: "Grafana Range Query",
    description: `Execute a range PromQL query against a Grafana Prometheus datasource, returning a time series. Output is truncated to ${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)} if large.`,
    promptSnippet: "Run a range PromQL query (time series) against Grafana Prometheus",
    parameters: Type.Object({
      datasource_id: Type.Number({
        description: "Numeric Grafana datasource ID. Use grafana_datasources to find it.",
      }),
      query: Type.String({
        description: "PromQL expression",
      }),
      start: Type.String({
        description:
          "Start of the time range as Unix epoch seconds or RFC3339, e.g. '1700000000' or '2024-11-01T00:00:00Z'",
      }),
      end: Type.String({
        description: "End of the time range as Unix epoch seconds or RFC3339",
      }),
      step: Type.String({
        description:
          "Query resolution step as a duration string or seconds, e.g. '60', '5m', '1h'. Smaller steps return more data points.",
      }),
    }),

    async execute(_id, params, signal) {
      const data = (await grafanaFetch(
        url,
        token,
        `/api/datasources/proxy/${params.datasource_id}/api/v1/query_range`,
        {
          query: params.query,
          start: params.start,
          end: params.end,
          step: params.step,
        },
        signal,
      )) as any;

      if (data?.status !== "success") {
        throw new Error(
          `Prometheus range query failed: ${data?.error ?? data?.status ?? JSON.stringify(data)}`,
        );
      }

      const formatted = formatPrometheusResult(data.data);
      const truncation = truncateHead(formatted, {
        maxLines: DEFAULT_MAX_LINES,
        maxBytes: DEFAULT_MAX_BYTES,
      });

      let text = truncation.content;
      if (truncation.truncated) {
        text += `\n\n[Output truncated: ${truncation.outputLines}/${truncation.totalLines} lines shown. Use a larger step or narrower time range to reduce output.]`;
      }

      const seriesCount = data.data?.result?.length ?? 0;
      const pointsPerSeries =
        seriesCount > 0 ? (data.data?.result?.[0]?.values?.length ?? 0) : 0;

      return {
        content: [{ type: "text", text }],
        details: {
          query: params.query,
          datasource_id: params.datasource_id,
          start: params.start,
          end: params.end,
          step: params.step,
          resultType: data.data?.resultType,
          seriesCount,
          pointsPerSeries,
          truncated: truncation.truncated,
        },
      };
    },

    renderCall(args, theme) {
      return new Text(
        theme.fg("toolTitle", theme.bold("Grafana ")) +
          theme.fg("accent", "range ") +
          theme.fg("muted", `ds=${args.datasource_id} step=${args.step} `) +
          args.query,
        0,
        0,
      );
    },

    renderResult(result, _opts, theme) {
      const d = result.details as any;
      if (result.isError) return new Text(theme.fg("error", "Query failed"), 0, 0);
      let text = theme.fg("success", `${d?.seriesCount ?? "?"} series`);
      if (d?.pointsPerSeries) text += theme.fg("muted", ` × ${d.pointsPerSeries} pts`);
      if (d?.truncated) text += theme.fg("warning", " truncated");
      return new Text(text, 0, 0);
    },
  });
}
