// An upload's refusal keeps the server's code and params, so useErrorText
// can translate it (docs/I18N.md, "Error codes"), like every other request.
import { afterEach, expect, it, vi } from 'vitest';

import { ApiError } from '../src/lib/api';
import { UploadRefused, uploadToFolder } from '../src/modules/chat/attachments/upload';

/** An XMLHttpRequest that answers `status` with `body` when sent. */
function fakeXhr(status: number, body: string) {
    return class {
        status = 0;
        responseText = '';
        upload = {};
        onload?: () => void;
        open() {}
        setRequestHeader() {}
        send() {
            this.status = status;
            this.responseText = body;
            queueMicrotask(() => this.onload?.());
        }
    };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

it('rejects with the refusal’s code and params', async () => {
    vi.stubGlobal(
        'XMLHttpRequest',
        fakeXhr(
            413,
            JSON.stringify({ error: 'Files can be at most 25 MB.', code: 'media.file_too_large', params: { max: 25 } }),
        ),
    );
    const refused = await uploadToFolder(new File(['x'], 'a.txt'), '', {}).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({
        message: 'Files can be at most 25 MB.',
        status: 413,
        code: 'media.file_too_large',
        params: { max: 25 },
        paramsRejected: false,
    });
});

it('says only the status when the answer has no words', async () => {
    vi.stubGlobal('XMLHttpRequest', fakeXhr(502, '<html>Bad gateway</html>'));
    const refused = await uploadToFolder(new File(['x'], 'a.txt'), '', {}).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(UploadRefused);
    expect(refused).toMatchObject({ status: 502 });
});
