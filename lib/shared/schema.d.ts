import type { Static, TSchema } from "typebox";
export type { Static, TSchema };
export declare const SECRET_MASK = "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
export declare function ensureSchemaFormats(): void;
export type PhiliaWidgetKind = "text" | "password" | "number" | "port" | "select" | "multiselect" | "checkbox" | "tags" | "url" | "hidden" | "object" | "object-list" | "kv-map";
export interface PhiliaFieldAction {
    id: string;
    label: string;
    kind: "probe";
    targetField?: string;
}
export interface PhiliaOptionItem {
    label: string;
    value: string | number | boolean;
    description?: string;
}
export interface PhiliaFieldCondition {
    path: string;
    equals?: unknown;
    notEquals?: unknown;
    in?: unknown[];
}
export interface PhiliaFieldLock {
    when?: PhiliaFieldCondition | PhiliaFieldCondition[];
    targetPath: string;
    value: unknown;
    reason?: string;
}
export interface PhiliaFieldVariant {
    when: PhiliaFieldCondition | PhiliaFieldCondition[];
    schema: PhiliaJsonSchema;
}
export interface PhiliaSchemaExt {
    title?: string;
    prompt?: string;
    description?: string;
    placeholder?: string;
    widget?: PhiliaWidgetKind;
    options?: PhiliaOptionItem[];
    source?: string;
    allowCustom?: boolean;
    customPrompt?: string;
    customSeparator?: string;
    customTransform?: "socket-uri" | "trim";
    secret?: boolean;
    omitIfEmpty?: boolean;
    readonly?: boolean;
    skipInWizard?: boolean;
    autoGenerate?: "ulid";
    group?: string;
    order?: number;
    when?: PhiliaFieldCondition | PhiliaFieldCondition[];
    locks?: PhiliaFieldLock[];
    variants?: PhiliaFieldVariant[];
    actions?: PhiliaFieldAction[];
}
export interface PhiliaJsonSchema {
    $schema?: string;
    type?: string | string[];
    title?: string;
    description?: string;
    default?: unknown;
    const?: unknown;
    enum?: unknown[];
    format?: string;
    pattern?: string;
    minLength?: number;
    maxLength?: number;
    minimum?: number;
    maximum?: number;
    minItems?: number;
    maxItems?: number;
    items?: PhiliaJsonSchema;
    properties?: Record<string, PhiliaJsonSchema>;
    required?: string[];
    additionalProperties?: boolean | PhiliaJsonSchema;
    anyOf?: PhiliaJsonSchema[];
    oneOf?: PhiliaJsonSchema[];
    allOf?: PhiliaJsonSchema[];
    "x-philia"?: PhiliaSchemaExt;
    [key: string]: unknown;
}
export declare function splitPointer(pointer: string): string[];
export declare function joinPointer(segments: string[]): string;
export declare function resolvePointerSegments(pathExpr: string, parentSegments: string[]): string[];
export declare function getBySegments(root: unknown, segments: string[]): unknown;
export declare function setBySegments(root: Record<string, any>, segments: string[], value: unknown): void;
export declare function deleteBySegments(root: Record<string, any>, segments: string[]): void;
export declare function evaluateCondition(cond: PhiliaFieldCondition | PhiliaFieldCondition[] | undefined, rootData: unknown, parentSegments?: string[]): boolean;
export declare function resolveEffectiveFieldSchema(fieldSchema: PhiliaJsonSchema, rootData: unknown, parentSegments?: string[]): PhiliaJsonSchema | undefined;
export interface ActiveFieldLock {
    value: unknown;
    reason?: string;
}
export declare function collectActiveLocks(rootSchema: PhiliaJsonSchema, rootData: unknown): Map<string, ActiveFieldLock>;
export declare function formatSocketCustomItem(raw: string): string;
export declare function normalizeConfigWithSchema<T extends Record<string, any>>(rootSchema: PhiliaJsonSchema, rawData: T, opts?: {
    isCreate?: boolean;
    applyDefaults?: boolean;
}): T;
export interface SchemaValidationIssue {
    path: string;
    message: string;
}
export declare function validateConfigSchema(rootSchema: PhiliaJsonSchema, data: unknown): {
    valid: boolean;
    errors: SchemaValidationIssue[];
};
export declare function redactConfigSecrets<T>(rootSchema: PhiliaJsonSchema, config: T): T;
export declare function restoreRedactedSecrets<T>(rootSchema: PhiliaJsonSchema, incoming: T, existingOnDisk: Record<string, any> | undefined): T;
export declare function buildDefaultFromSchema(node: PhiliaJsonSchema): any;
export declare function clearSecretMasks<T>(node: PhiliaJsonSchema | undefined, value: T): T;
export declare function detectUnsupportedComplexSchema(node: PhiliaJsonSchema): string | null;
export declare function getFallbackPhiliaRpcSchema(connectType: "Impl" | "App"): PhiliaJsonSchema;
export declare function getFallbackProjectSchema(kind: "impl" | "app", typeName: string): PhiliaJsonSchema;
