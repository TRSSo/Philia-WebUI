import Format from "typebox/format";
import Value from "typebox/value";
import { ulid } from "ulid";
export const SECRET_MASK = "••••••••";
let formatsInitialized = false;
export function ensureSchemaFormats() {
    if (formatsInitialized)
        return;
    formatsInitialized = true;
    const isUrl = (v) => {
        if (typeof v !== "string" || !v.trim())
            return false;
        try {
            new URL(v);
            return true;
        }
        catch {
            return false;
        }
    };
    Format.Set("url", isUrl);
    Format.Set("uri", isUrl);
    Format.Set("http-url", (v) => {
        if (!isUrl(v))
            return false;
        const p = new URL(v).protocol;
        return p === "http:" || p === "https:";
    });
    Format.Set("ws-url", (v) => {
        if (!isUrl(v))
            return false;
        const p = new URL(v).protocol;
        return p === "ws:" || p === "wss:";
    });
    Format.Set("ulid", (v) => typeof v === "string" && v.trim().length > 0);
}
ensureSchemaFormats();
export function splitPointer(pointer) {
    const trimmed = pointer.trim();
    if (!trimmed || trimmed === "/")
        return [];
    const normalized = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed.replace(/^\.\//, "");
    return normalized
        .split("/")
        .filter(Boolean)
        .map(seg => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
}
export function joinPointer(segments) {
    if (!segments.length)
        return "/";
    return `/${segments.map(s => s.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`;
}
export function resolvePointerSegments(pathExpr, parentSegments) {
    const trimmed = pathExpr.trim();
    if (trimmed.startsWith("./")) {
        return [...parentSegments, ...splitPointer(trimmed.slice(2))];
    }
    if (trimmed.startsWith("../")) {
        return [...parentSegments.slice(0, -1), ...splitPointer(trimmed.slice(3))];
    }
    return splitPointer(trimmed);
}
export function getBySegments(root, segments) {
    let cur = root;
    for (const seg of segments) {
        if (cur === null || cur === undefined || typeof cur !== "object")
            return undefined;
        cur = cur[seg];
    }
    return cur;
}
export function setBySegments(root, segments, value) {
    if (!segments.length)
        return;
    let cur = root;
    for (let i = 0; i < segments.length - 1; i++) {
        const key = segments[i];
        const nextSeg = segments[i + 1];
        const nextIsArrayIdx = /^\d+$/.test(nextSeg);
        if (Array.isArray(cur[key])) {
            if (!nextIsArrayIdx)
                cur[key] = {};
        }
        else if (cur[key] === null || typeof cur[key] !== "object") {
            cur[key] = nextIsArrayIdx ? [] : {};
        }
        cur = cur[key];
    }
    const lastKey = segments[segments.length - 1];
    if (Array.isArray(cur) && /^\d+$/.test(lastKey)) {
        cur[Number(lastKey)] = value;
    }
    else {
        cur[lastKey] = value;
    }
}
export function deleteBySegments(root, segments) {
    if (!segments.length)
        return;
    let cur = root;
    for (let i = 0; i < segments.length - 1; i++) {
        cur = cur?.[segments[i]];
        if (!cur || typeof cur !== "object")
            return;
    }
    delete cur[segments[segments.length - 1]];
}
export function evaluateCondition(cond, rootData, parentSegments = []) {
    if (!cond)
        return true;
    const list = Array.isArray(cond) ? cond : [cond];
    return list.every(item => {
        const target = getBySegments(rootData, resolvePointerSegments(item.path, parentSegments));
        if (item.equals !== undefined && target !== item.equals)
            return false;
        if (item.notEquals !== undefined && target === item.notEquals)
            return false;
        if (Array.isArray(item.in) && !item.in.includes(target))
            return false;
        return true;
    });
}
export function resolveEffectiveFieldSchema(fieldSchema, rootData, parentSegments = []) {
    const ext = fieldSchema["x-philia"];
    if (!evaluateCondition(ext?.when, rootData, parentSegments))
        return undefined;
    if (!ext?.variants?.length)
        return fieldSchema;
    for (const variant of ext.variants) {
        if (evaluateCondition(variant.when, rootData, parentSegments)) {
            const childExt = variant.schema["x-philia"];
            return {
                ...variant.schema,
                title: variant.schema.title ?? fieldSchema.title,
                description: variant.schema.description ?? fieldSchema.description,
                "x-philia": {
                    ...ext,
                    variants: undefined,
                    ...childExt,
                },
            };
        }
    }
    return undefined;
}
export function collectActiveLocks(rootSchema, rootData) {
    const locks = new Map();
    const walk = (node, segs) => {
        const ext = node["x-philia"];
        if (!evaluateCondition(ext?.when, rootData, segs.slice(0, -1)))
            return;
        if (ext?.locks) {
            for (const lk of ext.locks) {
                if (evaluateCondition(lk.when, rootData, segs)) {
                    const targetSegs = resolvePointerSegments(lk.targetPath, segs);
                    locks.set(joinPointer(targetSegs), { value: lk.value, reason: lk.reason });
                }
            }
        }
        if (node.properties) {
            for (const [k, child] of Object.entries(node.properties)) {
                const eff = resolveEffectiveFieldSchema(child, rootData, segs);
                if (eff)
                    walk(eff, [...segs, k]);
            }
        }
    };
    walk(rootSchema, []);
    return locks;
}
export function formatSocketCustomItem(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        return "";
    if (trimmed.startsWith("tcp://") ||
        trimmed.startsWith("unix://") ||
        trimmed.startsWith("file://") ||
        trimmed.startsWith("\\\\?\\pipe\\") ||
        trimmed.startsWith("\\\\.\\pipe\\") ||
        /^(?:Impl|App)[/\\]/i.test(trimmed)) {
        return trimmed;
    }
    return `file://${trimmed}`;
}
export function normalizeConfigWithSchema(rootSchema, rawData, opts = {}) {
    const plain = JSON.parse(JSON.stringify(rootSchema));
    const draft = structuredClone(rawData ?? {});
    const applyPass = () => {
        const locks = collectActiveLocks(plain, draft);
        for (const [ptr, lk] of locks) {
            setBySegments(draft, splitPointer(ptr), structuredClone(lk.value));
        }
        const walk = (node, segs, requiredInParent) => {
            const parentSegs = segs.slice(0, -1);
            const eff = segs.length ? resolveEffectiveFieldSchema(node, draft, parentSegs) : node;
            if (!eff) {
                if (segs.length)
                    deleteBySegments(draft, segs);
                return;
            }
            const ext = eff["x-philia"];
            const cur = segs.length ? getBySegments(draft, segs) : draft;
            if (opts.isCreate && ext?.autoGenerate === "ulid" && (cur === undefined || cur === "")) {
                setBySegments(draft, segs, ulid());
                return;
            }
            if ((opts.applyDefaults ?? opts.isCreate) && cur === undefined && eff.default !== undefined) {
                setBySegments(draft, segs, structuredClone(eff.default));
            }
            const afterVal = segs.length ? getBySegments(draft, segs) : draft;
            if (ext?.omitIfEmpty &&
                !requiredInParent &&
                (afterVal === "" ||
                    afterVal === undefined ||
                    afterVal === null ||
                    (Array.isArray(afterVal) && afterVal.length === 0))) {
                deleteBySegments(draft, segs);
                return;
            }
            if (eff.properties) {
                if (afterVal === undefined && !requiredInParent && !opts.isCreate)
                    return;
                const reqSet = new Set(eff.required ?? []);
                const entries = Object.entries(eff.properties).sort((a, b) => (a[1]["x-philia"]?.order ?? 100) - (b[1]["x-philia"]?.order ?? 100));
                for (const [k, child] of entries) {
                    walk(child, [...segs, k], reqSet.has(k));
                }
            }
        };
        walk(plain, [], true);
    };
    applyPass();
    applyPass();
    return draft;
}
export function validateConfigSchema(rootSchema, data) {
    ensureSchemaFormats();
    const plain = JSON.parse(JSON.stringify(rootSchema));
    const errors = [];
    if (!Value.Check(plain, data)) {
        for (const err of Value.Errors(plain, data)) {
            errors.push({ path: err.instancePath || "/", message: err.message });
        }
    }
    const checkVariants = (node, segs) => {
        if (!node.properties)
            return;
        const reqSet = new Set(node.required ?? []);
        for (const [key, prop] of Object.entries(node.properties)) {
            const nextSegs = [...segs, key];
            const eff = resolveEffectiveFieldSchema(prop, data, segs);
            if (!eff)
                continue;
            const val = getBySegments(data, nextSegs);
            if (val === undefined) {
                if (reqSet.has(key) && !eff["x-philia"]?.omitIfEmpty) {
                    errors.push({
                        path: joinPointer(nextSegs),
                        message: `缺少必填配置项 ${eff.title ?? key}`,
                    });
                }
                continue;
            }
            if (prop["x-philia"]?.variants?.length) {
                if (!Value.Check(eff, val)) {
                    errors.push({
                        path: joinPointer(nextSegs),
                        message: `${eff.title ?? key} 取值不符合当前模式要求`,
                    });
                }
            }
            if (eff.properties)
                checkVariants(eff, nextSegs);
        }
    };
    checkVariants(plain, []);
    const deduped = new Map();
    for (const item of errors) {
        deduped.set(`${item.path}::${item.message}`, item);
    }
    return { valid: deduped.size === 0, errors: [...deduped.values()] };
}
function isSecretSchemaNode(node) {
    const ext = node["x-philia"];
    return Boolean(ext?.secret || ext?.widget === "password" || node.format === "password");
}
export function redactConfigSecrets(rootSchema, config) {
    if (!config || typeof config !== "object")
        return config;
    const out = structuredClone(config);
    const walk = (node, segs) => {
        const eff = segs.length ? resolveEffectiveFieldSchema(node, out, segs.slice(0, -1)) : node;
        const target = eff ?? node;
        const val = segs.length ? getBySegments(out, segs) : out;
        if (val === undefined || val === null)
            return;
        if (isSecretSchemaNode(target)) {
            if (typeof val === "string" && val.length > 0)
                setBySegments(out, segs, SECRET_MASK);
            return;
        }
        if (Array.isArray(val) && target.items) {
            for (let idx = 0; idx < val.length; idx++) {
                walk(target.items, [...segs, String(idx)]);
            }
            return;
        }
        if (typeof val === "object" && !Array.isArray(val)) {
            if (target.properties) {
                for (const [k, child] of Object.entries(target.properties)) {
                    walk(child, [...segs, k]);
                }
            }
            if (target.additionalProperties && typeof target.additionalProperties === "object") {
                for (const k of Object.keys(val)) {
                    if (!target.properties?.[k]) {
                        walk(target.additionalProperties, [...segs, k]);
                    }
                }
            }
            for (const branch of [...(target.oneOf ?? []), ...(target.anyOf ?? [])]) {
                if (branch.properties) {
                    for (const [k, child] of Object.entries(branch.properties)) {
                        if (k in val)
                            walk(child, [...segs, k]);
                    }
                }
            }
        }
    };
    walk(rootSchema, []);
    return out;
}
export function restoreRedactedSecrets(rootSchema, incoming, existingOnDisk) {
    if (!incoming || typeof incoming !== "object" || !existingOnDisk)
        return incoming;
    const out = structuredClone(incoming);
    const walk = (node, segs) => {
        const eff = segs.length ? resolveEffectiveFieldSchema(node, out, segs.slice(0, -1)) : node;
        const target = eff ?? node;
        const val = segs.length ? getBySegments(out, segs) : out;
        if (isSecretSchemaNode(target)) {
            if (val === SECRET_MASK) {
                const oldVal = getBySegments(existingOnDisk, segs);
                if (typeof oldVal === "string")
                    setBySegments(out, segs, oldVal);
                else
                    deleteBySegments(out, segs);
            }
            return;
        }
        if (Array.isArray(val) && target.items) {
            for (let idx = 0; idx < val.length; idx++) {
                walk(target.items, [...segs, String(idx)]);
            }
            return;
        }
        if (val && typeof val === "object" && !Array.isArray(val)) {
            if (target.properties) {
                for (const [k, child] of Object.entries(target.properties)) {
                    walk(child, [...segs, k]);
                }
            }
            if (target.additionalProperties && typeof target.additionalProperties === "object") {
                for (const k of Object.keys(val)) {
                    if (!target.properties?.[k]) {
                        walk(target.additionalProperties, [...segs, k]);
                    }
                }
            }
            for (const branch of [...(target.oneOf ?? []), ...(target.anyOf ?? [])]) {
                if (branch.properties) {
                    for (const [k, child] of Object.entries(branch.properties)) {
                        if (k in val)
                            walk(child, [...segs, k]);
                    }
                }
            }
        }
    };
    walk(rootSchema, []);
    return out;
}
export function buildDefaultFromSchema(node) {
    if (node.default !== undefined)
        return structuredClone(node.default);
    if (node.const !== undefined)
        return structuredClone(node.const);
    if (Array.isArray(node.enum) && node.enum.length > 0)
        return structuredClone(node.enum[0]);
    if (node.type === "object" || node.properties) {
        const obj = {};
        for (const [k, prop] of Object.entries(node.properties ?? {})) {
            if (prop.default !== undefined) {
                obj[k] = structuredClone(prop.default);
            }
            else if (prop.type === "boolean") {
                obj[k] = false;
            }
            else if (prop.type === "array") {
                obj[k] = [];
            }
            else if (prop.type === "object" || prop.properties) {
                obj[k] = buildDefaultFromSchema(prop);
            }
            else if (prop.type === "string" && (node.required ?? []).includes(k)) {
                obj[k] = "";
            }
            else if ((prop.type === "number" || prop.type === "integer") &&
                (node.required ?? []).includes(k)) {
                obj[k] = prop.minimum ?? 0;
            }
        }
        return obj;
    }
    if (node.type === "array")
        return [];
    if (node.type === "boolean")
        return false;
    if (node.type === "integer" || node.type === "number")
        return node.minimum ?? 0;
    return "";
}
export function clearSecretMasks(node, value) {
    if (value === null || value === undefined || typeof value !== "object")
        return value;
    if (Array.isArray(value)) {
        return value.map(item => clearSecretMasks(node?.items, item));
    }
    const out = structuredClone(value);
    for (const [k, v] of Object.entries(out)) {
        const childSchema = node?.properties?.[k] ??
            (node?.additionalProperties && typeof node.additionalProperties === "object"
                ? node.additionalProperties
                : undefined);
        if (v === SECRET_MASK ||
            (childSchema && isSecretSchemaNode(childSchema) && typeof v === "string")) {
            out[k] = "";
        }
        else if (v && typeof v === "object") {
            out[k] = clearSecretMasks(childSchema, v);
        }
    }
    return out;
}
export function detectUnsupportedComplexSchema(node) {
    if (typeof node.$ref === "string" && node.$ref.trim().length > 0) {
        return "递归 $ref 引用";
    }
    if (Array.isArray(node.oneOf) && node.oneOf.length > 0) {
        const hasObjectBranch = node.oneOf.some(b => b.type === "object" || Boolean(b.properties));
        if (hasObjectBranch)
            return "oneOf 对象联合类型";
    }
    return null;
}
// Fallback schemas for standalone workspaces (e.g., philia-rs directories without node Phila host)
export function getFallbackPhiliaRpcSchema(connectType) {
    const sourceName = connectType === "Impl" ? "socket-servers-impl" : "socket-servers-app";
    return {
        type: "object",
        required: ["name", "type", "role"],
        "x-philia": { title: "Philia RPC 通信配置", group: "Philia RPC 通信", order: 50 },
        properties: {
            name: {
                type: "string",
                minLength: 1,
                default: "Philia",
                title: "Philia 通信端名称",
                "x-philia": {
                    title: "Philia 通信端名称",
                    widget: "text",
                    group: "Philia RPC 通信",
                    order: 50,
                },
            },
            type: {
                anyOf: [
                    { type: "string", const: "Socket" },
                    { type: "string", const: "WebSocket" },
                ],
                default: "Socket",
                title: "Philia 协议类型",
                "x-philia": {
                    title: "Philia 协议类型",
                    widget: "select",
                    options: [
                        { label: "Socket", value: "Socket" },
                        { label: "WebSocket", value: "WebSocket" },
                    ],
                    group: "Philia RPC 通信",
                    order: 51,
                },
            },
            role: {
                anyOf: [
                    { type: "string", const: "Server" },
                    { type: "string", const: "Client" },
                ],
                default: connectType === "App" ? "Server" : "Client",
                title: "Philia 协议端类型",
                "x-philia": {
                    title: "Philia 协议端类型",
                    widget: "select",
                    options: [
                        { label: "服务端 (Server)", value: "Server" },
                        { label: "客户端 (Client)", value: "Client" },
                    ],
                    group: "Philia RPC 通信",
                    order: 52,
                },
            },
            path: {
                anyOf: [
                    { type: "string" },
                    { type: "integer", minimum: 1, maximum: 65535 },
                    { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
                ],
                title: "Philia 连接/监听地址",
                "x-philia": {
                    title: "Philia 连接/监听地址",
                    group: "Philia RPC 通信",
                    order: 53,
                    variants: [
                        {
                            when: [
                                { path: "./type", equals: "Socket" },
                                { path: "./role", equals: "Server" },
                            ],
                            schema: {
                                type: "string",
                                title: "Socket 监听路径",
                                description: "留空默认使用项目目录 Philia 套接字，也可填 tcp://host:port",
                                "x-philia": {
                                    title: "Socket 监听路径",
                                    placeholder: "Philia 或 tcp://127.0.0.1:2536",
                                    widget: "text",
                                    omitIfEmpty: true,
                                },
                            },
                        },
                        {
                            when: [
                                { path: "./type", equals: "Socket" },
                                { path: "./role", equals: "Client" },
                            ],
                            schema: {
                                type: "array",
                                minItems: 1,
                                items: { type: "string", minLength: 1 },
                                title: "连接的 Socket 服务端项目",
                                "x-philia": {
                                    title: "连接的 Socket 服务端项目",
                                    widget: "multiselect",
                                    source: sourceName,
                                    allowCustom: true,
                                    customSeparator: ",",
                                    customTransform: "socket-uri",
                                },
                            },
                        },
                        {
                            when: [
                                { path: "./type", equals: "WebSocket" },
                                { path: "./role", equals: "Server" },
                            ],
                            schema: {
                                type: "integer",
                                minimum: 1,
                                maximum: 65535,
                                default: 2536,
                                title: "WebSocket 监听端口",
                                "x-philia": { title: "WebSocket 监听端口", widget: "port" },
                            },
                        },
                        {
                            when: [
                                { path: "./type", equals: "WebSocket" },
                                { path: "./role", equals: "Client" },
                            ],
                            schema: {
                                type: "array",
                                minItems: 1,
                                items: { type: "string", minLength: 1, format: "ws-url" },
                                default: ["ws://localhost:2536"],
                                title: "WebSocket 服务端地址列表",
                                "x-philia": {
                                    title: "WebSocket 服务端地址列表",
                                    widget: "tags",
                                    customSeparator: ",",
                                },
                            },
                        },
                    ],
                },
            },
        },
    };
}
export function getFallbackProjectSchema(kind, typeName) {
    const connectTarget = kind === "impl" ? "App" : "Impl";
    const baseProps = {
        id: {
            type: "string",
            minLength: 1,
            "x-philia": {
                title: "实例 ID",
                autoGenerate: "ulid",
                readonly: true,
                widget: "hidden",
                order: 1,
            },
        },
        name: {
            type: "string",
            minLength: 1,
            default: typeName,
            "x-philia": { title: "协议/插件名", readonly: true, order: 2 },
        },
    };
    if (typeName === "Milky" && kind === "impl") {
        return {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            title: "Milky 实现端配置",
            required: ["id", "name", "server", "philia"],
            properties: {
                ...baseProps,
                server: {
                    type: "string",
                    format: "url",
                    default: "http://localhost:2536",
                    title: "Milky 服务器地址",
                    "x-philia": { title: "Milky 服务器地址", widget: "url", group: "协议端连接", order: 10 },
                },
                access_token: {
                    type: "string",
                    title: "Milky Access Token",
                    "x-philia": {
                        title: "Milky Access Token",
                        widget: "password",
                        secret: true,
                        omitIfEmpty: true,
                        group: "协议端连接",
                        order: 11,
                    },
                },
                philia: getFallbackPhiliaRpcSchema("App"),
            },
        };
    }
    if (typeName === "OneBotv11") {
        return {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            title: `OneBotv11 ${kind === "impl" ? "实现端" : "应用端"}配置`,
            required: ["id", "name", "server", "philia"],
            "x-philia": kind === "impl"
                ? {
                    locks: [
                        {
                            when: { path: "/server/type", equals: "ws-reverse" },
                            targetPath: "/philia/role",
                            value: "Client",
                            reason: "OneBotv11 实现端在反向 WebSocket 模式下 Philia 角色固定为客户端",
                        },
                    ],
                }
                : {},
            properties: {
                ...baseProps,
                server: {
                    type: "object",
                    required: ["type", "path"],
                    "x-philia": { title: "OneBotv11 服务连接", group: "协议端连接", order: 10 },
                    properties: {
                        type: {
                            anyOf: [
                                { type: "string", const: "ws" },
                                { type: "string", const: "ws-reverse" },
                            ],
                            default: "ws",
                            title: "OneBotv11 协议类型",
                            "x-philia": {
                                title: "OneBotv11 协议类型",
                                widget: "select",
                                options: kind === "impl"
                                    ? [
                                        { label: "正向 WebSocket (连接 OneBotv11 服务端 / ws)", value: "ws" },
                                        {
                                            label: "反向 WebSocket (作为应用端监听端口 / ws-reverse)",
                                            value: "ws-reverse",
                                        },
                                    ]
                                    : [
                                        {
                                            label: "正向 WebSocket (作为 OneBotv11 服务端监听 / ws)",
                                            value: "ws",
                                        },
                                        {
                                            label: "反向 WebSocket (连接 OneBotv11 应用端 / ws-reverse)",
                                            value: "ws-reverse",
                                        },
                                    ],
                                order: 10,
                            },
                        },
                        path: {
                            anyOf: [
                                { type: "string", minLength: 1 },
                                { type: "integer", minimum: 1, maximum: 65535 },
                            ],
                            title: "OneBotv11 地址/端口",
                            "x-philia": {
                                title: "OneBotv11 地址/端口",
                                order: 11,
                                variants: kind === "impl"
                                    ? [
                                        {
                                            when: { path: "./type", equals: "ws" },
                                            schema: {
                                                type: "string",
                                                minLength: 1,
                                                default: "ws://localhost:3001",
                                                title: "OneBotv11 服务端地址",
                                                "x-philia": { title: "OneBotv11 服务端地址", widget: "text" },
                                            },
                                        },
                                        {
                                            when: { path: "./type", equals: "ws-reverse" },
                                            schema: {
                                                type: "integer",
                                                minimum: 1,
                                                maximum: 65535,
                                                default: 2536,
                                                title: "OneBotv11 反向 WS 监听端口",
                                                "x-philia": { title: "OneBotv11 反向 WS 监听端口", widget: "port" },
                                            },
                                        },
                                    ]
                                    : [
                                        {
                                            when: { path: "./type", equals: "ws" },
                                            schema: {
                                                type: "integer",
                                                minimum: 1,
                                                maximum: 65535,
                                                default: 2536,
                                                title: "OneBotv11 正向 WS 监听端口",
                                                "x-philia": { title: "OneBotv11 正向 WS 监听端口", widget: "port" },
                                            },
                                        },
                                        {
                                            when: { path: "./type", equals: "ws-reverse" },
                                            schema: {
                                                type: "string",
                                                minLength: 1,
                                                default: "ws://localhost:8080/onebot/v11/ws",
                                                title: "OneBotv11 反向 WS 应用端地址",
                                                "x-philia": { title: "OneBotv11 反向 WS 应用端地址", widget: "text" },
                                            },
                                        },
                                    ],
                            },
                        },
                        access_token: {
                            type: "string",
                            title: "OneBotv11 Access Token",
                            "x-philia": {
                                title: "OneBotv11 Access Token",
                                widget: "password",
                                secret: true,
                                omitIfEmpty: true,
                                order: 12,
                            },
                        },
                    },
                },
                philia: getFallbackPhiliaRpcSchema(connectTarget),
            },
        };
    }
    return {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        title: `${typeName} 项目配置`,
        required: kind === "app" ? ["id", "name", "command", "philia"] : ["id", "name", "philia"],
        properties: {
            ...baseProps,
            ...(kind === "app"
                ? {
                    command: {
                        type: "object",
                        required: ["prefix", "split"],
                        "x-philia": { title: "命令插件配置", group: "命令插件配置", order: 10 },
                        properties: {
                            prefix: {
                                type: "string",
                                default: "/",
                                title: "命令前缀",
                                "x-philia": { title: "命令前缀", widget: "text", order: 10 },
                            },
                            split: {
                                type: "string",
                                default: " ",
                                title: "命令分隔符",
                                "x-philia": { title: "命令分隔符", widget: "text", order: 11 },
                            },
                        },
                    },
                }
                : {}),
            philia: getFallbackPhiliaRpcSchema(connectTarget),
        },
    };
}
