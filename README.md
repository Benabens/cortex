<p align="center">
  <a href="https://cortexexam.com"><img src=".github/assets/banner.png" alt="Cortex" width="100%"></a>
</p>

<h3 align="center">Learns the format of an exam from past papers, then writes practice exams in that format.</h3>

<p align="center">
  <a href="https://cortexexam.com"><img src="https://img.shields.io/badge/live-cortexexam.com-2563eb" alt="Live"></a>
  <img src="https://img.shields.io/badge/Next.js_16-000000?logo=nextdotjs" alt="Next.js 16">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL">
  <img src="https://img.shields.io/badge/MCP-server-111827" alt="MCP server">
</p>

Most question generators produce generic quizzes that look nothing like the exam you will sit. Cortex starts from the other end: it reads a course's real past exams, extracts their structure (exercise types, grading weights, recurring traps, layout) and uses it as a template. The output is a PDF that looks like the real thing.

<p align="center">
  <img src=".github/assets/app.png" alt="Course overview in Cortex" width="85%">
</p>

## How it works

```mermaid
flowchart LR
    A[Course material<br/>and past exams] --> B[Ingestion<br/>text extraction, indexing]
    B --> C[Exam profile<br/>archetypes, weights, layout]
    C --> D[Generation<br/>multi-pass, LaTeX]
    D --> E{Verification<br/>by execution}
    E -->|proven| F[Exam PDF]
    E -->|rejected| D
    F --> G[Practice<br/>weak points, drills]
```

## Engineering highlights

| | |
|---|---|
| **Answers verified by execution** | Code runs in a sandbox with no network, numbers are compared with a tolerance, symbolic results are checked with sympy. When in doubt the verdict is `not_applicable`, never a false "proven". |
| **Tenant isolation by schema** | One PostgreSQL schema per user and course, with `search_path` set on the connection. Other users' data is not filtered out, it is not reachable. |
| **Cost guardrails that fail closed** | Every model call goes through one entry point with a global cap, per-user daily caps, quotas and rate limits. A missing setting never lifts a limit. |
| **Durable jobs** | Generations of 10 to 20 minutes run as supervised child processes with heartbeats, checkpoints and automatic requeue after a crash. |
| **Provider-agnostic LLM layer** | Switch provider with an environment variable; an eval bench compares models on quality, cost and run time. |
| **MCP server with OAuth** | The same account can be used from an AI assistant. |

## Where to look

| Path | Contents |
|---|---|
| [`cortex/lib/`](cortex/lib) | the engine: generation, verification, LLM layer, billing, auth |
| [`cortex/lib/mcp/`](cortex/lib/mcp) | MCP server |
| [`cortex/db/`](cortex/db) | database drivers, tenant context, migrations |
| [`cortex/app/`](cortex/app) · [`cortex/components/`](cortex/components) | pages, API routes, React components |
| [`cortex/tests/`](cortex/tests) · [`cortex/e2e/`](cortex/e2e) | unit and end-to-end tests |

**Stack:** Next.js 16 · React 19 · TypeScript · PostgreSQL · Auth.js · Stripe · tectonic (LaTeX to PDF) · Docker · Railway

## About this repository

This is the public copy of a private codebase, refreshed regularly. Deployment tooling, the admin console and a few proprietary modules are left out, so it is meant to be read rather than run. It contains no course material or past exams: each user uploads their own. Code comments are in French.

Source published for review. All rights reserved.
