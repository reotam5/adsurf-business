import { BaseNode } from "./base-node.js";

export type ColorNodeParams = {
  color: string;
};

export class ColorNode extends BaseNode<ColorNodeParams> {}
