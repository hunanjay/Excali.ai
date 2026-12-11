import { execFile } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

const CLI_BIN = path.resolve(
  __dirname,
  "../../node_modules/@excalidraw/cli/dist/main.js",
);

const getBrowserPath = (): string =>
  process.env.EXCALIDRAW_BROWSER_PATH ||
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  process.env.CHROME_PATH ||
  "/usr/bin/chromium-browser";

export interface ExcalidrawCliLayoutIssue {
  type: string;
  severity: "error" | "warning";
  elementIds: string[];
  message: string;
  source?: string;
}

export interface OfficialDiagramSpec {
  title?: string;
  direction?: "DOWN" | "RIGHT";
  style?: "excalidraw" | "clean";
  layerSpacing?: number;
  nodeSpacing?: number;
  groups?: Array<{ id: string; label: string }>;
  nodes: Array<{
    id: string;
    label: string;
    kind?:
      | "default"
      | "service"
      | "database"
      | "queue"
      | "client"
      | "external"
      | "warning"
      | "decision"
      | "terminal"
      | "note";
    group?: string;
  }>;
  edges: Array<{
    from: string;
    to: string;
    label?: string;
    kind?: "default" | "success" | "failure" | "warning" | "info";
    startArrowhead?: string | null;
    endArrowhead?: string | null;
  }>;
}

export interface CliSceneResult {
  elements: unknown[];
  files: Record<string, unknown>;
  layoutIssues: ExcalidrawCliLayoutIssue[];
  warnings?: string[];
}

const runCli = async (
  args: string[],
  signal?: AbortSignal,
  timeoutMs = 35_000,
): Promise<string> => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    EXCALIDRAW_BROWSER_PATH: getBrowserPath(),
  };

  try {
    const { stdout } = await execFileAsync(process.execPath, [CLI_BIN, ...args], {
      env,
      signal,
      timeout: timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    const detail = (e.stderr || e.stdout || e.message || "Excalidraw CLI failed").trim();
    throw new Error(detail.slice(0, 600));
  }
};

const parseJsonLoose = <T>(raw: string, fallback: T): T => {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const firstBrace = trimmed.indexOf("{");
    if (firstBrace >= 0) {
      try {
        return JSON.parse(trimmed.slice(firstBrace)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
};

export const runExcalidrawDiagram = async (
  spec: OfficialDiagramSpec,
  signal?: AbortSignal,
): Promise<CliSceneResult> => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "excali-cli-diag-"));
  const specPath = path.join(tmpDir, "spec.json");
  const outPath = path.join(tmpDir, "scene.excalidraw");
  try {
    await fs.writeFile(specPath, JSON.stringify(spec, null, 2), "utf8");
    const stdout = await runCli(
      ["diagram", specPath, "--out", outPath],
      signal,
    );
    const meta = parseJsonLoose<{
      layoutIssues?: ExcalidrawCliLayoutIssue[];
      warnings?: string[];
    }>(stdout, {});
    const sceneRaw = await fs.readFile(outPath, "utf8");
    const scene = JSON.parse(sceneRaw) as {
      elements?: unknown[];
      files?: Record<string, unknown>;
    };
    return {
      elements: Array.isArray(scene.elements) ? scene.elements : [],
      files: scene.files && typeof scene.files === "object" ? scene.files : {},
      layoutIssues: Array.isArray(meta.layoutIssues) ? meta.layoutIssues : [],
      warnings: Array.isArray(meta.warnings) ? meta.warnings : undefined,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
};

export const runExcalidrawMermaid = async (
  mermaidCode: string,
  options: {
    title?: string;
    style?: "excalidraw" | "clean";
  } = {},
  signal?: AbortSignal,
): Promise<CliSceneResult> => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "excali-cli-mmd-"));
  const mmdPath = path.join(tmpDir, "diagram.mmd");
  const outPath = path.join(tmpDir, "scene.excalidraw");
  try {
    await fs.writeFile(mmdPath, mermaidCode, "utf8");
    const args = ["mermaid", mmdPath, "--out", outPath];
    if (options.title) args.push("--title", options.title);
    if (options.style) args.push("--style", options.style);
    const stdout = await runCli(args, signal);
    const meta = parseJsonLoose<{
      layoutIssues?: ExcalidrawCliLayoutIssue[];
    }>(stdout, {});
    const sceneRaw = await fs.readFile(outPath, "utf8");
    const scene = JSON.parse(sceneRaw) as {
      elements?: unknown[];
      files?: Record<string, unknown>;
    };
    return {
      elements: Array.isArray(scene.elements) ? scene.elements : [],
      files: scene.files && typeof scene.files === "object" ? scene.files : {},
      layoutIssues: Array.isArray(meta.layoutIssues) ? meta.layoutIssues : [],
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
};

export const runExcalidrawCheck = async (
  elements: readonly unknown[],
  signal?: AbortSignal,
): Promise<{ issues: ExcalidrawCliLayoutIssue[]; total: number }> => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "excali-cli-chk-"));
  const scenePath = path.join(tmpDir, "scene.excalidraw");
  try {
    await fs.writeFile(
      scenePath,
      JSON.stringify({
        type: "excalidraw",
        version: 2,
        elements,
        appState: {},
        files: {},
      }),
      "utf8",
    );
    const stdout = await runCli(["check", scenePath], signal);
    const result = parseJsonLoose<{
      issues?: ExcalidrawCliLayoutIssue[];
      total?: number;
    }>(stdout, { issues: [], total: 0 });
    return {
      issues: Array.isArray(result.issues) ? result.issues : [],
      total: typeof result.total === "number" ? result.total : 0,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
};

export const runExcalidrawRenderPng = async (
  elements: readonly unknown[],
  files: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<string> => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "excali-cli-png-"));
  const scenePath = path.join(tmpDir, "scene.excalidraw");
  const pngPath = path.join(tmpDir, "preview.png");
  try {
    await fs.writeFile(
      scenePath,
      JSON.stringify({
        type: "excalidraw",
        version: 2,
        elements,
        appState: { viewBackgroundColor: "#ffffff" },
        files,
      }),
      "utf8",
    );
    await runCli(
      [
        "render",
        scenePath,
        "--out",
        pngPath,
        "--max-width",
        "1024",
        "--max-height",
        "1024",
      ],
      signal,
    );
    const buf = await fs.readFile(pngPath);
    return `data:image/png;base64,${buf.toString("base64")}`;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
};
