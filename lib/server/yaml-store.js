import crypto from "node:crypto";
import fss from "node:fs";
import fs from "node:fs/promises";
import Path from "node:path";
import { ulid } from "ulid";
import YAML from "yaml";
/**
 * 校验单级目录或文件名不含路径穿越字符
 */
export function assertSafeSegment(segment, label = "名称") {
    const trimmed = segment.trim();
    if (!trimmed ||
        trimmed === "." ||
        trimmed === ".." ||
        trimmed.includes("/") ||
        trimmed.includes("\\") ||
        trimmed.includes("\0") ||
        Path.basename(trimmed) !== trimmed) {
        throw Error(`非法的${label}: ${segment}`);
    }
    return trimmed;
}
/**
 * 校验目标路径严格限制在 baseDir 内部（含多层未创建父目录向上的符号链接 realpath 校验）
 */
export async function resolveConfinedPath(baseDir, ...segments) {
    for (const seg of segments)
        assertSafeSegment(seg, "路径段");
    const absBase = Path.resolve(baseDir);
    const realBase = await fs.realpath(absBase).catch(() => absBase);
    const joined = Path.resolve(realBase, ...segments);
    let existingTarget = null;
    try {
        existingTarget = await fs.realpath(joined);
    }
    catch {
        const tailParts = [];
        let cursor = joined;
        while (true) {
            const parent = Path.dirname(cursor);
            tailParts.unshift(Path.basename(cursor));
            if (parent === cursor) {
                existingTarget = joined;
                break;
            }
            try {
                const realAncestor = await fs.realpath(parent);
                existingTarget = Path.join(realAncestor, ...tailParts);
                break;
            }
            catch {
                cursor = parent;
            }
        }
    }
    if (existingTarget !== realBase && !existingTarget.startsWith(realBase + Path.sep)) {
        throw Error("禁止越界访问工作区外部文件");
    }
    return joined;
}
function isPlainRecord(v) {
    return Boolean(v) && typeof v === "object" && !Array.isArray(v) && !(v instanceof URL);
}
export function normalizePlainObject(v) {
    if (v instanceof URL)
        return v.toString();
    if (Array.isArray(v))
        return v.map(normalizePlainObject);
    if (isPlainRecord(v)) {
        const sortedKeys = Object.keys(v).sort();
        const out = {};
        for (const k of sortedKeys) {
            if (v[k] !== undefined)
                out[k] = normalizePlainObject(v[k]);
        }
        return out;
    }
    return v;
}
export function computeConfigHash(cfg) {
    return crypto
        .createHash("sha256")
        .update(JSON.stringify(normalizePlainObject(cfg ?? {})))
        .digest("hex")
        .slice(0, 16);
}
export function updateYamlPreservingComments(rawYaml, nextConfig) {
    if (!rawYaml.trim())
        return YAML.stringify(nextConfig);
    let doc;
    try {
        doc = YAML.parseDocument(rawYaml);
        if (doc.errors.length > 0)
            return YAML.stringify(nextConfig);
    }
    catch {
        return YAML.stringify(nextConfig);
    }
    const currentJs = doc.toJS({ maxAliasCount: 50 });
    if (!isPlainRecord(currentJs))
        return YAML.stringify(nextConfig);
    const syncMap = (curObj, nextObj, keyPath) => {
        for (const key of Object.keys(curObj)) {
            if (!(key in nextObj) || nextObj[key] === undefined) {
                const p = [...keyPath, key];
                if (doc.hasIn(p))
                    doc.deleteIn(p);
            }
        }
        for (const [key, nextVal] of Object.entries(nextObj)) {
            if (nextVal === undefined)
                continue;
            const p = [...keyPath, key];
            const curVal = curObj[key];
            const cleanVal = nextVal instanceof URL ? nextVal.toString() : nextVal;
            if (isPlainRecord(curVal) && isPlainRecord(cleanVal)) {
                syncMap(curVal, cleanVal, p);
            }
            else if (JSON.stringify(curVal) !== JSON.stringify(cleanVal)) {
                doc.setIn(p, cleanVal);
            }
        }
    };
    syncMap(currentJs, nextConfig, []);
    return doc.toString();
}
export async function writeYamlAtomicPreservingComments(filePath, nextConfig, existingRawYaml) {
    const prevRaw = existingRawYaml ??
        (fss.existsSync(filePath) ? await fs.readFile(filePath, "utf8").catch(() => "") : "");
    const nextText = updateYamlPreservingComments(prevRaw, nextConfig);
    const dir = Path.dirname(Path.resolve(filePath));
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = Path.join(dir, `.${Path.basename(filePath)}.${process.pid}.${ulid()}.tmp`);
    try {
        const fh = await fs.open(tmpPath, "w", 0o600);
        try {
            await fh.writeFile(nextText, "utf8");
            await fh.sync().catch(() => { });
        }
        finally {
            await fh.close();
        }
        try {
            await fs.rename(tmpPath, filePath);
        }
        catch (err) {
            const code = err?.code;
            if (code === "EBUSY" || code === "EXDEV" || code === "EPERM") {
                await fs.writeFile(filePath, nextText, "utf8");
            }
            else {
                throw err;
            }
        }
    }
    finally {
        await fs.rm(tmpPath, { force: true }).catch(() => { });
    }
    return nextText;
}
