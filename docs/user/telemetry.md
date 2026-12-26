# Usage data and diagnostics

Ada doesn't collect product usage data. It has no analytics or crash reporting, and nothing on your
machines reports to the upstream project. Diagnostics leave a server only when you send
them to your own receiver.

The provider CLIs Ada runs report to their own vendors. To turn that off, see
[Provider privacy](./provider-privacy.md).

## Local logs

Local logs stay on the machine that wrote them: the desktop app and servers keep them under
`~/.t3/userdata/logs` (the Linux background service log is `boot-service.log`), and rotated local
trace files are summarized by `ada trace summary` ([Diagnostics](./diagnostics.md)).

## Export diagnostics to your own receiver

To send traces, metrics, or logs to an OpenTelemetry receiver, open
**Settings > Maintenance > Diagnostics**, select an environment, and enter each signal's OTLP HTTP
endpoint under **OpenTelemetry export** (for example `http://localhost:4318/v1/traces`). Save, then
restart that environment's server. The receiver must be reachable from the server's machine.
**Test** sends an empty export from the server to check an endpoint before or after you save it;
saved endpoints are checked when the section opens. Checks send authentication headers only to
the signal's currently running endpoint and do not follow redirects. To check a new endpoint
that requires authentication, save it and restart the server first.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` environment variables override the saved
settings. An overridden signal shows **Set by environment** and names the variable that set it, and its
**Test** checks the running endpoint instead of the field. Saved endpoints are sent without headers
(neither `T3CODE_OTLP_HEADERS` nor `OTEL_EXPORTER_OTLP_*HEADERS`). For a receiver that needs
authentication, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with
`OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching
`OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`. Set `T3CODE_OTLP_PROTOCOL=http/protobuf` (or
`OTEL_EXPORTER_OTLP_PROTOCOL` for an `OTEL_EXPORTER_OTLP_*` endpoint) for receivers that do not
accept JSON.
