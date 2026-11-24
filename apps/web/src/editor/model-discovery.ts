import type { ModelInfo } from "../api";
// Discovery only. Existing-node labels, ports, contracts and history must always
// resolve against the full catalog, including result-only operations.
export function modelCreatable(model: Pick<ModelInfo, "creatable">): boolean {
  return model.creatable !== false;
}
