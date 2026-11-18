import type { ParamDefinition, ParamValue, ParamValues } from "./index.js";
import type { ElementType, TimelineElement } from "../timeline/index.js";
export type ElementParamDefinition<TKey extends string = string> = ParamDefinition<TKey> & {
    read?: ({ element }: {
        element: TimelineElement;
    }) => ParamValue | null;
    write?: ({ element, value, }: {
        element: TimelineElement;
        value: ParamValue;
    }) => TimelineElement;
};
export declare function buildDefaultParamValues(params: readonly ParamDefinition[]): ParamValues;
export declare class DefinitionRegistry<TKey extends string, TDefinition> {
    private definitions;
    private entityName;
    constructor(entityName: string);
    register({ key, definition, }: {
        key: TKey;
        definition: TDefinition;
    }): void;
    has(key: TKey): boolean;
    get(key: TKey): TDefinition;
    getAll(): TDefinition[];
}
export declare const elementParamRegistry: DefinitionRegistry<"audio" | "video" | "image" | "text" | "graphic" | "effect" | "sticker", readonly ElementParamDefinition<string>[]>;
export declare function getElementParams({ element, }: {
    element: TimelineElement;
}): readonly ElementParamDefinition[];
export declare function getBuiltInElementParams({ type, }: {
    type: ElementType;
}): readonly ElementParamDefinition[];
export declare function getElementParam({ element, key, }: {
    element: TimelineElement;
    key: string;
}): ElementParamDefinition | null;
export declare function readElementParamValue({ element, param, }: {
    element: TimelineElement;
    param: ElementParamDefinition;
}): ParamValue | null;
export declare function writeElementParamValue({ element, param, value, }: {
    element: TimelineElement;
    param: ElementParamDefinition;
    value: ParamValue;
}): TimelineElement;
export declare function buildElementParamValues({ element, }: {
    element: TimelineElement;
}): ParamValues;
