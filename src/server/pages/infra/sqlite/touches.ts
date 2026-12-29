import type { PageTouchRepository } from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { pageTouches as t } from './schema.js';

/** When each person last worked on a page themselves (Home, socio-196). */
export class SqlitePageTouches extends SqliteRepository implements PageTouchRepository {
    put(pageId: string, userId: string, at: number) {
        return this.write('note page work', async () => {
            await this.db
                .insert(t)
                .values({ pageId, userId, at })
                .onConflictDoUpdate({ target: [t.userId, t.pageId], set: { at } });
        });
    }
}
