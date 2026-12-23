import { DefinitionRegistry } from "../params/registry.js";
import type { GraphicDefinition } from "./types.js";

export class GraphicsRegistry extends DefinitionRegistry<string, GraphicDefinition> {
  constructor() {
    super("graphic");
  }
}

export const graphicsRegistry = new GraphicsRegistry();
