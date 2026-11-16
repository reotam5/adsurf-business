import { DefinitionRegistry } from "../params/registry.js";
import type { TransitionDefinition } from "./types.js";

export class TransitionsRegistry extends DefinitionRegistry<
	string,
	TransitionDefinition
> {
	constructor() {
		super("transition");
	}
}

export const transitionsRegistry = new TransitionsRegistry();
