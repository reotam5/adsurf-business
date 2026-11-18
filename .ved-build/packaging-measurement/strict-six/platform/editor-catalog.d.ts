export declare function getVideoEditorCatalog(): {
    masks: {
        type: string;
        name: string;
        keywords: string[];
        params: {
            dependencies?: {
                param: string;
                equals: import("../params/index.js").ParamValue;
            }[] | undefined;
            options?: {
                value: string;
                label: string;
            }[] | undefined;
            rangeUnits?: string | undefined;
            min?: number | undefined;
            max?: number | undefined;
            step?: number | undefined;
            unit?: "percent" | undefined;
            displayMultiplier?: number | undefined;
            admission?: {
                step: number;
                max?: number | undefined;
                min?: number | undefined;
                unit: string;
            } | undefined;
            display?: {
                min: number;
                max: number | undefined;
                step: number;
                multiplier: number;
                conversion: string;
            } | undefined;
            key: string;
            label: string;
            type: "number" | "boolean" | "color" | "font" | "select" | "text";
            default: string | number | boolean;
            keyframable: boolean;
        }[];
    }[];
    ops: ("clip.insert" | "clip.move" | "clip.split" | "clip.delete" | "clip.duplicate" | "clip.update" | "track.add" | "track.remove" | "track.toggle_mute" | "track.toggle_visibility" | "transition.add" | "transition.update" | "transition.remove" | "filter.add" | "filter.update_params" | "filter.remove" | "filter.reorder" | "filter.toggle" | "text.add" | "effect.add" | "effect.update_params" | "effect.remove" | "effect.reorder" | "effect.toggle" | "scene.create" | "scene.delete" | "scene.rename" | "scene.toggle_bookmark" | "scene.remove_bookmark" | "scene.update_bookmark" | "scene.move_bookmark" | "project.update_settings" | "media.add_asset" | "media.remove_asset" | "subtitle.update_cue" | "keyframe.upsert" | "keyframe.remove" | "keyframe.retime" | "keyframe.update_curve" | "keyframe.upsert_effect_param" | "keyframe.remove_effect_param" | "mask.add" | "mask.update_params" | "mask.remove" | "mask.toggle_inverted" | "mask.insert_freeform_point" | "mask.delete_freeform_points" | "clip.toggle_source_audio_separation" | "subtitle.import" | "timeline.paste" | "timeline.paste_keyframes")[];
    effects: {
        type: string;
        name: string;
        keywords: string[];
        params: {
            dependencies?: {
                param: string;
                equals: import("../params/index.js").ParamValue;
            }[] | undefined;
            options?: {
                value: string;
                label: string;
            }[] | undefined;
            rangeUnits?: string | undefined;
            min?: number | undefined;
            max?: number | undefined;
            step?: number | undefined;
            unit?: "percent" | undefined;
            displayMultiplier?: number | undefined;
            admission?: {
                step: number;
                max?: number | undefined;
                min?: number | undefined;
                unit: string;
            } | undefined;
            display?: {
                min: number;
                max: number | undefined;
                step: number;
                multiplier: number;
                conversion: string;
            } | undefined;
            key: string;
            label: string;
            type: "number" | "boolean" | "color" | "font" | "select" | "text";
            default: string | number | boolean;
            keyframable: boolean;
        }[];
    }[];
    filters: {
        type: string;
        name: string;
        keywords: string[];
        params: {
            dependencies?: {
                param: string;
                equals: import("../params/index.js").ParamValue;
            }[] | undefined;
            options?: {
                value: string;
                label: string;
            }[] | undefined;
            rangeUnits?: string | undefined;
            min?: number | undefined;
            max?: number | undefined;
            step?: number | undefined;
            unit?: "percent" | undefined;
            displayMultiplier?: number | undefined;
            admission?: {
                step: number;
                max?: number | undefined;
                min?: number | undefined;
                unit: string;
            } | undefined;
            display?: {
                min: number;
                max: number | undefined;
                step: number;
                multiplier: number;
                conversion: string;
            } | undefined;
            key: string;
            label: string;
            type: "number" | "boolean" | "color" | "font" | "select" | "text";
            default: string | number | boolean;
            keyframable: boolean;
        }[];
    }[];
    transitions: {
        type: string;
        name: string;
        keywords: string[];
        params: {
            dependencies?: {
                param: string;
                equals: import("../params/index.js").ParamValue;
            }[] | undefined;
            options?: {
                value: string;
                label: string;
            }[] | undefined;
            rangeUnits?: string | undefined;
            min?: number | undefined;
            max?: number | undefined;
            step?: number | undefined;
            unit?: "percent" | undefined;
            displayMultiplier?: number | undefined;
            admission?: {
                step: number;
                max?: number | undefined;
                min?: number | undefined;
                unit: string;
            } | undefined;
            display?: {
                min: number;
                max: number | undefined;
                step: number;
                multiplier: number;
                conversion: string;
            } | undefined;
            key: string;
            label: string;
            type: "number" | "boolean" | "color" | "font" | "select" | "text";
            default: string | number | boolean;
            keyframable: boolean;
        }[];
    }[];
};
