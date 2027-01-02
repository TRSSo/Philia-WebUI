import type { IncomingMessage } from "node:http";
export declare class HttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string);
}
export type OutboundLookupAddress = {
    address: string;
    family: number;
};
export type OutboundLookupFn = (hostname: string, options: {
    all: true;
    verbatim: true;
}) => Promise<OutboundLookupAddress[]>;
export interface SafeOutboundOptions {
    resolveDns?: boolean;
    allowPrivate?: boolean;
    lookupFn?: OutboundLookupFn;
}
export interface SafeOutboundFetchOptions extends SafeOutboundOptions {
    maxRedirects?: number;
    maxBodyBytes?: number;
}
export declare function isMetadataOrLinkLocalIp(rawIp: string): boolean;
export declare function isAlwaysBlockedIp(rawIp: string): boolean;
export declare function isPrivateOrReservedIp(rawIp: string): boolean;
export declare function assertSafeOutboundUrl(rawUrl: string, allowedProtocols?: string[], opts?: SafeOutboundOptions): Promise<URL>;
export declare function createSafeOutboundLookup(opts?: SafeOutboundOptions): (hostname: string, options: {
    all?: boolean;
    family?: number;
} | ((err: NodeJS.ErrnoException | null, address: any, family?: number) => void), callback?: (err: NodeJS.ErrnoException | null, address: any, family?: number) => void) => void;
export declare function safeOutboundFetch(rawUrl: string, init?: RequestInit, opts?: SafeOutboundFetchOptions): Promise<Response>;
import type { AuditLogEntryDto, AuthRole } from "../shared/types.js";
export declare const SESSION_COOKIE_NAME = "philia_webui_sid";
export interface WebUiServerConfig {
    host: string;
    port: number;
    access_token: string;
    viewer_token?: string;
    allowed_origins: string[];
    session_ttl_hours: number;
    trust_proxy: boolean;
    public_url?: string;
    auto_restart: boolean;
    alert_webhook_url?: string;
    plugin_registry_url?: string;
}
export declare class AuthController {
    workspaceRoot: string;
    private overrides;
    config: WebUiServerConfig;
    configPath: string;
    sessionsPath: string;
    auditPath: string;
    private sessions;
    private failedAttempts;
    constructor(workspaceRoot: string, overrides?: {
        host?: string;
        port?: number;
        token?: string;
        viewerToken?: string;
        configPath?: string;
        trustProxy?: boolean;
        publicUrl?: string;
        autoRestart?: boolean;
        alertWebhookUrl?: string;
        pluginRegistryUrl?: string;
        sessionTtlHours?: number;
    });
    private saveConfigToDisk;
    init(): Promise<WebUiServerConfig>;
    getSettings(): {
        trust_proxy: boolean;
        public_url?: string;
        auto_restart: boolean;
        alert_webhook_url?: string;
        plugin_registry_url?: string;
        session_ttl_hours: number;
    };
    updateSettings(patch: {
        trust_proxy?: boolean;
        public_url?: string | null;
        auto_restart?: boolean;
        alert_webhook_url?: string | null;
        plugin_registry_url?: string | null;
        session_ttl_hours?: number;
    }): Promise<{
        trust_proxy: boolean;
        public_url?: string;
        auto_restart: boolean;
        alert_webhook_url?: string;
        plugin_registry_url?: string;
        session_ttl_hours: number;
    }>;
    private loadSessions;
    private persistSessions;
    verifyToken(candidate: string | undefined | null): boolean;
    verifyViewerToken(candidate: string | undefined | null): boolean;
    resolveTokenRole(candidate: string | undefined | null): AuthRole | null;
    private revokeViewerSessions;
    getViewerTokenStatus(): {
        enabled: boolean;
    };
    rotateToken(newToken?: string): Promise<{
        token: string;
        revokedCount: number;
    }>;
    updateViewerToken(opts?: {
        newToken?: string;
        enabled?: boolean;
    }): Promise<{
        enabled: boolean;
        token?: string;
        revokedCount: number;
    }>;
    checkRateLimit(ip: string): boolean;
    recordFailure(ip: string): void;
    clearFailures(ip: string): void;
    createSession(ip: string, role?: AuthRole): {
        sid: string;
        maxAgeSec: number;
        role: AuthRole;
    };
    revokeSession(sid: string | undefined): void;
    getSessionRoleById(sid: string | undefined): AuthRole | null;
    verifySessionId(sid: string | undefined): boolean;
    parseCookieHeader(cookieHeader: string | undefined): Record<string, string>;
    getRequestRole(headers: {
        cookie?: string;
        authorization?: string;
    }): AuthRole | null;
    isAuthenticatedRequest(headers: {
        cookie?: string;
        authorization?: string;
    }): boolean;
    appendAuditLog(entry: Omit<AuditLogEntryDto, "ts">): void;
    readAuditLogs(limit?: number): Promise<AuditLogEntryDto[]>;
    isSecureRequest(headers: {
        xForwardedProto?: string;
    }): boolean;
    buildSetCookieHeader(sid: string, maxAgeSec: number, isHttps?: boolean): string;
    buildClearCookieHeader(): string;
    verifyWebSocketUpgrade(req: IncomingMessage, boundPort: number): boolean;
}
