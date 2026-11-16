import { DefinitionRegistry } from "../params/registry.js";
import type { FilterDefinition } from "./types.js";

export class FiltersRegistry extends DefinitionRegistry<
	string,
	FilterDefinition
> {
	constructor() {
		super("filter");
	}
}

export const filtersRegistry = new FiltersRegistry();
