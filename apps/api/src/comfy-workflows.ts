// Graph templates from the user's own exported ComfyUI workflows (converted UI->API,
// validated against the live server's object_info). Pruning selects exactly the
// model node the app's picker chose - submitting the raw graph would fan out to
// every alternative model node = multiple paid generations per click.
import { readFileSync } from "node:fs";

export type WorkflowKind = "character" | "prop" | "video";

const DIR = process.env.COMFY_GRAPH_DIR || "/opt/adsurf-repo/comfyui-dev/api-graphs";
const FILE: Record<WorkflowKind, string> = {
  character: "api-adsurf-character-sheet-b1a5af0a.json",
  prop: "api-adsurf-prop-sheet-5d9e9407.json",
  video: "api-adsurf-video-342db361.json",
};

// App image-model id -> KIE node class, per workflow (grounded in his exported graphs).
// NOTE: char graph's grok node is grok_imagine_IMAGE_TO_IMAGE (his saved node);
// prop graph's grok node is grok_imagine_image_2_0_IMAGE_EDIT. Kept distinct on purpose.
const MODEL_NODE_CLASS: Record<WorkflowKind, Record<string, string>> = {
  character: {
    "nano-banana-pro": "KIE_Next_nano_banana_pro_beaae398",
    "4o-image-api": "KIE_Next_Generate_4o_Image_57c08c59",
    "grok-imagine-image-2-0/image-edit": "KIE_Next_grok_imagine_image_to_image_c82e9a22",
  },
  prop: {
    "nano-banana-pro": "KIE_Next_nano_banana_pro_beaae398",
    "4o-image-api": "KIE_Next_Generate_4o_Image_57c08c59",
    "grok-imagine-image-2-0/image-edit": "KIE_Next_grok_imagine_image_2_0_image_edit_e6b2538b",
  },
  video: { "bytedance/seedance-2-5": "KIE_Next_bytedance_seedance_2_5_7fb61065" },
};

// KIE node classes that spend provider credits when executed (generation/LLM/video).
const PAID_PREFIX = /^KIE_Next_(?!Persistent_Preview|Save_Video|Upload_Image)/;

export function loadTemplate(kind: WorkflowKind): Record<string, any> {
  return JSON.parse(readFileSync(`${DIR}/${FILE[kind]}`, "utf-8"));
}

function isLink(v: any): v is [string, number] {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === "string";
}

// Keep: ancestors of the selected paid node(s) + the selected node(s) + their
// output chain (preview/save/encode descendants). Drop sibling paid model nodes
// and anything feeding only them.
export function pruneToSelectedModel(kind: WorkflowKind, modelId: string): Record<string, any> {
  const graph = loadTemplate(kind);
  const wantedClass = MODEL_NODE_CLASS[kind][modelId];
  if (!wantedClass) throw new Error(`workflow ${kind}: no node for app model ${modelId}`);

  if (kind === "video") return graph; // single-model graph, two paid stages both required

  const paidNodes = Object.entries(graph).filter(([, n]) => PAID_PREFIX.test(n.class_type));
  const selected = paidNodes.filter(([, n]) => n.class_type === wantedClass).map(([id]) => id);
  // The GPT prompt-writer node (LLM) is shared infrastructure, not an alternative.
  const shared = paidNodes.filter(([, n]) => n.class_type.includes("GPT_6_Luna")).map(([id]) => id);
  if (!selected.length) throw new Error(`workflow ${kind}: node ${wantedClass} not in graph`);
  const dropped = paidNodes.map(([id]) => id).filter((id) => ![...selected, ...shared].includes(id));

  // ancestors of kept nodes
  const keep = new Set<string>([...selected, ...shared]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of [...keep]) {
      for (const v of Object.values(graph[id].inputs)) {
        if (isLink(v) && !keep.has(v[0])) { keep.add(v[0]); grew = true; }
      }
    }
  }
  // output descendants of selected nodes (preview/save nodes hanging off the model)
  grew = true;
  while (grew) {
    grew = false;
    for (const [id, n] of Object.entries(graph)) {
      if (keep.has(id)) continue;
      if (dropped.includes(id)) continue;
      const feeds = Object.values(n.inputs).some((v) => isLink(v) && keep.has(v[0]));
      const isOutput = /Preview|Save|Encode|Format/.test((n as any).class_type);
      if (feeds && isOutput) { keep.add(id); grew = true; }
    }
  }
  const pruned: Record<string, any> = {};
  for (const id of keep) pruned[id] = graph[id];
  // strip links pointing at dropped nodes
  for (const n of Object.values(pruned)) {
    for (const [k, v] of Object.entries(n.inputs)) {
      if (isLink(v) && !keep.has(v[0])) delete n.inputs[k];
    }
  }
  return pruned;
}

// --- route-side graph preparation -------------------------------------------
// Grounded substitution targets (verified against link tables):
//   char: LoadImage "12" = FACE (image0), LoadImage "26" = OUTFIT (image1) -> Batch "30" -> GPT "50"
//   prop: LoadImage "20"/"22" = reference images -> Batch "19" -> GPT
//   video: LoadImage nodes -> Batch "9" -> seedance "18"
export function setLoadImageFile(graph: Record<string, any>, nodeId: string, filename: string): void {
  const n = graph[nodeId];
  if (!n || n.class_type !== "LoadImage") throw new Error(`graph: node ${nodeId} is not LoadImage`);
  n.inputs.image = filename;
}

export const CHAR_FACE_NODE = "12";
export const CHAR_OUTFIT_NODE = "26";
export const PROP_REF_NODES = ["20", "22"]; // extend by cloning nodes if user selects >2 refs

// Text-outfit for character sheets: his exported char workflow has NO text path
// (GPT images come only from the LoadImage batch). Faithful execution cannot
// reproduce the app-side text-outfit extension. Explicitly not implemented -
// do NOT silently drop the option or fall back to the direct-Kie code path.
export function assertCharacterInputs(outfitImageProvided: boolean, outfitText?: string): void {
  if (!outfitImageProvided && outfitText && outfitText.trim()) {
    throw new Error("テキスト指定の衣装は現在のワークフローでは未対応です。衣装の参照画像を選んでください。");
  }
  if (!outfitImageProvided) throw new Error("衣装の参照画像を選んでください");
}
