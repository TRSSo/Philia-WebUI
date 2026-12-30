/**
 * 校验单级目录或文件名不含路径穿越字符
 */
export declare function assertSafeSegment(segment: string, label?: string): string;
/**
 * 校验目标路径严格限制在 baseDir 内部（含多层未创建父目录向上的符号链接 realpath 校验）
 */
export declare function resolveConfinedPath(baseDir: string, ...segments: string[]): Promise<string>;
export declare function normalizePlainObject(v: unknown): unknown;
export declare function computeConfigHash(cfg: unknown): string;
export declare function updateYamlPreservingComments(rawYaml: string, nextConfig: Record<string, unknown>): string;
export declare function writeYamlAtomicPreservingComments(filePath: string, nextConfig: Record<string, unknown>, existingRawYaml?: string): Promise<string>;
