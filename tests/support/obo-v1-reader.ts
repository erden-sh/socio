import { createDecipheriv } from 'node:crypto';

// The base revision's `cbob_` reader (src/server/actors/credentials.ts
// `openObo` before person-direct tokens existed), kept verbatim apart from
// taking its key and clock as arguments: what a runtime of the previous
// release accepts during a deploy's overlap or after a rollback.

const OBO_SEALED = /^cbob_v1\.([A-Za-z0-9_-]{40,2048})$/;

export function openOboV1(sealKey: Buffer, token: string | undefined, appId: string, now = Date.now()) {
    const match = OBO_SEALED.exec(token ?? '');
    if (!match) {
        return undefined;
    }
    const raw = Buffer.from(match[1], 'base64url');
    if (raw.length < 12 + 16 + 2) {
        return undefined;
    }
    try {
        const decipher = createDecipheriv('aes-256-gcm', sealKey, raw.subarray(0, 12));
        decipher.setAAD(Buffer.from('cbob\u0000v1'));
        decipher.setAuthTag(raw.subarray(raw.length - 16));
        const text = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString(
            'utf8',
        );
        const claims = JSON.parse(text) as {
            v?: unknown;
            a?: unknown;
            g?: unknown;
            s?: unknown;
            r?: unknown;
            i?: unknown;
            e?: unknown;
        };
        if (
            claims.v !== 1 ||
            claims.a !== appId ||
            typeof claims.r !== 'string' ||
            typeof claims.i !== 'number' ||
            typeof claims.e !== 'number' ||
            claims.e <= now ||
            (typeof claims.g === 'string') === (typeof claims.s === 'string')
        ) {
            return undefined;
        }
        return {
            appId: claims.a,
            ...(typeof claims.g === 'string' ? { grantId: claims.g } : { sessionHash: claims.s as string }),
            requestId: claims.r,
            issuedAt: claims.i,
            expiresAt: claims.e,
        };
    } catch {
        return undefined;
    }
}
