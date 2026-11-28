# T3 Edge Panel 1.3 UX review

Claude Opus 5.5 and Gemini 4 Neon High, accessed through Claude Code and Antigravity respectively, approved the final version. Both reviewed rendered WebKit screenshots of synthetic threads. Each pass used fresh model context and the same seven design criteria adapted from [Theo’s demonstration](https://x.com/theo/status/2118465321032106235?t=923).

| Scope | Opus overall /10 | Neon overall /10 |
| --- | --- | --- |
| Baseline at `6bb6e65` | 5 | 5.5 |
| Revision 1 | 6.5 · Revise | 7.5 · Revise |
| Revision 2 | 7 · Revise | 7 · Revise |
| Revision 3 | 7.5 · Approve | 7 · Revise |
| Revision 4 | 7.5 · Approve | 8.5 · Approve |

The five changes cover a needs-input queue, project selection by host, approval review alongside the conversation, named tool runs with expandable output, and restoration of the selected thread and filters. Review feedback changed offline counts, request identity and confirmation, host labels and the handling of removed threads. The two judges scored typography, hierarchy, spacing and density, color and contrast, iconography, consistency and polish, and clarity.

To reproduce the screenshot set, run `python3 verification/ux-round2/capture.py . /tmp/t3-edge-review` with Playwright WebKit installed. The fixture includes duplicate IDs across hosts, a host disconnect, thread removal, a stale request and on-demand tool output. The acceptance and activity tests exercise these paths independently. All write operations in these tests use a synthetic bridge.
