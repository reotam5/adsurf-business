import { graphicsRegistry } from "../registry.js";
import { ellipseGraphicDefinition } from "./ellipse.js";
import { polygonGraphicDefinition } from "./polygon.js";
import { rectangleGraphicDefinition } from "./rectangle.js";
import { starGraphicDefinition } from "./star.js";

const defaultGraphicDefinitions = [
  rectangleGraphicDefinition,
  ellipseGraphicDefinition,
  polygonGraphicDefinition,
  starGraphicDefinition,
];

export function registerDefaultGraphics(): void {
  for (const definition of defaultGraphicDefinitions) {
    if (graphicsRegistry.has(definition.id)) {
      continue;
    }

    graphicsRegistry.register({
      key: definition.id,
      definition,
    });
  }
}

export { ellipseGraphicDefinition, polygonGraphicDefinition, rectangleGraphicDefinition, starGraphicDefinition };

export { STROKE_ALIGN_PARAM } from "./shared.js";
