export type Call = (path: string, method?: string, body?: unknown) => Promise<Record<string, unknown>>;
export function readJson(reply: Response, max?: number): Promise<Record<string, unknown>>;
export function signIn(base: string, origin: string, account: { email: string; password: string }): Promise<Call>;
export function seed(
    call: Call,
    log?: (line: string) => void,
): Promise<{ spaces: number; pages: number; room: string | undefined }>;
