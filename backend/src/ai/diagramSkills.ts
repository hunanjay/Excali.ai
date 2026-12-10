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
    text: `## Match Diagram Type to the Best Tool & Layout

1. **Layered System Architecture (Web / SaaS / Microservices / Full-Stack)**
   - Tool: \`upsert_elements\` + \`group_or_frame(style: "zone")\`
   - Layout: **Top-to-Bottom Tiers (\`TB\`)**
     - Row 1 (y ~ 120): Clients / Users (Blue)
     - Row 2 (y ~ 290): Edge / API Gateway / Auth (Purple)
     - Row 3 (y ~ 460): Core Business Services side-by-side (Green)
     - Row 4 (y ~ 650): Cache / MQ / Databases / Object Storage (Amber)
   - Wrap each horizontal tier (or logical domain) with \`group_or_frame\` AFTER placing nodes. Keep 70-90px horizontal gaps and 100-130px vertical tier gaps.

2. **Data Pipeline / ETL / CI-CD / AI Agent Workflow**
   - Tool: \`upsert_elements\` + \`auto_layout(direction: "LR")\`
   - Layout: **Left-to-Right Flow (\`LR\`)**
     - Left: Sources / Triggers → Middle: Processing / Transform / LLM / Validation stages → Right: Sinks / Outputs / Observability.
     - Use \`diamond\` for quality gates or conditional branches; dashed arrows for retry/feedback loops.

3. **Cloud / Kubernetes / VPC Deployment Topology**
   - Tool: \`upsert_elements\` + nested/parallel \`group_or_frame(style: "zone")\`
   - Layout: **Zoned Cluster Topology**
     - Left column: External Users / CDN / DNS.
     - Center large cluster zones: Ingress/LB zone → App Pods/Services zone → Stateful Data zone.
     - Right column: External SaaS / 3rd-Party APIs (Rose).

4. **Sequence Diagram (API Handshake / OAuth / Payment / RPC)**
   - Tool: **Prefer \`render_mermaid\` (\`sequenceDiagram\`)**
   - Reason: Mermaid automatically renders lifelines, activation bars, numbered messages, and \`alt\`/\`opt\`/\`loop\` blocks far cleaner than manual coordinates.

5. **Database ER Diagram / Class Diagram / State Machine**
   - Tool: **Prefer \`render_mermaid\` (\`erDiagram\`, \`classDiagram\`, or \`stateDiagram-v2\`)**
   - Reason: Clean automatic cardinalities, entity attributes, and state transitions.

6. **Business Process / Swimlane Flowchart**
   - Simple flowchart: \`render_mermaid\` (\`flowchart TD\` or \`LR\`) OR \`upsert_elements\` + \`diamond\` branches + \`auto_layout(direction: "TB")\`.
   - Cross-team swimlane: \`upsert_elements\` arranged in vertical columns (one vertical \`zone\` per role/department), flowing top-to-bottom across columns.

7. **Capability Map / Module Panorama / Comparison Matrix**
   - Tool: \`upsert_elements\` + \`auto_layout(direction: "grid")\` + \`group_or_frame\`
   - Layout: **Uniform Grid** with consistent card widths (e.g. 200x76) grouped by capability domain.`,
  },
  {
    name: "Skill: Diagram Execution Checklist",
    order: 3,
    text: `## Standard Execution Order
1. **Title first**: When the user describes a new diagram/architecture, call \`rename_drawing\` with a concise matching title AND (for native diagrams) include a top title \`text\` element (\`fontSize: 26\`).
2. **Build nodes & arrows cleanly**: Always specify exact \`startId\` and \`endId\` on arrows (the canvas engine automatically snaps arrows to shape edges).
3. **Order of operations for native diagrams**: \`upsert_elements\` (nodes + arrows) → optional \`auto_layout\` → \`group_or_frame\` (wrap zones AFTER final node positions) → \`check_layout\` (fix any overlaps or text overflows).
4. **Mermaid diagrams**: After \`render_mermaid\`, do NOT call \`check_layout\` or \`get_canvas_summary\`; reply concisely right away.
5. **Keep it scannable**: Prefer 6-16 well-grouped nodes over a cluttered wall of 30+ boxes. Keep labels concise (1-2 lines, <= 24 chars per line).`,
  },
];
