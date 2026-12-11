import type { SystemPromptSection } from "@hunanjay/oh-core";

/**
 * Structured diagramming skills injected as static, KV-cache-friendly
 * SystemPromptSections into OpenHarness.
 */
export const DIAGRAM_SKILL_SECTIONS: readonly SystemPromptSection[] = [
  {
    name: "Skill: Element Vocabulary & Visual Grammar",
    order: 1,
    text: `## Available Elements (upsert_elements / group_or_frame)

Choose the right shape for each semantic role:
- \`rectangle\` (default 180-230 x 64-86, \`roundness: true\`): Services, APIs, UI pages, workers, queues, caches, databases, modules.
- \`ellipse\` (140-180 x 64-76): Users/actors, start/end terminators, external entry points.
- \`diamond\` (150-190 x 96-116): Decision gates, routers, conditional branches, load balancers. Keep labels very short (2-6 words) so text fits inside the diamond.
- \`text\` (no border): Diagram title at top (\`fontSize: 24-28\`), subtitles, annotations, legend labels (\`fontSize: 14-16\`).
- \`arrow\` (\`startId\` + \`endId\`, optional concise \`label\`):
  - \`strokeStyle: "solid"\` for synchronous calls (HTTP/gRPC/SQL/direct flow).
  - \`strokeStyle: "dashed"\` for asynchronous events, pub/sub, webhooks, callbacks, or optional dependencies.
- \`line\` (\`strokeStyle: "dashed"\` or \`"dotted"\`): Subtle dividers or swimlane separators.
- \`group_or_frame\`:
  - \`style: "zone"\` (preferred for architecture tiers, VPCs, domains, swimlanes): soft dashed background box placed behind inner nodes with a top-left title.
  - \`style: "frame"\`: formal Excalidraw frame for slides or exportable sub-diagrams.

## Semantic Color Palette (\`fillStyle: "solid"\`)
- Client / Frontend / Actor: \`backgroundColor: "#dbeafe"\`, \`strokeColor: "#2563eb"\` (Blue)
- Gateway / Orchestrator / AI / Control Plane: \`backgroundColor: "#f3e8ff"\`, \`strokeColor: "#9333ea"\` (Purple)
- Core Business Services / Compute: \`backgroundColor: "#dcfce7"\`, \`strokeColor: "#16a34a"\` (Green)
- Data / DB / Cache / Queue / Storage: \`backgroundColor: "#fef3c7"\`, \`strokeColor: "#d97706"\` (Amber)
- External 3rd-Party / Security / Alert: \`backgroundColor: "#ffe4e6"\`, \`strokeColor: "#e11d48"\` (Rose)
- Infrastructure / Zone Background / Neutral: \`backgroundColor: "#f1f5f9"\`, \`strokeColor: "#475569"\` (Slate)`,
  },
  {
    name: "Skill: Architecture Archetypes & Layout Playbook",
    order: 2,
    text: `## Match Diagram Type to the Best Official @excalidraw/cli Tool

1. **Layered System Architecture / Microservices / Multi-Agent / Cloud Topology / Data Pipeline**
   - Tool: **ALWAYS prefer \`create_diagram\`** (powered by official \`@excalidraw/cli diagram\`)!
   - Pass semantic \`groups\`, \`nodes\` (with \`kind\`: \`client\`, \`service\`, \`database\`, \`queue\`, \`external\`, \`decision\`, \`terminal\`, \`note\`), and \`edges\`.
   - Use \`direction: "DOWN"\` for layered architectures and \`direction: "RIGHT"\` for pipelines/workflows.
   - Official CLI automatically lays out elbow arrows, real font sizing, semantic colors, and runs layout check!

2. **ER Diagrams / Sequence Diagrams / Class Diagrams / State Machines / Mind Maps / Gantt / Timelines**
   - Tool: **ALWAYS prefer \`render_mermaid\`** (powered by official \`@excalidraw/cli mermaid\` v3.6)!
   - All of these (\`erDiagram\`, \`sequenceDiagram\`, \`classDiagram\`, \`stateDiagram-v2\`, \`mindmap\`, \`gantt\`, \`timeline\`, \`flowchart\`) convert into **100% native editable Excalidraw vector shapes** with real font metrics and built-in layout checking!

3. **Incremental Edits / Refinements on an Existing Canvas**
   - Tool: \`read_selected_elements\` / \`get_canvas_summary\` → \`upsert_elements\` / \`delete_elements\` / \`auto_layout\` / \`group_or_frame\` → \`check_layout\`.`,
  },
  {
    name: "Skill: Diagram Execution Checklist",
    order: 3,
    text: `## Standard Execution Order
1. **Be fast & decisive**: Keep internal reasoning very brief. For ANY new diagram, call \`rename_drawing\` + \`create_diagram\` (for architecture/pipelines) or \`render_mermaid\` (for ER/sequence/class/state/mindmap/gantt) directly — do NOT hand-calculate pixel coordinates with \`upsert_elements\`!
2. **Built-in official check**: Both \`create_diagram\` and \`render_mermaid\` already return \`layoutIssues\` from the official Excalidraw layout checker. If \`layoutIssues\` is empty, reply concisely right away without extra redundant checks!
3. **Keep it scannable**: Prefer 6-18 well-grouped nodes over a cluttered wall of 30+ boxes. Keep labels concise (<= 20 chars per line).`,
  },
];
