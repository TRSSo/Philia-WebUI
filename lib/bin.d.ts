#!/usr/bin/env node
export interface ParsedWebUiBinArgs {
    host?: string;
    port?: number;
    token?: string;
    configPath?: string;
    workspaceRoot: string;
    open: boolean;
}
export declare function parseWebUiBinArgs(args: string[], cwd?: string): ParsedWebUiBinArgs;
